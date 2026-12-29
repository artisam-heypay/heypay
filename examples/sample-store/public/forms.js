let sentButton = null;
let sentLabel = "";

document.addEventListener("submit", (event) => {
  if (sentButton) {
    event.preventDefault();
    return;
  }
  sentButton = event.submitter ?? event.target.querySelector("button");
  sentLabel = sentButton.textContent;
  sentButton.textContent = sentButton.dataset.busy;
  sentButton.setAttribute("aria-disabled", "true");
});

// The Back button can bring this page back as it was, with the button still busy.
window.addEventListener("pageshow", (event) => {
  if (!event.persisted || !sentButton) return;
  sentButton.textContent = sentLabel;
  sentButton.removeAttribute("aria-disabled");
  sentButton = null;
});
