# Small live bugs fixed (Support link, Payment Timeline time zone, own-wallet refusal actions)

Issue: #260 (plus two small live bugs without issues). Everything here ran on December 27, 2026 on a local production build (`next build` + `next start`) backed by local Postgres, Redis, and Stellar Testnet Horizon. Nothing ran on the live app.

## What was fixed

| Bug                                                                                                                                                                                                                                                                                                          | Evidence                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Payer menu Support link pointed to `/support` (404), and merchant Support links pointed to `/merchant/settings`. All three now point to `mailto:hello@artisam.xyz`.                                                                                                                                          | `01-payer-support-link.png`, `06-merchant-support-links.png`                                                       |
| Payment Timeline formatted event timestamps with `toLocaleString()` in the device's time zone. It now uses `formatDayTime()` in Philippine time (`Asia/Manila`). Verified in Chromium with `timezoneId: "America/New_York"`.                                                                                 | `02-payment-timeline-pht.png`                                                                                      |
| Own-wallet payers saw why a payment was refused but got no action button (#260). `PaymentRefusalNotice` now renders `Try again` and `Wallet settings` when the HeyPay wallet cannot cover the payment, and `Use HeyPay wallet` (switching mode via `PATCH /api/wallet/external` and re-quoting) when it can. | `03-own-wallet-refused-no-heypay.png`, `04-own-wallet-refused-use-heypay.png`, `05-switched-to-heypay-confirm.png` |

## Checks run at `6f94c25`

| Check                                                                              | Result                                        |
| ---------------------------------------------------------------------------------- | --------------------------------------------- |
| Failing regression tests before fix (`df379d0`, `TZ=UTC`)                          | 6 test files, 14 failed, 61 passed (75 total) |
| Targeted regression tests after fix (`6f94c25`, `TZ=UTC`)                          | 6 test files, 75 passed, 0 failed             |
| Payer, component, and lib suites (`TZ=UTC`)                                        | 54 test files, 302 passed, 0 failed           |
| Server integration tests (`quote-own-wallet`, `wallet-external`, `payments`)       | 3 test files, 36 passed, 0 failed             |
| `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm build`                   | All exited 0                                  |
| Live Chromium checks (`America/New_York` time zone, real Testnet Horizon accounts) | All 5 checks passed                           |
