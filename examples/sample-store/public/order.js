const CHECK_EVERY = 3_000;
const LONGEST_WAIT = 30_000;
const CHECK_CLOSED_ORDER_EVERY = 15_000;
const STOP_CHECKING_CLOSED_ORDER_AFTER = 5 * 60_000;

const announcement = document.querySelector("#announcement");
let order = document.querySelector("#order");
let closedAt = null;
let failedChecks = 0;
let checking = false;
let timer;

function prepareOrder() {
  const localTime = new Intl.DateTimeFormat("en-PH", { dateStyle: "medium", timeStyle: "short" });
  for (const time of order.querySelectorAll("time")) {
    time.textContent = localTime.format(new Date(time.dateTime));
  }
  for (const note of order.querySelectorAll("[data-updates-note]")) {
    note.dataset.reload = note.textContent;
    note.textContent = "This page updates by itself.";
  }
  // A closed order can still change: the link to Stellar comes later, and a payment made
  // in the last moment can settle after the time to pay.
  if (!["OPEN", "PROCESSING"].includes(order.dataset.status)) closedAt ??= Date.now();
}

function isFinished() {
  return order.dataset.status === "NEW" || order.dataset.hasProof === "true";
}

function stopChecking() {
  for (const note of order.querySelectorAll("[data-updates-note]")) {
    note.textContent = note.dataset.reload;
  }
}

function planNextCheck() {
  clearTimeout(timer);
  if (document.hidden || isFinished()) return;

  let wait = CHECK_EVERY;
  if (closedAt !== null) {
    if (Date.now() - closedAt > STOP_CHECKING_CLOSED_ORDER_AFTER) return stopChecking();
    wait = CHECK_CLOSED_ORDER_EVERY;
  }
  if (failedChecks > 0) {
    wait = Math.max(wait, Math.min(CHECK_EVERY * 2 ** failedChecks, LONGEST_WAIT));
  }
  timer = setTimeout(check, wait);
}

async function get(url) {
  const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`The store answered ${response.status}`);
  return response;
}

async function check() {
  if (checking || isFinished()) return;
  checking = true;
  try {
    const latest = await (await get(order.dataset.statusUrl)).json();
    const changed =
      latest.status !== order.dataset.status || String(latest.hasProof) !== order.dataset.hasProof;
    if (changed) await showLatestOrder();
    failedChecks = 0;
  } catch {
    failedChecks += 1;
  }
  checking = false;
  planNextCheck();
}

async function showLatestOrder() {
  const text = await (await get(location.href)).text();
  const latestPage = new DOMParser().parseFromString(text, "text/html");
  const latestOrder = latestPage.querySelector("#order");
  if (!latestOrder) throw new Error("The store did not send the order");

  const hadFocus = order.contains(document.activeElement);
  const statusChanged = latestOrder.dataset.status !== order.dataset.status;
  order.replaceWith(latestOrder);
  order = latestOrder;
  prepareOrder();
  document.title = latestPage.title;
  if (hadFocus) order.querySelector("h1").focus();

  if (statusChanged) {
    order.classList.add("just-changed");
    announcement.textContent = order.dataset.announcement;
  } else if (order.dataset.hasProof === "true") {
    announcement.textContent = "The link to Stellar is ready.";
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) clearTimeout(timer);
  else check();
});

prepareOrder();
planNextCheck();
