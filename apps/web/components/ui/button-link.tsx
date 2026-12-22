import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { buttonStyle } from "./button-style.ts";
import type { ButtonVariant } from "./button-style.ts";

type Props<T extends string> = {
  href: Route<T>;
  variant?: ButtonVariant;
  className?: string;
  /** Runs before the page changes, for example to close a dialog. */
  onClick?: () => void;
  children: ReactNode;
};

/** A link to another page of this site that carries the weight of a button. */
export function ButtonLink<T extends string>({ href, variant = "primary", className, onClick, children }: Props<T>) {
  return (
    <Link className={buttonStyle(variant, className)} href={href} onClick={onClick}>
      {children}
    </Link>
  );
}
