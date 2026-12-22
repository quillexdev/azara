import { createElement, Fragment } from "react";
import { expect, test } from "vitest";
import { headingsOf, partsOf, treeOf, uses } from "./outline.ts";

function Title() {
  return null;
}
function Value() {
  return null;
}
function Other() {
  return null;
}

// In the shape that MDX gives a text: a fragment with line breaks between its parts.
const text = createElement(Fragment, null, [
  createElement("p", { key: 1 }, "It waits ", createElement(Value), " before it counts."),
  "\n",
  createElement(Title, { key: 2, id: "first", children: "First" }),
  createElement("ul", { key: 3 }, createElement("li", null, createElement(Other))),
  createElement(Title, { key: 4, id: "second-one", children: "Second one" }),
]);

test("reads what a text renders, and nothing when that isn't an element", () => {
  expect(treeOf(() => text)).toBe(text);
  expect(treeOf(() => null)).toBeNull();
});

test("finds every part in the order of the page", () => {
  expect(partsOf(text).map(({ type }) => type)).toEqual([Fragment, "p", Value, Title, "ul", "li", Other, Title]);
});

test("lists the headings with their addresses", () => {
  expect(headingsOf(text, Title)).toEqual([{ id: "first", text: "First" }, { id: "second-one", text: "Second one" }]);
  expect(headingsOf(text, "h2")).toEqual([]);
});

test("leaves out a heading that nobody can link to", () => {
  expect(headingsOf(createElement(Title, { children: "No address" }), Title)).toEqual([]);
});

test("knows which components a text uses, however deep they are", () => {
  expect(uses(text, [Value])).toBe(true);
  expect(uses(text, [Other, "table"])).toBe(true);
  expect(uses(text, ["table"])).toBe(false);
  expect(uses(null, [Value])).toBe(false);
});
