import type { Route } from "next";
import type { ReactNode } from "react";
import { buttonStyle } from "./button-style.ts";
import type { ButtonVariant } from "./button-style.ts";
import { Link } from "./link.tsx";

type Props<T extends string> = {
  href: Route<T>;
  variant?: ButtonVariant;
  className?: string;
  /** Runs before the page opens. `preventDefault()` keeps it from opening, for whoever does that in another way. */
  onNavigate?: (event: { preventDefault: () => void }) => void;
  children: ReactNode;
};

/** A link to another page of this site that carries the weight of a button. */
export function ButtonLink<T extends string>({ href, variant = "primary", className, onNavigate, children }: Props<T>) {
  return (
    <Link className={buttonStyle(variant, className)} href={href} onNavigate={onNavigate}>
      {children}
    </Link>
  );
}
