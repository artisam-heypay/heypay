# Month 2, Week 2: find and confirm testers

Issue #296. Send these messages on Monday, December 28.

This week HeyPay adds a way for a shop's own website to take HeyPay payments and to be told by HeyPay when an order is paid. So we need people who sell, and people who build websites. The parts they will test are being built on Tuesday and Wednesday.

## Who we need

| Group                                                                | How many | What they do                                                       | Time   |
| -------------------------------------------------------------------- | -------- | ------------------------------------------------------------------ | ------ |
| Shop owners and online sellers who already take QR Ph, GCash or Maya | 5        | A short talk. No app, no account, no money.                        | 15 min |
| Basic testers (last week's testers are fine)                         | 3 to 5   | Buy one item in our sample store with HeyPay, then answer a survey | 20 min |
| Developers or student builders                                       | 2        | Connect the sample store to HeyPay, with their screen recorded     | 60 min |

The five seller talks are in the Month 2 Customer Development Plan. They are our biggest gap: we have not interviewed a real shop owner yet.

## Dates

| Day        | Plan                                                             |
| ---------- | ---------------------------------------------------------------- |
| Mon Dec 28 | Send the messages                                                |
| Tue Dec 29 | Follow up once. Seller talks can start, they do not need the app |
| Wed Dec 30 | Holiday (Rizal Day). Add confirmed testers on the Invites page   |
| Thu Dec 31 | Test slots until 6 PM                                            |
| Fri Jan 1  | Holiday. No slots                                                |
| Sat Jan 2  | Main test day                                                    |
| Sun Jan 3  | Last day to finish. Survey closes at 11:59 PM                    |

## Before anyone tests

1. Add each tester's sign-in email at <https://app.heypayfi.xyz/admin/invites>, with the note "Week 2 tester". Sellers who only talk to us do not need an invite.
2. Ask at least one new tester to sign up by **email and password**, not Google. No sign-up code email has gone out since November 5, so this shows if they work again.
3. Check the money in the PayMongo wallet. It held ₱701.94 on December 28. Each payout costs the amount plus a ₱10 fee, so ten ₱20 payments use ₱300.

## Tester list

Keep names and emails out of GitHub. The repository is public.

| #   | Name | Group     | Sign-in email | Slot | Status  | Invited in the app |
| --- | ---- | --------- | ------------- | ---- | ------- | ------------------ |
| 1   |      | Seller    | not needed    |      | To send | not needed         |
| 2   |      | Seller    | not needed    |      | To send | not needed         |
| 3   |      | Seller    | not needed    |      | To send | not needed         |
| 4   |      | Seller    | not needed    |      | To send | not needed         |
| 5   |      | Seller    | not needed    |      | To send | not needed         |
| 6   |      | Basic     |               |      | To send | No                 |
| 7   |      | Basic     |               |      | To send | No                 |
| 8   |      | Basic     |               |      | To send | No                 |
| 9   |      | Developer |               |      | To send | No                 |
| 10  |      | Developer |               |      | To send | No                 |

## Message: shop owner or online seller

> Hi {name}! I'm building HeyPay, an app that lets people pay a shop's QR code while the shop still gets pesos in its GCash, Maya or bank account.
>
> Can I ask you a few questions about how you take payments today? It's a 15-minute call or chat. You don't need to install anything, and I'm not selling anything.
>
> I'm free tomorrow (Tuesday), Thursday before 6 PM, or Saturday. Which is best for you?

## Message: basic tester

> Hi {name}! We have a new HeyPay test this week. You buy one item in our small online store, pay with HeyPay, and check that your order turns to Paid.
>
> - It takes about 20 minutes, on a phone or a computer.
> - It uses real money, but we put it in your HeyPay wallet first. You don't spend your own.
> - You get ₱200 on GCash after you finish the survey and screenshots.
>
> Can you do it on **Thursday, December 31 before 6 PM**, or on **Saturday, January 2**? Please send me the time and the email you will sign in with, so I can invite you.
>
> We will never ask for a secret phrase, a bank password or a card number.

## Message: developer or student builder

> Hi {name}! HeyPay now has an API for online stores. I'm looking for 2 developers to try it before we open it to more people.
>
> You run our sample store, connect it to HeyPay with an API key, take one small payment, and check the signed message HeyPay sends when the order is paid. We want to see where the docs are unclear.
>
> - It takes about 60 minutes on a laptop, recorded with Loom (screen and voice).
> - It uses a small amount of real money, which we give you first.
> - You get ₱500 on GCash after you send the recording and your answers.
>
> Can you do it on **Thursday, December 31 before 6 PM**, or on **Saturday, January 2**? Please send me the time and the email you will sign in with, so I can invite you.
>
> We will never ask for a secret phrase, a bank password or a card number.

## Follow-up, one day later

> Hi {name}! Just checking if you saw my message about HeyPay. If this week is too busy because of the holidays, that's fine. Just tell me and I'll ask you next time.

## Questions for the seller talk

Ask about what they really did, not what they might do. Write the answers down word for word. Ask before you record.

1. What do you sell, and where (shop, Facebook, Shopee, own website)?
2. How do customers pay you now? Which way is used most?
3. Tell me about the last time someone paid you by QR or GCash. What did you do to check that the money came in?
4. How do you know which payment belongs to which order?
5. When was the last time a payment got mixed up, was late or was fake? What happened, and what did it cost you?
6. How many QR or e-wallet payments do you get on a normal day? Who checks them?
7. If you have a website or POS: what happens to an order after the customer pays? What do you still do by hand?
8. Has a customer ever asked to pay with crypto? What did you say?
9. **Only now explain HeyPay:** the customer pays from crypto, you get pesos in the account you already use, and your order is marked paid by itself. What is your first reaction?
10. What would stop you from using it?
11. Who else should I talk to?

What we want to learn: do sellers have trouble matching payments to orders, and would automatic matching make them take HeyPay? If most say they have no such trouble, our idea is wrong, and that is worth knowing.

## Links

- Bug report form: same as last week, <https://docs.google.com/forms/d/e/1FAIpQLSc5O9IEj6MMzwbGuEbnGxqq-Vx2tyoKJjfd8xRiXi4MO0b2mA/viewform>
- Survey: made by running `createMonth2Week2Survey` in `forms.gs` in this folder. Run it after the guide is final (#300), so the questions match the screens.
