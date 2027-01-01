"use client";
import { useEffect } from "react";

let lastMessage = "";

/** Says next to a copy button what came of it, to the eye and to a screen reader. */
function report(button: HTMLElement, copied: boolean) {
  const status = button.parentElement?.querySelector("[role=status]");
  if (!status) return;
  let message = copied ? "Copied" : "Copy failed";
  // VoiceOver skips a message that is the same as the one before it.
  if (message === lastMessage) message += "\u00A0";
  lastMessage = message;
  button.toggleAttribute("data-copied", copied);
  status.textContent = message;
  clearTimeout(Number(button.dataset.timer));
  button.dataset.timer = String(
    window.setTimeout(() => {
      button.removeAttribute("data-copied");
      status.textContent = "";
    }, 2_500),
  );
}

async function copy(button: HTMLElement, target: HTMLElement) {
  try {
    await navigator.clipboard.writeText(target.innerText.trim() + "\n");
    report(button, true);
  } catch {
    report(button, false);
  }
}

function listenForCopies(signal: AbortSignal) {
  if ("CommandEvent" in window) {
    // Command events do not bubble, so this listens while they go down.
    const onCommand = (e: Event) => {
      const { command, source } = e as Event & { command: string; source: HTMLElement };
      if (command === "--copy") void copy(source, e.target as HTMLElement);
    };
    document.addEventListener("command", onCommand, { capture: true, signal });
    return;
  }
  const onClick = (e: MouseEvent) => {
    const button = (e.target as Element).closest<HTMLElement>('button[command="--copy"]');
    const target = document.getElementById(button?.getAttribute("commandfor") ?? "");
    if (button && target) void copy(button, target);
  };
  document.addEventListener("click", onClick, { signal });
}

/** Marks the section being read in every contents list on the page. */
function followSections(signal: AbortSignal) {
  const sections = [...document.querySelectorAll<HTMLElement>("[data-doc-section]")];
  const links = document.querySelectorAll<HTMLAnchorElement>("[data-doc-contents] a");
  let frame = 0;
  const mark = () => {
    frame = 0;
    const line = window.innerHeight * 0.3;
    // The last section can be too short to ever reach the line.
    const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
    const current = atEnd
      ? sections.at(-1)
      : sections.filter((s) => s.getBoundingClientRect().top <= line).at(-1);
    for (const link of links) {
      if (current && link.hash === `#${current.id}`) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    }
  };
  const later = () => {
    frame ||= requestAnimationFrame(mark);
  };
  signal.addEventListener("abort", () => cancelAnimationFrame(frame));
  window.addEventListener("scroll", later, { passive: true, signal });
  window.addEventListener("resize", later, { signal });
  mark();
}

/** Closes the phone's contents list once it was used, or when something else is pressed. */
function closeContents(signal: AbortSignal) {
  const list = document.querySelector<HTMLDetailsElement>("details[data-doc-contents]");
  if (!list) return;
  const onClick = (e: MouseEvent) => {
    const pressed = e.target as Element;
    if (!list.contains(pressed) || pressed.closest("a")) list.open = false;
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !list.open) return;
    if (list.contains(document.activeElement)) list.querySelector("summary")?.focus();
    list.open = false;
  };
  document.addEventListener("click", onClick, { signal });
  document.addEventListener("keydown", onKey, { signal });
}

/** What the page does beyond HTML. Without it, everything can still be read and reached. */
export function DocsBehaviour() {
  useEffect(() => {
    const controller = new AbortController();
    listenForCopies(controller.signal);
    followSections(controller.signal);
    closeContents(controller.signal);
    return () => controller.abort();
  }, []);
  return null;
}
