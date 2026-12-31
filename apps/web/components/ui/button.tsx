"use client";

import { useId } from "react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "@/lib/classes.ts";
import { buttonStyle } from "./button-style.ts";
import type { ButtonVariant } from "./button-style.ts";
import { Spinner } from "./icons.tsx";

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "disabled"> & {
  variant?: ButtonVariant;
  /** Adds a turning sign and ignores clicks. */
  isLoading?: boolean;
  /**
   * Why the button can't be used now. The reason appears below it, and the button stays
   * reachable with the keyboard, so that everybody gets to know the reason.
   */
  disabledReason?: string | null | undefined;
  /** Says what the button does: `Claim 3 payouts`, never `Submit`. */
  children: ReactNode;
};

export function Button({
  variant = "primary", isLoading = false, disabledReason = null, className, onClick, type = "button", children, ...rest
}: Props) {
  const reasonId = useId();
  const isDisabled = disabledReason !== null;
  const button = (
    <button
      {...rest}
      aria-busy={isLoading || undefined}
      aria-describedby={isDisabled ? reasonId : rest["aria-describedby"]}
      aria-disabled={isDisabled || isLoading || undefined}
      className={buttonStyle(variant, cx(isLoading && "cursor-progress", className), isDisabled)}
      onClick={(event) => {
        if (isDisabled || isLoading) event.preventDefault();
        else onClick?.(event);
      }}
      type={type}
    >
      {isLoading && <Spinner />}
      {children}
    </button>
  );
  if (!isDisabled) return button;
  return (
    <div className="flex max-w-full flex-col items-start gap-2">
      {button}
      <p className="max-w-measure text-15 text-muted" id={reasonId}>
        {disabledReason}
      </p>
    </div>
  );
}
