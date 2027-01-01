// Runs the deploy step itself (prisma/copy-invites.ts), and once the whole command
// that Railway runs before a deploy.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { invite, resetDb } from "../helpers/db";
import { db } from "@/server/db";

function run([file, ...args]: string[], list: string, env: Record<string, string> = {}) {
  return new Promise<{ code: number; output: string }>((resolve) => {
    execFile(
      file!,
      args,
      { env: { ...process.env, PILOT_ALLOWED_EMAILS: list, ...env } },
      (err, stdout, stderr) => resolve({ code: Number(err?.code ?? 0), output: stdout + stderr }),
    );
  });
}
const COPY = ["node", "--conditions=react-server", "--import", "tsx", "prisma/copy-invites.ts"];
const deploy = (list: string, env?: Record<string, string>) => run(COPY, list, env);
const listed = async () =>
  (await db.pilotInvite.findMany({ orderBy: { email: "asc" } })).map((i) => i.email);

beforeEach(resetDb);

describe("moving the invite list to the database", () => {
  it("copies every address once, and never again", async () => {
    const first = await deploy(
      `" Ana@Example.com, ben@example.com;ana@example.com\ncara@example.com "`,
    );
    expect(first).toEqual({ code: 0, output: expect.stringContaining("copied 3") });
    expect(await listed()).toEqual(["ana@example.com", "ben@example.com", "cara@example.com"]);
    const [ana] = await db.pilotInvite.findMany();
    expect(+ana!.expiresAt - +ana!.invitedAt).toBe(30 * 24 * 60 * 60 * 1000);

    // Later deploys still have the variable. Nobody taken off the list comes back.
    await db.pilotInvite.deleteMany();
    expect((await deploy("ana@example.com")).code).toBe(0);
    expect(await listed()).toEqual([]);
  });

  it("is part of the command Railway runs, which gets no shell", async () => {
    // Without a shell an `&&` is a word like any other, and what follows it never runs.
    const { deploy: settings } = JSON.parse(readFileSync("railway.json", "utf8"));
    const command = settings.preDeployCommand.split(" ");
    expect((await run(command, "ana@example.com, ben@example")).code).not.toBe(0);
    expect(await listed()).toEqual([]);
    expect((await run(command, "ana@example.com")).code).toBe(0);
    expect(await listed()).toEqual(["ana@example.com"]);
  });

  it("copies once when both services deploy at the same moment", async () => {
    const list = "ana@example.com,ben@example.com";
    const runs = await Promise.all([deploy(list), deploy(list)]);
    expect(runs.map((r) => r.code)).toEqual([0, 0]);
    expect(await listed()).toEqual(["ana@example.com", "ben@example.com"]);
    expect(await db.auditLog.findMany()).toMatchObject([
      { action: "admin.invite.copy", metadata: { count: 2 } },
    ]);
  });

  it("stops the deploy and copies nobody when an entry cannot be read, without printing one", async () => {
    const { code, output } = await deploy("ana@example.com, ben@example");
    expect(code).toBe(1);
    expect(output).toContain("1 of 2 entries");
    expect(output).not.toMatch(/ana|ben/);
    expect(await listed()).toEqual([]);
    expect((await deploy("ana@example.com")).code).toBe(0);
    expect(await listed()).toEqual(["ana@example.com"]);
  });

  it("leaves the copy to the other service when this one has no list", async () => {
    expect((await deploy("")).code).toBe(0);
    expect((await deploy("ana@example.com")).code).toBe(0);
    expect(await listed()).toEqual(["ana@example.com"]);
  });

  it("leaves a list that an admin has already begun as it is", async () => {
    await invite("cara@example.com");
    expect((await deploy("ana@example.com")).code).toBe(0);
    expect(await listed()).toEqual(["cara@example.com"]);
  });

  it("prints no address, not even one the database says when it refuses the copy", async () => {
    await db.$executeRaw`CREATE FUNCTION refuse_copy() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'refused %', (SELECT email FROM "PilotInvite" LIMIT 1); END $$`;
    try {
      await db.$executeRaw`CREATE TRIGGER refuse_copy BEFORE INSERT ON "AuditLog"
        FOR EACH ROW EXECUTE FUNCTION refuse_copy()`;
      const { code, output } = await deploy("ana@example.com");
      expect(code).toBe(1);
      expect(output).toContain("failed");
      expect(output).not.toContain("ana@");
      expect(await listed()).toEqual([]);
    } finally {
      await db.$executeRaw`DROP FUNCTION refuse_copy() CASCADE`;
    }
  });

  it("stops the deploy when the database cannot be reached, without printing an address", async () => {
    const { code, output } = await deploy("ana@example.com", {
      DATABASE_URL: "postgresql://nobody:s3cret@127.0.0.1:1/none",
    });
    expect(code).toBe(1);
    expect(output).toContain("failed");
    expect(output).not.toMatch(/ana@|s3cret/);
  });
});
