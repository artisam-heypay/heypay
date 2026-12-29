// A little longer than the store waits for HeyPay.
const LONGEST_ANSWER = 12_000;

let sentButton = null;
let sentLabel = "";
let timer;

document.addEventListener("submit", (event) => {
  if (sentButton) {
    event.preventDefault();
    return;
  }
  sentButton = event.submitter ?? event.target.querySelector("button");
  sentLabel = sentButton.textContent;
  sentButton.textContent = sentButton.dataset.busy;
  sentButton.setAttribute("aria-disabled", "true");
  // The answer may never replace this page: it opened in a new tab, or the visitor stopped it.
  timer = setTimeout(enableButton, LONGEST_ANSWER);
});

function enableButton() {
  clearTimeout(timer);
  if (!sentButton) return;
  sentButton.textContent = sentLabel;
  sentButton.removeAttribute("aria-disabled");
  sentButton = null;
}

// The Back button can bring this page back as it was, with the button still busy.
window.addEventListener("pageshow", (event) => {
  if (event.persisted) enableButton();
});
