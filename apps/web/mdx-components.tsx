import type { MDXComponents } from "mdx/types";
import { components } from "@/components/content/index.ts";
import { elements } from "@/components/mdx/elements.tsx";

/** What the texts of content/ may use. Next asks for it under this name, and it is no hook. */
export function useMDXComponents(): MDXComponents {
  return { ...elements, ...components };
}
