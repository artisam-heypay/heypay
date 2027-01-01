"use client";
import { forwardRef, useState, type ComponentProps } from "react";
import { FloatingInput } from "./FloatingInput";
import { Icon } from "./Icon";

type Props = Omit<ComponentProps<typeof FloatingInput>, "type" | "trailing">;

/** A password field whose owner can look at what they typed. */
export const PasswordInput = forwardRef<HTMLInputElement, Props>(
  function PasswordInput(props, ref) {
    const [shown, setShown] = useState(false);
    return (
      <FloatingInput
        ref={ref}
        // While it is shown it is a text field, which phones like to correct.
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        {...props}
        type={shown ? "text" : "password"}
        trailing={
          <button
            type="button"
            aria-pressed={shown}
            aria-label="Show what I typed"
            onClick={() => setShown((v) => !v)}
            className="absolute inset-y-0 right-0 inline-flex w-12 items-center justify-center rounded-lg text-on-surface-variant hover:text-on-surface"
          >
            <Icon name={shown ? "visibility_off" : "visibility"} />
          </button>
        }
      />
    );
  },
);
