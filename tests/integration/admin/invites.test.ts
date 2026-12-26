import { inspect } from "node:util";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { asAdmin, asPayer, makeRequest, resetDb, seedUser } from "./helpers";
import { cookieJar } from "../../helpers/mock-cookies";
import { invite } from "../../helpers/db";
import { GET, POST } from "@/app/api/admin/invites/route";
import { DELETE } from "@/app/api/admin/invites/[id]/route";
import { POST as REMOVE } from "@/app/api/admin/invites/[id]/remove/route";
import type { InviteItem } from "@/server/admin/invites";
import { deleteInvite, inviteEmails, removeInvite } from "@/server/admin/invites";
import { db } from "@/server/db";

const { captureUserEvent } = vi.hoisted(() => ({ captureUserEvent: vi.fn() }));
vi.mock("@/server/observability/analytics", async (original) => ({
  ...(await original<typeof import("@/server/observability/analytics")>()),
  captureUserEvent,
}));

const ENDED = new Date(Date.now() - 1000);
const DAY = 24 * 60 * 60 * 1000;

const params = (id = "") => ({ params: Promise.resolve({ id }) });
const add = async (body: unknown, headers?: HeadersInit) => {
  const res = await POST(makeRequest("POST", "/api/admin/invites", body, headers), params());
  return { status: res.status, body: await res.json() };
};
const remove = (id: string, headers?: HeadersInit) =>
  REMOVE(makeRequest("POST", `/api/admin/invites/${id}/remove`, undefined, headers), params(id));
const erase = (id: string, headers?: HeadersInit) =>
  DELETE(makeRequest("DELETE", `/api/admin/invites/${id}`, undefined, headers), params(id));
const list = async (): Promise<InviteItem[]> =>
  (await (await GET(makeRequest("GET", "/api/admin/invites"), params())).json()).items;
const account = async (email: string, role: "PAYER" | "MERCHANT" = "PAYER") => {
  const user = await seedUser({ role });
  return db.user.update({ where: { id: user.id }, data: { email } });
};
/** Who did what to which invite, oldest first. */
const recorded = async () =>
  (await db.auditLog.findMany({ orderBy: { createdAt: "asc" } })).map(
    ({ action, actorId, target }) => ({ action, actorId, target }),
  );
const signedInMinutesAgo = (minutes: number) =>
  db.session.updateMany({ data: { createdAt: new Date(Date.now() - minutes * 60_000) } });

beforeEach(resetDb);

describe("inviting people", () => {
  it("adds each address once, in lowercase, for 30 days, and says who did it", async () => {
    const admin = await asAdmin();
    const { status, body } = await add({
      emails: [" Ana@Example.com", "ben@example.com", "ana@example.com"],
      note: " Week 2 tester ",
    });
    expect(status).toBe(200);
    expect(body).toEqual({ invited: ["ana@example.com", "ben@example.com"], already: [] });

    const [ana, ben] = await list();
    expect(ana).toMatchObject({
      email: "ana@example.com",
      note: "Week 2 tester",
      status: "WAITING",
      invitedBy: admin.username,
      removedBy: null,
      account: null,
    });
    const lasts = +new Date(ana!.expiresAt) - +new Date(ana!.invitedAt);
    expect(lasts).toBe(30 * DAY);
    expect(await recorded()).toEqual([
      { action: "admin.invite.add", actorId: admin.id, target: ana!.id },
      { action: "admin.invite.add", actorId: admin.id, target: ben!.id },
    ]);
  });

  it("leaves someone still on the list as they are", async () => {
    await asAdmin();
    const waiting = await invite("ana@example.com");
    const joined = await invite("ben@example.com", { expiresAt: ENDED });
    await account("ben@example.com");
    const { body } = await add({ emails: ["ana@example.com", "ben@example.com"], note: "again" });
    expect(body).toEqual({ invited: [], already: ["ana@example.com", "ben@example.com"] });
    expect(await db.pilotInvite.findMany({ orderBy: { email: "asc" } })).toEqual([waiting, joined]);
    expect(await recorded()).toEqual([]);
  });

  it("renews an invite that ended, and one that was removed, on the same row", async () => {
    const admin = await asAdmin();
    const ended = await invite("ana@example.com", { expiresAt: ENDED });
    const removed = await invite("ben@example.com");
    await remove(removed.id);
    await account("ben@example.com");
    await db.pilotInvite.updateMany({ data: { note: "Week 1 tester" } });
    expect((await list()).map((i) => i.status).sort()).toEqual(["EXPIRED", "REMOVED"]);

    const { body } = await add({ emails: ["ana@example.com", "ben@example.com"] });
    expect(body.invited).toEqual(["ana@example.com", "ben@example.com"]);
    expect(await list()).toMatchObject([
      { id: ended.id, status: "WAITING", note: "Week 1 tester", invitedBy: admin.username },
      { id: removed.id, status: "JOINED", removedAt: null, removedBy: null },
    ]);
  });

  it("gives an account no rights: an admin's page stays closed to it", async () => {
    await asPayer();
    const { id } = await db.user.findFirstOrThrow();
    await db.user.update({ where: { id }, data: { email: "ana@example.com" } });
    await invite("ana@example.com");
    vi.stubEnv("PILOT_INVITE_ONLY", "true");
    expect((await add({ emails: ["ben@example.com"] })).status).toBe(403);
    vi.unstubAllEnvs();
    expect((await db.user.findUniqueOrThrow({ where: { id } })).role).toBe("PAYER");
  });

  it.each([
    ["no address", { emails: [] }],
    ["something that is not one", { emails: ["ana@example.com", "ben@"] }],
    ["more than 50", { emails: Array.from({ length: 51 }, (_, i) => `t${i}@example.com`) }],
    ["a long note", { emails: ["ana@example.com"], note: "x".repeat(101) }],
    ["a role", { emails: ["ana@example.com"], role: "ADMIN" }],
  ])("refuses %s, and adds nobody", async (_, body) => {
    await asAdmin();
    const res = await add(body);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain("@");
    expect(await db.pilotInvite.count()).toBe(0);
  });
});

describe("removing someone", () => {
  it("keeps the row, with who removed them and when, and records it once", async () => {
    const admin = await asAdmin();
    const { id } = await invite("ana@example.com");
    expect((await remove(id)).status).toBe(204);
    const [after] = await list();
    expect(after).toMatchObject({ status: "REMOVED", removedBy: admin.username });
    expect(Date.now() - +new Date(after!.removedAt!)).toBeLessThan(10_000);

    // Twice, as when the button is pressed on two screens.
    expect((await remove(id)).status).toBe(204);
    expect(await list()).toEqual([after]);
    expect(await recorded()).toEqual([
      { action: "admin.invite.remove", actorId: admin.id, target: id },
    ]);
  });

  it("answers 404 for an invite that is not there", async () => {
    await asAdmin();
    expect((await remove("nope")).status).toBe(404);
    expect((await erase("nope")).status).toBe(404);
    expect(await recorded()).toEqual([]);
  });
});

describe("deleting an invite", () => {
  it("erases one that ended unused, and leaves its address nowhere", async () => {
    const admin = await asAdmin();
    captureUserEvent.mockClear();
    await add({ emails: ["ana@example.com"] });
    const { id } = await db.pilotInvite.findFirstOrThrow();
    await db.pilotInvite.updateMany({ data: { expiresAt: ENDED } });
    expect((await erase(id)).status).toBe(204);
    expect(await list()).toEqual([]);
    expect((await recorded()).at(-1)).toEqual({
      action: "admin.invite.delete",
      actorId: admin.id,
      target: id,
    });
    // Not in the audit log, and not in PostHog, which hears of both changes.
    expect(captureUserEvent).toHaveBeenCalledTimes(2);
    const kept = [await db.auditLog.findMany(), captureUserEvent.mock.calls];
    expect(JSON.stringify(kept)).not.toContain("ana");
  });

  it.each([
    ["still waiting", {}, false],
    ["used", { expiresAt: ENDED }, true],
    ["removed", { expiresAt: ENDED, removedAt: ENDED }, false],
  ])("keeps one that is %s", async (_, opts, joined) => {
    await asAdmin();
    if (joined) await account("ana@example.com");
    const { id } = await invite("ana@example.com", opts);
    expect((await erase(id)).status).toBe(409);
    expect(await db.pilotInvite.count()).toBe(1);
    expect(await recorded()).toEqual([]);
  });
});

describe("who may do this", () => {
  const all = async (headers?: HeadersInit) => {
    const { id } = await invite("ana@example.com", { expiresAt: ENDED });
    return [
      (await add({ emails: ["ben@example.com"] }, headers)).status,
      (await remove(id, headers)).status,
      (await erase(id, headers)).status,
    ];
  };
  const nothingChanged = async () => {
    expect(await db.pilotInvite.findMany()).toMatchObject([
      { email: "ana@example.com", removedAt: null },
    ]);
    expect(await recorded()).toEqual([]);
  };

  it("nobody signed out, and no payer or merchant", async () => {
    const get = () => GET(makeRequest("GET", "/api/admin/invites"), params());
    cookieJar.clear();
    expect([(await get()).status, ...(await all())]).toEqual([401, 401, 401, 401]);
    await asPayer();
    expect([(await get()).status, ...(await all())]).toEqual([403, 403, 403, 403]);
    await db.user.updateMany({ data: { role: "MERCHANT" } });
    expect([(await get()).status, ...(await all())]).toEqual([403, 403, 403, 403]);
    await nothingChanged();
  });

  it("no other site, through an admin's browser", async () => {
    await asAdmin();
    expect(await all({ "sec-fetch-site": "cross-site" })).toEqual([403, 403, 403]);
    await nothingChanged();
  });

  it("no admin who has yet to change the password they were given", async () => {
    await asAdmin();
    vi.stubEnv("NODE_ENV", "production");
    expect(await all()).toEqual([403, 403, 403]);
    vi.unstubAllEnvs();
    await nothingChanged();
  });

  it("no admin who signed in more than 10 minutes ago, though they can read the list", async () => {
    await asAdmin();
    await signedInMinutesAgo(11);
    expect(await all()).toEqual([403, 403, 403]);
    expect((await add({ emails: ["ben@example.com"] })).body.error.code).toBe("SIGN_IN_AGAIN");
    expect(await list()).toHaveLength(1);
    await nothingChanged();

    await signedInMinutesAgo(9);
    expect((await add({ emails: ["ben@example.com"] })).status).toBe(200);
  });
});

describe("a change that cannot be recorded", () => {
  // The database refuses this as text, so the audit row fails after the change itself.
  const by = { actorId: "", ip: "\u0000" };

  it("does not happen, and what is said about it holds no address", async () => {
    by.actorId = (await asAdmin()).id;
    const waiting = await invite("ana@example.com");
    const ended = await invite("ben@example.com", { expiresAt: ENDED });
    const printed = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failures = await Promise.allSettled([
      inviteEmails({ emails: ["ben@example.com", "cara@example.com"], ...by }),
      removeInvite({ id: waiting.id, ...by }),
      deleteInvite({ id: ended.id, ...by }),
    ]);
    expect(failures.map((f) => f.status)).toEqual(["rejected", "rejected", "rejected"]);
    expect(await db.pilotInvite.findMany({ orderBy: { email: "asc" } })).toEqual([waiting, ended]);
    // Nor by the server log, which also goes to PostHog.
    expect((await add({ emails: ["dan@example.com"], note: "\u0000" })).status).toBe(500);
    expect(printed).toHaveBeenCalled();
    expect(inspect([failures, printed.mock.calls], { depth: 20 })).not.toMatch(/@example/);
    printed.mockRestore();
  });
});

it("two admins inviting the same people at the same moment add each of them once", async () => {
  const { id: actorId } = await asAdmin();
  const emails = Array.from({ length: 20 }, (_, i) => `t${i}@example.com`);
  const results = await Promise.all([
    inviteEmails({ emails, actorId, ip: "1" }),
    inviteEmails({ emails: [...emails].reverse(), actorId, ip: "2" }),
  ]);
  expect(results.flatMap((r) => r.invited).sort()).toEqual([...emails].sort());
  expect(await db.pilotInvite.count()).toBe(20);
  expect(await db.auditLog.count()).toBe(20);
});

it("renewing an invite while another admin deletes it leaves the person invited", async () => {
  const by = { actorId: (await asAdmin()).id, ip: "1" };
  for (let i = 0; i < 20; i++) {
    const { id, email } = await invite(`t${i}@example.com`, { expiresAt: ENDED });
    const [renewed] = await Promise.all([
      inviteEmails({ emails: [email], ...by }),
      deleteInvite({ id, ...by }).catch(() => undefined),
    ]);
    expect(renewed.invited).toEqual([email]);
    expect((await list()).find((item) => item.email === email)).toMatchObject({
      status: "WAITING",
    });
  }
});
