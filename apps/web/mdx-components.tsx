import type { MDXComponents } from "mdx/types";
import { elements } from "@/components/mdx/elements.tsx";

/** What the texts of content/ may use. The components for them are listed in content/README.md. */
export function useMDXComponents(): MDXComponents {
  return elements;
}
