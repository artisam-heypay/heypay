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
let countdown;
const { performance } = window;

function prepareOrder(responseStart = performance.now()) {
  clearTimeout(countdown);
  const deadline = order.querySelector(".deadline");
  if (deadline) startCountdown(deadline, responseStart);
  const button = order.querySelector("[data-check]");
  if (button) {
    button.hidden = false;
    button.addEventListener("click", () => check(true));
    showActivity();
  }
  // A closed order can still change: the link to Stellar comes later, and a payment made
  // in the last moment can settle after the time to pay.
  if (["OPEN", "PROCESSING"].includes(order.dataset.status)) closedAt = null;
  else closedAt ??= Date.now();
}

function startCountdown(deadline, responseStart) {
  // Use the store's clock and account for time spent loading the first page.
  const remaining =
    Date.parse(deadline.querySelector("time").dateTime) - Number(deadline.dataset.now);
  const clock = document.createElement("strong");
  clock.setAttribute("role", "timer");
  deadline.replaceChildren("Expires in ", clock);
  const end = Date.now() + remaining - (performance.now() - responseStart);
  function tick() {
    const ms = end - Date.now();
    if (ms <= 0) return finishCountdown();
    const seconds = Math.ceil(ms / 1000);
    clock.textContent = [Math.floor(seconds / 60), seconds % 60]
      .map((n) => String(n).padStart(2, "0"))
      .join(":");
    deadline.classList.toggle("ending", seconds <= 60);
    countdown = setTimeout(tick, ms % 1000 || 1000);
  }
  countdown = setTimeout(tick, 0);
}

function finishCountdown() {
  const template = order.querySelector("#checking");
  const heading = order.querySelector("h1");
  const hadFocus = order.contains(document.activeElement);
  order.querySelector("figure")?.remove();
  order.querySelector(".order-body").replaceWith(template.content);
  document.title = document.title.replace(heading.textContent, template.dataset.heading);
  heading.textContent = template.dataset.heading;
  order.querySelector("[data-amount]").hidden = false;
  template.remove();
  prepareOrder();
  if (hadFocus) heading.focus();
  announcement.textContent = heading.textContent + ". Checking payment status. Do not pay again.";
  check();
}

function isFinished() {
  return order.dataset.status === "NEW" || order.dataset.hasProof === "true";
}

function stopChecking() {
  const note = order.querySelector("[data-updates-note]");
  if (!note) return;
  note.hidden = false;
  order.querySelector(".activity").hidden = true;
  order.querySelector("[data-connection-error]").hidden = true;
  order.querySelector("[data-check]").hidden = true;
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

async function check(manual = false) {
  if (checking || isFinished()) return;
  checking = true;
  const button = order.querySelector("[data-check]");
  const progress = order.querySelector("progress");
  if (progress && window.matchMedia("(prefers-reduced-motion: no-preference)").matches) {
    progress.animate([{ rotate: "0turn" }, { rotate: "1turn" }], {
      duration: 900,
      easing: "ease-in-out",
    });
  }
  if (manual && button) {
    order.querySelector("[data-checked]").hidden = true;
    button.textContent = "Checking…";
    button.setAttribute("aria-disabled", "true");
  }
  try {
    const latest = await (await get(order.dataset.statusUrl)).json();
    const changed =
      latest.status !== order.dataset.status || String(latest.hasProof) !== order.dataset.hasProof;
    if (changed) {
      await showLatestOrder();
      manual = false;
    } else if (manual || failedChecks) {
      announcement.textContent = order.querySelector("#activity-label")?.textContent ?? "";
    }
    failedChecks = 0;
  } catch {
    failedChecks += 1;
    if (failedChecks === 1) announcement.textContent = "Connection lost. Retrying automatically.";
  }
  checking = false;
  showActivity(manual);
  planNextCheck();
}

function showActivity(manual = false) {
  const activity = order.querySelector(".activity");
  if (!activity) return;
  const error = order.querySelector("[data-connection-error]");
  const retry = order.querySelector("[data-check]");
  order.querySelector("[data-updates-note]").hidden = true;
  activity.hidden = failedChecks > 0;
  error.hidden = !failedChecks;
  retry.removeAttribute("aria-disabled");
  retry.textContent = failedChecks ? "Retry now" : "Check status";
  order.querySelector("[data-checked]").hidden = !manual || failedChecks > 0;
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

prepareOrder(performance.getEntriesByType("navigation")[0]?.responseStart);
planNextCheck();
