# Month 2, Week 2 send-out checklist

**Status on December 30: nearly ready.** The sample store and the API docs are built, and both guides match their real screens. The docs and code links open. One real ₱20 purchase in the online store was made on December 30 and worked, which covers the payment part of step 7. The survey is open and both PDFs are made (steps 8 and 10). Check before sending: the invites (step 4) and the hand-in form (step 9).

- **Basic:** Sunday, January 3, 11:59 PM PHT. ₱200 for a completed survey and 3 screenshots, sent by GCash on January 4 or 5.
- **Recorded test (everyday people, no tech skills):** Sunday, January 3, 11:59 PM PHT. ₱500 for the Loom, 3 screenshots and the answers page, sent by GCash within 3 days.
- **Developer test:** moved to Week 3, issue #357. The draft is `docs/testing-guides/month2-week-3/developer-test.md`.

Testers pay with **real money**, funded by us. Do not send anything until every line under "Before sending" is done.

## Before sending

1. **Webhooks live.** #298 and #299 are on app.heypayfi.xyz.
2. **Sample store live.** It has an item for ₱20.00 and shows a link to Stellar on a paid order. Put its address in `STORE_URL`, its code in `STORE_REPO_URL` and the docs in `API_DOCS_URL`.
3. **Shop logins.** None this week. Only the developer test needs them (#357).
4. **Invites.** Add each tester's email on the admin **Invites** page, with the note "Week 2 tester".
5. **Sign-up emails.** Make one new account by email and check that the 6-digit code arrives.
6. **Money.** ₱20 plus a ₱10 PayMongo fee for each payment. A basic tester pays once, a recorded tester pays twice. Send 15 XLM to each new tester.
7. **Dry run.** One of us follows both guides from start to end on the live app, and fixes every sentence that does not match the screen (#303). Include the phone scan in step 3 of the recorded test: it has not been tried with this store yet.
8. **Survey.** Run `createMonth2Week2Survey` in `forms.gs`, put the link in `SURVEY_URL`.
9. **Hand-in form.** Run `updateHandInForMonth2Week2` once. The link stays the same.
10. **PDFs.**
    ```sh
    pnpm docs:guide docs/testing-guides/month2-week-2/basic.md
    pnpm docs:guide docs/testing-guides/month2-week-2/interview.md
    ```

## During each session

1. Be online in the chat. The tester sends a wallet address that starts with **G**, 56 characters long.
2. Send it 15 XLM on Stellar Mainnet, with no memo. A payment to a wrong address cannot be taken back.
3. A tester says a payment is stuck? Tell them not to pay again. Find it in the admin pages by its **TXN-** code.

## Test cases

| Issue #300                                               | Basic guide | Recorded test |
| -------------------------------------------------------- | ----------- | ------------- |
| TC1 create and revoke an API key                         | —           | Week 3, #357  |
| TC2 set the webhook address and send a test event        | —           | Week 3, #357  |
| TC3 buy an item in the sample store                      | Steps 2, 3  | Steps 2, 3    |
| TC4 the order turns to Paid, with the release hash shown | Steps 3, 4  | Steps 2, 3, 4 |

The seller questions (how they match QR payments to orders) are in the survey, in question 5 of the recorded test, and in `outreach-plan.md`.
