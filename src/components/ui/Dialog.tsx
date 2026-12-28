"use client";
import { useLayoutEffect, useRef, type PointerEvent, type ReactNode } from "react";

/** Put on the control that should have the keyboard first, as `ref={focusFirst}`. */
export function focusFirst(el: HTMLElement | null): void {
  // React's own autoFocus runs before the dialog is open, when nothing can have focus.
  el?.setAttribute("autofocus", "");
}

function isOutside(e: PointerEvent<HTMLDialogElement>): boolean {
  const box = e.currentTarget.getBoundingClientRect();
  return (
    e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom
  );
}

/**
 * A native modal dialog, open for as long as it is rendered. The browser puts it
 * over everything, keeps the keyboard inside, puts the page behind out of reach,
 * closes it on Escape, and gives focus back to what opened it.
 */
export function Dialog({
  onClose,
  labelledBy,
  label,
  describedBy,
  locked = false,
  className,
  children,
}: {
  /** Escape, Android's back gesture, or a press outside the dialog. */
  onClose: () => void;
  /** The id of the heading that names the dialog, or `label` when there is none. */
  labelledBy?: string;
  label?: string;
  describedBy?: string;
  /** Nothing closes it from outside, for example while its request is on the way. */
  locked?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // Pressing inside and letting go outside, as when selecting text, is not leaving.
  const pressedOutside = useRef(false);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    // The tests' browser (jsdom) has no modal dialogs.
    if (typeof dialog.showModal !== "function") {
      dialog.setAttribute("open", "");
      return;
    }
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={labelledBy}
      aria-label={label}
      aria-describedby={describedBy}
      onCancel={(e) => {
        if (locked) e.preventDefault();
      }}
      onClose={(e) => {
        if (!e.currentTarget.open) onClose();
      }}
      onPointerDown={(e) => {
        pressedOutside.current = isOutside(e);
      }}
      onPointerUp={(e) => {
        if (!locked && pressedOutside.current && isOutside(e)) onClose();
      }}
      className={className}
    >
      {children}
    </dialog>
  );
}
