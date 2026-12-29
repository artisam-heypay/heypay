// Runs the whole command that Railway runs before a deploy, which ends with
// prisma/check-shop-codes.ts.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { makeMerchant, resetDb } from "../helpers/db";
import { PERSONAL_CODES, personalQr, storeQr } from "../helpers/qrph";
import { db } from "@/server/db";

function deploy() {
  // No shell, as on Railway: an `&&` in the setting would be a word like any other.
  const { deploy: settings } = JSON.parse(readFileSync("railway.json", "utf8"));
  const [file, ...args] = settings.preDeployCommand.split(" ");
  return new Promise<{ code: number; output: string }>((resolve) => {
    execFile(
      file,
      args,
      { env: { ...process.env, PILOT_ALLOWED_EMAILS: "" } },
      (err, stdout, stderr) => resolve({ code: Number(err?.code ?? 0), output: stdout + stderr }),
    );
  });
}

beforeEach(resetDb);

async function shop(qrphRaw: string, status: "ACTIVE" | "SUSPENDED" | "DRAFT" = "ACTIVE") {
  const { merchant } = await makeMerchant({ status });
  await db.merchant.update({ where: { id: merchant.id }, data: { qrphRaw } });
  return merchant.id;
}

describe("checking the shops' codes before a deploy", () => {
  it("lets the deploy go on when every open shop's code can be read", async () => {
    await shop(storeQr());
    await shop(personalQr(PERSONAL_CODES.gcash));
    await shop("", "DRAFT"); // no code linked yet
    const { code, output } = await deploy();
    expect(output).toContain("2 of 2 can be read");
    expect(code).toBe(0);
  });

  it("stops the deploy at an open shop's unreadable code, and names the shop but not the code", async () => {
    await shop(storeQr());
    const damaged = `${storeQr().slice(0, -4)}0000`;
    const id = await shop(damaged);
    const { code, output } = await deploy();
    expect(code).not.toBe(0);
    expect(output).toContain("1 of 2 can be read");
    expect(output).toContain(id);
    expect(output).not.toContain(damaged);
  });

  it("only reports a shop that takes no payments", async () => {
    const id = await shop("damaged", "SUSPENDED");
    const { code, output } = await deploy();
    expect(output).toContain(id);
    expect(code).toBe(0);
  });
});
