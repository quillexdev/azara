"use client";

import NextLink, { useLinkStatus } from "next/link";
import type { LinkProps } from "next/link";
import { createPortal } from "react-dom";

/**
 * A link to another page of this site. The old page stays until the new one is there, so a line at the
 * upper edge of the window says that the click has worked.
 */
export function Link<T extends string>({ children, ...rest }: LinkProps<T>) {
  return (
    <NextLink<T> {...rest}>
      {children}
      <Status />
    </NextLink>
  );
}

function Status() {
  return useLinkStatus().pending && <PageOnItsWay />;
}

/** Stands at the end of the document, where it moves nothing. Screen readers hear about the new page from Next. */
export function PageOnItsWay() {
  return createPortal(<div aria-hidden="true" className="on-its-way" />, document.body);
}
