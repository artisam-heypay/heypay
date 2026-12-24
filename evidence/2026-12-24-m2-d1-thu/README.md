# M2-D1 Thursday, December 24: testing day

Issues: #285, #286, #287, #288. Branch `test/m2-d1-thu`, built on `7fe87bc` (the commit the live app ran that day).

Everything here ran on a separate local copy of the app with a throwaway database, on Stellar **Testnet**. PayMongo was a local stand-in (its payout references start with `tr_SIM`), except for one real ₱1 payout, described next. No test payment was made on the live app.

## A real PayMongo payout that failed, and its refund

One payment of ₱1.00, `TXN-25KOZKFK`, went to a test shop whose bank account cannot exist: BPI, number `0000000000`. The staging copy used the live PayMongo key, with a guard that let nothing else out but ₱1 to that number.

| Time (PHT) | What happened                                                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------------------------- |
| 3:23:14 PM | The customer's 0.1344729 XLM went into the escrow (Testnet, `36f28d6986f3…`)                                              |
| 3:23:17 PM | PayMongo took the payout as pending: `tr_00a53fd75e6ab4e15284c11f`, live mode                                             |
| 3:23:49 PM | PayMongo reported it failed, code `AC01` (the account does not exist)                                                     |
| 3:23:54 PM | The escrow gave the same 0.1344729 XLM back (Testnet, `abf823869672f64d3cd28d86aaa95e5753d5dfdf36698b0a846b14c4407b12fe`) |

The customer waited 47 seconds and read "Payment refunded" with the reason (`after/real-paymongo-refund.png`). PayMongo lists a ₱10 fee on the failed payout.

**Still to prove for #290:** the same thing with the escrow on Stellar mainnet. Here PayMongo was real and the crypto was Testnet.

PayMongo's test mode could not be used: the account has no test wallet, so it answers 404 or 500 to every transfer.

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
| Everyone | The 21st sign-in from one Wi-Fi in 15 minutes was refused, right password or not           | Only wrong passwords count; 45 of 45 got in                     |
| Customer | Stellar's server busy for a moment: the payment failed at once                             | Asked again up to three times, and nothing is sent twice        |

The refunds that waited are `TXN-5XMCWJN2` and `TXN-J2EQ57EH`, about 6 minutes each. The three made together after the fix are `TXN-MYKUFEVI`, `TXN-FO7FWE4H`, `TXN-HQOD23PB`. Repeated on the final build, they took 25, 29 and 33 seconds. The busy-server failure is `TXN-YOXHXKXN`.

`before/` and `after/` hold the screens.

## Checks on the final code

| Check                                                     | Result                              |
| --------------------------------------------------------- | ----------------------------------- |
| `vitest run`                                              | 1,552 passed, 0 failed, 15 left out |
| The 15 left out, run on their own against Stellar Testnet | 15 passed                           |
| Playwright, real browser                                  | 11 passed (6 of them new)           |
| Escrow contract (`pnpm contract:test`)                    | 18 passed                           |
| Lint, types, format, build, `pnpm audit --prod`           | pass                                |
| Payments left stuck or money left on hold after all of it | 0                                   |
