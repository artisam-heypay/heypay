# What a payer sees when the connection drops

Ran on January 1, 2027 on a developer's machine, on Stellar testnet with throwaway accounts. The lost answer was made by replacing HeyPay's reply with a 502 error page. Nothing ran on the live app.

| Screen                   | What it shows                                                                                                     |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `send-check-again-*.png` | A send whose answer was lost. The payer checks the same send again. It cannot send twice.                         |
| `swap-check-again-*.png` | A swap whose answer was lost. Checking again asks about the same swap. The swap price is made up for the picture. |
| `pay-following-*.png`    | A payment whose answer was lost. HeyPay keeps checking and asks the payer not to pay again yet.                   |
| `pay-not-taken-*.png`    | The same payment after HeyPay made sure it was never taken. On a phone the message is scrolled above the Pay bar. |

Each screen is shown at 1440 px and 360 px wide.

`tests/e2e/payer-send.spec.ts` runs the send for real on testnet: the answer is lost, the payer checks again, and exactly one send arrives.
