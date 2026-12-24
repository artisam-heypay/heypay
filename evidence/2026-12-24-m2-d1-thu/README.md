# M2-D1 Thursday, December 24: testing day

Issues: #285, #286, #287, #288. Branch `test/m2-d1-thu`, built on `7fe87bc` (the commit the live app ran that day).

**No real money moved.** Everything here ran on a local copy of the app with a throwaway database, on Stellar **Testnet**. PayMongo was a local stand-in: its payout references start with `tr_SIM`. The live app was not touched.

## What was wrong and is fixed

| Seen by  | Before                                                                                     | Now                                                             |
| -------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| Customer | A refund could wait over 5 minutes when two payments ended together                        | Three refunds at the same moment: back in 23, 27 and 35 seconds |
| Customer | Tap Pay twice, or go Back after paying: an error and "Pay again" for a paid bill           | "Already paid", with links to History and New payment           |
| Customer | Too little XLM: a full-screen error covered "Add XLM" and "Pay with USDC"                  | The buttons stay on screen                                      |
| Customer | XLM that Stellar keeps locked was offered, then refused at the last step                   | Refused at the first step, with "Add XLM"                       |
| Customer | The code email fails: the form is emptied, and a few tries lock the person out for an hour | What was typed stays, and a failed email costs no try           |
| Shop     | Sales filtered from today to today: empty list and empty CSV                               | The whole Philippine day                                        |
| Shop     | "Copy link" on the QR page opened a page that does not exist                               | Removed                                                         |
| Shop     | New QR text pasted over an old one was ignored                                             | Used                                                            |
| HeyPay   | Any customer could ask for a document upload link                                          | Shops only                                                      |
| HeyPay   | An admin could switch on a shop with no bank account, or lock themselves out               | Refused, with the reason                                        |

The refunds that waited are `TXN-5XMCWJN2` and `TXN-J2EQ57EH`, about 6 minutes each. The three made together after the fix are `TXN-MYKUFEVI`, `TXN-FO7FWE4H`, `TXN-HQOD23PB`.

`before/` and `after/` hold the screens.

## Checks on the final code

| Check                                                     | Result                              |
| --------------------------------------------------------- | ----------------------------------- |
| `vitest run`                                              | 1,546 passed, 0 failed, 15 left out |
| The 15 left out, run on their own against Stellar Testnet | 15 passed                           |
| Playwright, real browser                                  | 11 passed (6 of them new)           |
| Escrow contract (`pnpm contract:test`)                    | 18 passed                           |
| Lint, types, format, build, `pnpm audit --prod`           | pass                                |
| Payments left stuck or money left on hold after all of it | 0                                   |
