import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { asAdmin, asPayer, resetDb } from "./helpers";
import { invite } from "../../helpers/db";
import AdminInvitesPage from "@/app/(admin)/admin/invites/page";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

beforeEach(async () => {
  await resetDb();
  await invite("ana@example.com");
});
afterEach(() => vi.unstubAllEnvs());

it("shows an admin the list, all of it where PostHog is told not to look", async () => {
  vi.stubEnv("PILOT_INVITE_ONLY", "true");
  await asAdmin();
  const page = renderToStaticMarkup(await AdminInvitesPage());
  expect(page).toMatch(/^<section[^>]* class="ph-no-capture">/);
  expect(page).toContain("ana@example.com");
  expect(page).toContain("Only admins and the people on this list can use HeyPay.");
});

it("says so when the list is not in use", async () => {
  vi.stubEnv("PILOT_INVITE_ONLY", "false");
  await asAdmin();
  expect(renderToStaticMarkup(await AdminInvitesPage())).toContain("open to everyone");
});

it("refuses anyone but an admin by itself, and an admin yet to change their password", async () => {
  await asPayer();
  await expect(AdminInvitesPage()).rejects.toMatchObject({ status: 403 });
  await asAdmin();
  vi.stubEnv("NODE_ENV", "production");
  await expect(AdminInvitesPage()).rejects.toMatchObject({ status: 403 });
});
