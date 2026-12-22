# M2-D1 Wednesday, December 23: payment and refund rehearsal

Issues: #281, #282, #283, #284. Branch `feat/m2-d1-wed`, built on `3ef8c86` (the commit the live app ran that day).

**No real money moved.** Everything here ran on a local copy of the app with a throwaway database and two throwaway escrow contracts on Stellar **Testnet**. The contract code is the same build as on Mainnet.

**PayMongo's answers were simulated**, except in `TXN-7H7BUUDV`. PayMongo's test mode answered `500 internal_server_error` to all 6 transfers sent straight to it, so a local stand-in played its part. Its payout references start with `tr_SIM`. The peso leg still has to be proven with a real payment.

## Payments

| Payment        | Amount | Coin | Result   | Time | On Stellar Testnet                       |
| -------------- | ------ | ---- | -------- | ---- | ---------------------------------------- |
| `TXN-5CRLVQ3X` | ₱20    | XLM  | SETTLED  | 47 s | deposit `93bd7ac8…`, release `09066178…` |
| `TXN-7QXTS65O` | ₱20    | USDC | SETTLED  | 44 s | deposit `92be92aa…`, release `3d27790e…` |
| `TXN-WUBNHIFQ` | ₱20    | XLM  | SETTLED  | 48 s | deposit `e608f489…`, release `dce87225…` |
| `TXN-BYPJNA7E` | ₱20    | USDC | SETTLED  | 48 s | deposit `b1192b0a…`, release `67fc0ca9…` |
| `TXN-MJVNPTVK` | ₱15    | XLM  | REFUNDED | —    | deposit `05284265…`, refund `4ad1dfc8…`  |
| `TXN-7H7BUUDV` | ₱20    | XLM  | REFUNDED | —    | deposit `e02f1f04…`, refund `d9ed1682…`  |

The four transactions of the tester run (`TXN-WUBNHIFQ`, `TXN-BYPJNA7E`) and the two of `TXN-MJVNPTVK` were looked up again on Horizon. All six succeeded.

- `TXN-WUBNHIFQ` and `TXN-BYPJNA7E` were made by a new account that followed `docs/testing-guides/month2-week-1/basic.md` from start to end.
- `TXN-MJVNPTVK` is a shop whose bank refuses the transfer (simulated). The escrow sent the money back.
- `TXN-7H7BUUDV` failed because PayMongo's test mode really answered 404, "source account not found". The escrow sent the money back.
- `TXN-2KM22J3V` also settled, after 182 s. It waited while the stand-in was being set up, so its time means nothing.
- `TXN-YEFVAXUF` failed before any money moved: the wallet could not cover Testnet's network fee, which was 49 to 97 XLM per escrow deposit that day.

## Also checked

- An email that is not invited cannot sign up. An invited one can.
- ₱300 is refused before any money moves.
- Two shops were registered and approved in the admin pages.
- 18 pages were opened with the app set to Mainnet. None mentions Testnet, test mode, free XLM or the test shop. The free XLM address answers 404. Stellar links go to `/explorer/public/`.
- Two leftovers were found and fixed on this branch: the Dashboard said "Stellar Testnet", and shop sign-up offered a sample GCash number.

## Open risk

HeyPay sets aside 0.2 XLM for the escrow fee and signs whatever fee the network asks for, with no upper limit. A simulated deposit on Mainnet cost 0.10 XLM that day, so this is not a problem now. If Mainnet fees jumped like Testnet's did, the payer would pay the difference.

## Quality checks

| Check                                     | Result                          |
| ----------------------------------------- | ------------------------------- |
| Unit and integration tests                | 1,483 passed, 15 skipped        |
| Escrow contract tests                     | 18 passed                       |
| Type check, lint, build                   | Clean                           |
| `pnpm audit --prod`                       | Passes, 2 known issues ignored  |
| Browser tests in `tests/e2e` (Playwright) | Not run locally, they run in CI |
