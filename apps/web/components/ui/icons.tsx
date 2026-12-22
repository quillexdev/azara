// Drawn on a grid of 20 with lines of 1.5, in the colour of the text around them. They only
// repeat what a word next to them says, so assistive technology skips them.
//
// Every SVG belongs in a client component. The server may stream a server component in pieces, and
// React hides a late piece of an SVG with a style attribute, which the Content-Security-Policy blocks.
"use client";

import type { ReactNode } from "react";
import { cx } from "@/lib/classes.ts";

function Icon({ children, className }: { children: ReactNode; className?: string | undefined }) {
  return (
    <svg
      aria-hidden="true"
      className={cx("size-5 shrink-0", className)}
      fill="none"
      focusable="false"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.5"
      viewBox="0 0 20 20"
    >
      {children}
    </svg>
  );
}

type Props = { className?: string };

export function CopyIcon({ className }: Props) {
  return (
    <Icon className={className}>
      <path d="M7 7h8.5v9.5H7zM12.5 4.5V3.5H4v9.5h1" />
    </Icon>
  );
}

export function CheckIcon({ className }: Props) {
  return (
    <Icon className={className}>
      <path d="m4.5 10.5 3.5 3.5 7.5-8.5" />
    </Icon>
  );
}

export function CrossIcon({ className }: Props) {
  return (
    <Icon className={className}>
      <path d="m5.5 5.5 9 9m0-9-9 9" />
    </Icon>
  );
}

/** Leads away from this site. */
export function ExternalIcon({ className }: Props) {
  return (
    <Icon className={className}>
      <path d="M8 5H4.5v10.5H15V12M11.5 4.5h4v4M15 5l-6 6" />
    </Icon>
  );
}

export function ArrowIcon({ className }: Props) {
  return (
    <Icon className={className}>
      <path d="M4 10h12m-4.5-4.5L16 10l-4.5 4.5" />
    </Icon>
  );
}

export function ChevronIcon({ className }: Props) {
  return (
    <Icon className={className}>
      <path d="m6 8 4 4 4-4" />
    </Icon>
  );
}

export function AlertIcon({ className }: Props) {
  return (
    <Icon className={className}>
      <path d="M10 3.5 17 16H3zM10 8.5v3.5M10 14v.1" />
    </Icon>
  );
}

/** Turns while something is on its way. */
export function Spinner({ className }: Props) {
  return (
    <Icon className={cx("animate-spin", className)}>
      <path d="M10 3a7 7 0 1 0 7 7" />
    </Icon>
  );
}
