import { expect, test } from "vitest";
import { DOC_PAGES } from "@/content/docs/index.ts";
import { findGuide, guidePage } from "./guides.ts";

test("the first guide is at /docs, and every other one below it", () => {
  expect(DOC_PAGES.map(guidePage).slice(0, 2)).toEqual(["/docs", "/docs/how-shares-are-calculated"]);
  expect(new Set(DOC_PAGES.map(guidePage)).size).toBe(DOC_PAGES.length);
});

test("finds the guide of an address, and nothing for any other", () => {
  expect(findGuide([])?.slug).toBe("overview");
  expect(findGuide(["overview"])?.slug).toBe("overview");
  expect(findGuide(["faq"])?.title).toBe("FAQ");
  for (const path of [["prices"], ["faq", "dust"], ["FAQ"], [""], ["../security"]]) expect(findGuide(path)).toBeUndefined();
});
