# M2-D1 Friday, December 25: a failed payout refunded on mainnet

Issue: #290. This ran on the live app (`app.heypayfi.xyz`, commit `4edd37e`) with real XLM and a real PayMongo payout.

## The payment

One payment of ₱1.00, `TXN-GSPCLJBP`, went to "Test Shop 2", an approved shop whose bank account cannot exist: BPI, number `0000000000`.

| Time (PHT) | What happened                                                                                                                                                                              |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 3:07:53 PM | The customer pressed Pay                                                                                                                                                                   |
| 3:07:57 PM | `deposit()`: 0.1295102 XLM went into the escrow, [`00c0c6e9…51042b80`](https://stellar.expert/explorer/public/tx/00c0c6e92b30818442f0e627b50685a1cb5887d604672d7b839900c151042b80)         |
| 3:08:03 PM | PayMongo took the payout: `tr_79301465b9d965371366413a`                                                                                                                                    |
| 3:08:05 PM | PayMongo reported it failed, code `AC01` (the account does not exist)                                                                                                                      |
| 3:08:12 PM | `refund()`: the escrow gave the same 0.1295102 XLM back, [`a8bbe007…006254c8`](https://stellar.expert/explorer/public/tx/a8bbe007cc2a1befdd1882a831d4030e3aa8d835a8dfa06d7d253268006254c8) |
| 3:08:17 PM | The payment read REFUNDED                                                                                                                                                                  |

The customer had the money back about 18 seconds after pressing Pay. Nobody at HeyPay did anything in between.

## What #290 asked for

| Asked                                                                | Shown by                                                                                              |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| A real payout that fails, on mainnet                                 | `tr_79301465b9d965371366413a`, `AC01`                                                                 |
| The worker calls `refund()` and the whole amount goes back           | The two transactions above, `06-stellar-deposit.png`, `07-stellar-refund.png`, `chain-check.log`      |
| History says REFUNDED, with working links for the deposit and refund | `02-payment-refunded.png`, `03-history-refunded.png`, `04-payment-detail-both-links.png`              |
| `refund_after_timeout()` is still there and can be called            | `chain-check.log`: both escrows answer it, and refuse a payment they do not hold or gave back already |

`05-shop-sees-refunded.png` is the shop's side: REFUNDED, and nothing added to its sales. The place of the other shop is covered in `03-history-refunded.png`.

## What it cost

The customer's wallet held 1.9983725 XLM before and 1.9479846 XLM after. The difference, 0.0503879 XLM (about ₱0.39), is what the Stellar network charged for the deposit. The network keeps it, so a refund does not bring it back. The PayMongo fee was not looked up; on Thursday PayMongo listed ₱10 on a failed payout.

Test Shop 2 was suspended right after the test.

## Found by this test and fixed (live since 8:17 PM)

| Seen by  | Before                                                                                              | Now                                                                    |
| -------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Customer | The receipt showed a network fee of 0.0000100 XLM and nothing else, while the wallet paid 0.0503879 | An "Escrow fee" row with the real amount, "(not refunded)" on a refund |
| Customer | "Most taken from your wallet: 0.3295102 XLM ≈ ₱1.00": the peso amount left the fees out             | "≈ ₱2.54"                                                              |

`08-fee-fixed-local-copy.png` shows both on a local copy, with this payment's numbers.

## Found by this week's testers and fixed

One tester saw a cut-off place name under the shop's name and took it for a mistake. GCash cuts the place at 14 characters when it makes the QR code, so HeyPay never got the rest.

A shop can now type its location in Settings, or when it signs up. Customers then see that instead (`11-shop-location.png`, a local copy with a made-up place). A shop that leaves it blank still shows the place in its QR code.

## Also live since 3:00 PM (`4edd37e`)

- Sign-up asks "Payer or Merchant?" first, and shows the form only after an answer (`09-sign-up-asks-first.png`).
- Nobody can change their own account type. An admin can, and only for an account that was never used (`10-admin-puts-a-wrong-choice-right.png`). The owner of Test Shop 2 had signed up as a payer by mistake and was changed this way.

## Checks

| Check                      | Fee fix                             | With the shop location too          |
| -------------------------- | ----------------------------------- | ----------------------------------- |
| `vitest run`               | 1,596 passed, 0 failed, 15 left out | 1,601 passed, 0 failed, 15 left out |
| Playwright, real browser   | 11 passed                           | 11 passed                           |
| Lint, types, format, build | pass                                | pass                                |

The 15 left out need Stellar Testnet and were not run today.
