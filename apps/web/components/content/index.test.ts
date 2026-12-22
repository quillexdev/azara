// The components themselves only run on the server of the website. So this reads the list as a text.
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("every component that a text may use exists, and no other", () => {
  const listed = [...read("../../content/README.md").matchAll(/^\| `<(\w+)/gm)].map(([, name]) => name);
  const [, list = ""] = /^export const components = \{([^}]*)\}/m.exec(read("./index.ts")) ?? [];
  const names = list.split(",").map((entry) => entry.trim().split(":")[0]).filter((name) => name !== "");
  expect(names.toSorted()).toEqual(listed.toSorted());
  expect(names.length).toBeGreaterThan(20);
});
