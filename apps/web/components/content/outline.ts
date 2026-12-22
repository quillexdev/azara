// MDX turns a text into one tree of elements. Reading that tree tells which headings a text has and
// which components it uses, before anything of it is shown.
import type { MDXContent } from "mdx/types";
import { Children, isValidElement } from "react";
import type { ReactElement, ReactNode } from "react";

type Part = ReactElement<{ id?: string; children?: ReactNode }>;

export type Heading = { id: string; text: string };

/** A text is a function. Its type still names what it returns as React did before version 19, so this looks. */
export function treeOf(render: MDXContent): ReactNode {
  const tree: unknown = render({});
  return isValidElement(tree) ? tree : null;
}

/** In the order of the page. */
export function partsOf(text: ReactNode): Part[] {
  return Children.toArray(text)
    .filter((node) => isValidElement<Part["props"]>(node))
    .flatMap((part) => [part, ...partsOf(part.props.children)]);
}

/** Every element of this type that has an address. The headings of the texts are plain words. */
export function headingsOf(text: ReactNode, type: unknown): Heading[] {
  return partsOf(text).flatMap(({ type: own, props: { id, children } }) =>
    own === type && id !== undefined && typeof children === "string" ? [{ id, text: children }] : [],
  );
}

export function uses(text: ReactNode, types: readonly unknown[]): boolean {
  return partsOf(text).some(({ type }) => types.includes(type));
}
