"use client";

import type { Route } from "next";
import Link, { useLinkStatus } from "next/link";
import { cx } from "@/lib/classes.ts";
import { buttonStyle } from "./button-style.ts";
import { Spinner } from "./icons.tsx";

type Props = {
  /** Names the list, for example `Pages of payouts`. */
  label: string;
  /** Null on the first page. */
  first: Route | null;
  /** What the first page is, for somebody who doesn't come from a later one. */
  firstText?: string;
  /** Null on the last page. */
  next: Route | null;
};

/**
 * The way through a long list that comes from the server. Every page has a link of its own. Give it
 * the anchor of the list, so that the next page starts at its top.
 */
export function Pager({ label, first, firstText = "First page", next }: Props) {
  if (first === null && next === null) return null;
  return (
    <nav aria-label={label} className="flex flex-wrap gap-3">
      {first !== null && <PageLink href={first}>{firstText}</PageLink>}
      {next !== null && <PageLink href={next}>Next page</PageLink>}
    </nav>
  );
}

function PageLink({ href, children }: { href: Route; children: string }) {
  return (
    <Link className={buttonStyle("secondary")} href={href} prefetch={false}>
      <PageLabel>{children}</PageLabel>
    </Link>
  );
}

/** The sign takes the place of the words, so that the button keeps its size. */
function PageLabel({ children }: { children: string }) {
  const { pending } = useLinkStatus();
  return (
    <span className="relative flex items-center justify-center">
      <span className={cx(pending && "opacity-0")}>{children}</span>
      {pending && (
        <span className="absolute">
          <Spinner />
        </span>
      )}
    </span>
  );
}
