# Month 2 Week 1 (M2-D1) Alpha Tester Recruitment & Pilot Policy

Issue: `#277` — `[M2-D1][Mon] Recruit and confirm Week 1 alpha testers for mainnet pilot`
Target test window: **Wed Dec 23 – Fri Dec 25, 2026 (PHT)** _(confirm holiday slots early!)_

---

## 1. Tester Funding & Cap Policy (Recommended for Week 1 Mainnet Pilot)

Because M2-D1 runs on **Stellar Mainnet with real PayMongo PHP payouts** (before a third-party escrow audit and full production KYC), Week 1 pilot testers operate under strict caps:

- **Access:** Invite-only email allowlist (`PILOT_INVITE_ONLY=true`, implemented Tuesday in `#279`).
- **Pilot caps (enforced server-side Tuesday in `#280`):**
  - Per-payment cap: **₱100–₱250 max** per test payment (recommended `PILOT_MAX_PAYMENT_PHP=250`).
  - Per-user daily/total cap: **₱500 max** (`PILOT_MAX_USER_DAILY_PHP=500`).
- **Funding policy (choose one before sending invites):**
  - **Option A (Recommended — Team-funded micro-pilot):** HeyPay team pre-funds each confirmed tester's HeyPay custodial wallet with small real mainnet XLM + USDC (~₱150–₱200 equivalent) so testers risk **₱0 of their own money** while exercising real mainnet escrow + PayMongo payouts to a team-controlled registered merchant QR.
  - **Option B (Testnet rehearsal + team mainnet runs):** Testers run the full flow on the testnet rehearsal build (PayMongo test mode), while the core team executes the live mainnet real-money evidence transactions (`#289`, `#290`).
- **Safety rules communicated to every tester:**
  - Never share a seed phrase or private key — HeyPay will never ask for one.
  - Real-money transactions are strictly capped and protected by the on-chain Soroban escrow refund path.

---

## 2. Target Roster (Confirm by Tue Dec 22)

- **Basic testers (5–8 confirmed):** ~20 min guided flow (invite access, pay registered merchant in XLM & USDC, verify pilot cap refusal, check receipt + Stellar Expert mainnet link).
- **Interview testers (1–2 confirmed):** ~60 min recorded session (Loom) covering real-money trust, pilot cap clarity, and PayMongo payout confidence.
- **Holiday note:** Explicitly ask each tester whether they can test **Wed Dec 23 afternoon/evening** or **Thu Dec 24 morning PHT** to avoid Dec 24–25 Christmas Eve/Day drop-offs.

| #   | Name        | Track (Basic / Interview) | Sign-in Email (for Allowlist) | Confirmed Slot (PHT) | Funding Option | Status  |
| --- | ----------- | ------------------------- | ----------------------------- | -------------------- | -------------- | ------- |
| 1   | _(fill in)_ | Basic                     |                               |                      |                | Invited |
| 2   | _(fill in)_ | Basic                     |                               |                      |                | Invited |
| 3   | _(fill in)_ | Basic                     |                               |                      |                | Invited |
| 4   | _(fill in)_ | Basic                     |                               |                      |                | Invited |
| 5   | _(fill in)_ | Basic                     |                               |                      |                | Invited |
| 6   | _(fill in)_ | Interview                 |                               |                      |                | Invited |
| 7   | _(fill in)_ | Interview                 |                               |                      |                | Invited |

---

## 3. Outreach Message Templates

### Basic Tester Invite (Stellar PH Chapter / Returning Month 1 Testers)

> Hi {name}! We're kicking off **Month 2 of HeyPay** — moving from testnet to our **invite-only Stellar Mainnet pilot** with real PayMongo peso payouts!
>
> We'd love to invite you as a **Week 1 Basic Tester (~20 mins)**:
>
> - **Zero out-of-pocket risk:** We'll pre-fund your pilot test wallet with a small amount of XLM & USDC under strict pilot caps (we will _never_ ask for your seed phrase or bank password).
> - **What you'll test:** Sign in with your allowlisted email, scan & pay our test merchant QR in XLM and USDC, try a capped amount check, and verify your receipt on Stellar Expert.
> - **Holiday timing:** Since Dec 24–25 is Christmas, could you do a quick 20-minute slot on **Wed Dec 23 (evening)** or **Thu Dec 24 (morning)** PHT?
> - **Thank-you:** ₱200 via GCash once you finish the short survey + 3 screenshots.
>
> Reply with your **sign-in email** (so we can allowlist you) and your preferred slot!

### Interview Tester Invite (1–2 Slots)

> Hi {name}! We're launching HeyPay's **invite-only Stellar Mainnet pilot** this week and looking for **1–2 recorded interview testers (~60 mins on Loom)**.
>
> - We'll pre-fund a small capped pilot balance so you test real XLM/USDC → PayMongo PHP payments with **₱0 personal risk**.
> - We'll ask for your honest feedback on real-money trust, pilot limit clarity, and payout confidence.
> - **Thank-you:** ₱500 via GCash once you submit your Loom link, screenshots, and answers.
> - Could you make a slot on **Wed Dec 23** or **Thu Dec 24 morning PHT**?
>
> Reply with your **sign-in email** (for the pilot allowlist) and a good time window!

---

## 4. Forms & Guide Links Checklist (Reusing Month 1 `week-1/forms.gs` Pattern)

- [ ] Clone `docs/testing-guides/week-1/forms.gs` -> `docs/testing-guides/month2-week-1/forms.gs` (Tuesday `#281`) and create Month 2 Week 1 Google Forms (`SURVEY_URL`, `BUG_FORM_URL`, `HANDIN_URL`).
- [ ] Add file-upload questions in Google Forms editor (screenshots / Loom hand-in).
- [ ] Save form URLs into `docs/testing-guides/month2-week-1/vars.json` so `#281` PDFs render cleanly via `pnpm docs:guide`.
- [ ] Record confirmed tester count and allowlist readiness in a comment on GitHub issue `#277`.
