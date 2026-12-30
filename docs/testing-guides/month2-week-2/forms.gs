/**
 * Creates the Google Form for the month 2, week 2 basic test (buy one item in
 * the sample store with HeyPay), plus its response spreadsheet.
 *
 * Draft of December 28. Check the questions against the final guide (#300)
 * before running this: the sample store was not built yet when they were written.
 *
 * Run once, signed in to the Google account that owns the earlier forms:
 *   1. Open https://script.google.com, click New project, paste this file.
 *   2. Select createMonth2Week2Survey and click Run. Allow the access it asks for.
 *   3. Copy the "public" link from the execution log into SURVEY_URL in
 *      docs/testing-guides/month2-week-2/vars.json, then render basic.pdf.
 *
 * Questions kept from earlier weeks are worded the same, so the weeks compare.
 */
function createMonth2Week2Survey() {
  const sheet = SpreadsheetApp.create("HeyPay pilot — month 2 week 2 responses");
  const form = basicSurvey_();
  form.setDestination(FormApp.DestinationType.SPREADSHEET, sheet.getId());
  Logger.log("SURVEY_URL public: " + form.getPublishedUrl());
  Logger.log("SURVEY_URL edit:   " + form.getEditUrl());
  Logger.log("Responses: " + sheet.getUrl());
}

// ---- helpers ----

function newForm_(title, description) {
  const form = FormApp.create(title, true); // true = published, so testers can open it
  form.setDescription(description);
  form.setCollectEmail(false);
  form.setProgressBar(true);
  form.setConfirmationMessage("Thank you! We got your answers.");
  return form;
}

function section_(form, title, help) {
  const item = form.addPageBreakItem().setTitle(title);
  if (help) item.setHelpText(help);
  return item;
}

function short_(form, title, required, help) {
  const item = form.addTextItem().setTitle(title).setRequired(!!required);
  if (help) item.setHelpText(help);
  return item;
}

function long_(form, title, required, help) {
  const item = form.addParagraphTextItem().setTitle(title).setRequired(!!required);
  if (help) item.setHelpText(help);
  return item;
}

function choice_(form, title, choices, required, other) {
  const item = form
    .addMultipleChoiceItem()
    .setTitle(title)
    .setChoiceValues(choices)
    .setRequired(!!required);
  if (other) item.showOtherOption(true);
  return item;
}

function rating_(form, title, low, high) {
  return form
    .addScaleItem()
    .setTitle(title)
    .setBounds(1, 5)
    .setLabels(low || "Not at all", high || "Very")
    .setRequired(true);
}

function url_(form, title, required, help) {
  return short_(form, title, required, help).setValidation(
    FormApp.createTextValidation()
      .setHelpText("Paste a full link starting with https://")
      .requireTextIsUrl()
      .build(),
  );
}

// ---- form ----

const SURVEY_TITLE = "HeyPay Quick Test — Month 2, Week 2 Survey";
const SURVEY_DESCRIPTION =
  "Keep this tab open while you follow the guide, and answer each section right after its task. " +
  "Press Submit only at the end — an unfinished survey is not saved. " +
  "There are no wrong answers. We are testing HeyPay, not you. " +
  "Never write a password, an API key or a secret phrase here.";

function basicSurvey_() {
  const form = newForm_(SURVEY_TITLE, SURVEY_DESCRIPTION);

  short_(form, "Your name", true);
  choice_(form, "What did you test on?", ["A phone", "A computer"], true, true);

  section_(form, "Sign in");
  short_(form, "Your HeyPay username", true, "Do not write your password.");
  choice_(form, "How did you sign in?", ["Email and password", "Google"], true, true);
  choice_(
    form,
    "If you signed up by email this week, did the 6-digit code reach you?",
    [
      "Yes, within 1 minute",
      "Yes, but it was slow",
      "It was in spam",
      "No",
      "I did not need a code",
    ],
    true,
  );

  section_(form, "Buy an item in the sample store");
  choice_(
    form,
    "How did you go from the store to HeyPay?",
    ["I scanned the QR code", "I opened the pay link", "I could not get to HeyPay"],
    true,
    true,
  );
  choice_(
    form,
    "Were you sure how much you would pay before you clicked?",
    ["Yes", "Partly", "No"],
    true,
  );
  choice_(
    form,
    "Did the payment go through?",
    ["Yes", "No — I saw an error", "No — my money was refunded", "No — I got stuck before paying"],
    true,
  );
  choice_(
    form,
    "Did your order in the store change to Paid by itself?",
    ["Yes, in under 1 minute", "Yes, in 1–3 minutes", "Yes, but it took longer", "No"],
    true,
  );
  short_(
    form,
    "The TXN- code of your payment",
    true,
    "In History, open the payment. The code is at the top and starts with TXN-. " +
      "If you did not make this payment, write none.",
  );
  long_(form, "After you paid, what told you the store knew about it?", true);
  long_(form, "Where did you get stuck, if anywhere?", false);

  section_(form, "About you and overall");
  choice_(
    form,
    "Do you sell anything, in a shop or online?",
    ["Yes, now", "I used to", "No"],
    true,
  );
  long_(form, "If you sell: how do you match a GCash or QR payment to an order today?", false);
  choice_(
    form,
    "Have you used crypto before (Bitcoin, USDT, a crypto wallet)?",
    ["Never", "Once or twice", "Sometimes", "Often"],
    true,
  );
  rating_(form, "How easy was it to pay the store?");
  rating_(form, "How much would you trust HeyPay with real pesos?");
  rating_(form, "How clear were the words on screen?");
  long_(form, "If a payment failed, what do you think would happen to your money?", true);
  choice_(form, "Did you finish every task?", ["Yes"], true, true).setHelpText(
    "If not, choose Other and write where you stopped.",
  );
  long_(form, "Anything else you want to tell us?", false);
  short_(form, "Your GCash number, for your ₱200", true, "Example: 0917 123 4567");
  url_(
    form,
    "Link to your Google Drive folder with your screenshots",
    true,
    "In Google Drive: right-click the folder → Share → General access: Anyone with the link → Copy link.",
  );
  return form;
}

// ---- interview hand-in (shared with the earlier weeks) ----

/**
 * Brings the shared hand-in form in line with this week's recorded test. Edits
 * the live form in place, so its link stays the same and the earlier answers are
 * kept. Safe to run more than once.
 */
function updateHandInForMonth2Week2() {
  const form = FormApp.openById("1r1HQrQ7bFp_LJ92v_MHotq9xZ5pZC_Mf7IaQj3__hzQ");
  const help = {
    "Your shop username": "Leave this empty. This test has no shop account.",
    "Your payer username": "The HeyPay username you made or used in step 1.",
    "Your screenshots, zipped":
      "One zip file with your 3 screenshots: 1-click-paid, 2-scan-paid and 3-stellar.",
  };
  form.getItems().forEach(function (item) {
    const text = help[item.getTitle()];
    if (text !== undefined) item.setHelpText(text);
    if (item.getTitle() === "Your shop username") item.asTextItem().setRequired(false);
  });
}
