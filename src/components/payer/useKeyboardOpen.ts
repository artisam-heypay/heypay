"use client";
import { useSyncExternalStore } from "react";

// More than a browser's own bars take when they slide in, less than any keyboard.
const KEYBOARD_MIN_PX = 150;

function subscribe(onChange: () => void): () => void {
  window.visualViewport?.addEventListener("resize", onChange);
  return () => window.visualViewport?.removeEventListener("resize", onChange);
}

function keyboardOpen(): boolean {
  const view = window.visualViewport;
  if (!view) return false;
  // Zooming in shrinks the view too, so its height is taken back to full size.
  return document.documentElement.clientHeight - view.height * view.scale > KEYBOARD_MIN_PX;
}

/** Whether the phone's on-screen keyboard covers part of the page. */
export function useKeyboardOpen(): boolean {
  return useSyncExternalStore(subscribe, keyboardOpen, () => false);
}
