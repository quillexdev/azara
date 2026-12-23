"use client";

import { useLayoutEffect, useRef } from "react";
import type { FocusEvent } from "react";

/**
 * For a part of a page with buttons that go away once they have done their work. They would take the
 * focus along, and whoever uses a screen reader would start again at the top. The heading gets it
 * instead. Needs `ref={heading} tabIndex={-1}` there, and `onFocus` on an element around the buttons.
 */
export function useKeptFocus() {
  const heading = useRef<HTMLHeadingElement>(null);
  const last = useRef<Element | null>(null);
  // Whatever goes away does so with a render, so this looks after each of them.
  useLayoutEffect(() => {
    if (last.current === null || last.current.isConnected || document.activeElement !== document.body) return;
    last.current = null;
    heading.current?.focus({ preventScroll: true });
  });
  const onFocus = ({ target }: FocusEvent) => { last.current = target; };
  return { heading, onFocus };
}
