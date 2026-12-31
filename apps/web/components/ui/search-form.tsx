"use client";

import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import type { ReactNode, SyntheticEvent } from "react";
import { cx } from "@/lib/classes.ts";
import { to } from "@/lib/pages.ts";
import { Button } from "./button.tsx";

type Props = {
  /** The page that shows the result. Without JavaScript the browser goes to its anchor, if it has one. */
  action: Route;
  /** Names the form for assistive technology. */
  label: string;
  /** What the page shows now, as it stands in the link: `q=rose&sort=claimed`. */
  shown: string;
  /** What it has found, for those who can't see it: `3 distributors match “rose”.` Null when something else on the page reads it out. */
  answer: string | null;
  submit: string;
  className?: string;
  /** Fields with a name and a `defaultValue`. What stays empty is left out of the link. */
  children: ReactNode;
};

/** A search whose result has a link of its own. It works without JavaScript, and with it the page stays as it is. */
export function SearchForm({ action, label, shown, answer, submit, className, children }: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const form = useRef<HTMLFormElement>(null);
  const last = useRef(shown);
  // Only a search that has just ended is news. A page that opens, or comes back, isn't read out.
  const [state, setState] = useState({ isPending, answer, isNews: false });
  if (state.isPending !== isPending || state.answer !== answer) {
    setState({ isPending, answer, isNews: state.isPending && !isPending });
  }

  useEffect(() => {
    if (last.current === shown) return;
    last.current = shown;
    // Somebody went back or followed a link, so the fields have to say what the page shows.
    const values = new URLSearchParams(shown);
    for (const field of form.current?.elements ?? []) {
      if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement) field.value = values.get(field.name) ?? "";
    }
  }, [shown]);

  useEffect(() => {
    // The same as `focusFirstError`, which would bring every kind of field into the browser.
    const invalid = form.current?.querySelector<HTMLElement>("[aria-invalid]");
    if (!state.isNews || !invalid) return;
    invalid.focus();
    // What is wrong stands below the field, and that can be beyond the edge of the window.
    form.current?.scrollIntoView({ block: "nearest" });
  }, [state]);

  const search = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const query = new URLSearchParams();
    for (const [name, value] of new FormData(event.currentTarget)) {
      if (typeof value === "string" && value.trim() !== "") query.set(name, value.trim());
    }
    const [path = "", text] = [action.split("#")[0], query.toString()];
    // Its result has nothing new for the fields, and by then somebody may have typed the next one.
    last.current = text;
    startTransition(() => {
      router.push(to(text === "" ? path : `${path}?${text}`), { scroll: false });
    });
  };

  return (
    <form action={action} aria-label={label} className={cx("scroll-my-4", className)} method="get" onSubmit={search} ref={form} role="search">
      {children}
      <Button isLoading={isPending} type="submit" variant="secondary">
        {submit}
      </Button>
      <p aria-live="polite" className="sr-only">
        {state.isNews && answer}
      </p>
    </form>
  );
}
