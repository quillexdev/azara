import { expect, test } from "vitest";
import { directoryPage, readDirectoryQuery } from "./directory-query.ts";

const ASSET = `0x${"5f".repeat(20)}` as const;

test("a link without anything asks for the newest", () => {
  expect(readDirectoryQuery({})).toEqual({ q: "", asset: undefined, sort: "recent", cursor: undefined });
});

test("reads what a link says", () => {
  expect(readDirectoryQuery({ q: " rose ", asset: ASSET.toUpperCase().replace("X", "x"), sort: "claimed", cursor: "abc" })).toEqual({
    q: "rose", asset: ASSET, sort: "claimed", cursor: "abc",
  });
});

test.each([
  ["an address that is none", { asset: "0x5f" }],
  ["an order that doesn't exist", { sort: "yield" }],
  ["nothing but spaces", { q: "   " }],
  ["empty fields, as a form without JavaScript sends them", { q: "", asset: "", sort: "" }],
])("ignores %s", (_, params) => {
  expect(readDirectoryQuery(params)).toEqual({ q: "", asset: undefined, sort: "recent", cursor: undefined });
});

test("the first value counts, and no more letters than the API takes", () => {
  expect(readDirectoryQuery({ q: ["a".repeat(300), "b"], sort: ["claimed", "recent"] })).toMatchObject({ q: "a".repeat(100), sort: "claimed" });
});

test("links name only what is out of the ordinary", () => {
  expect(directoryPage(readDirectoryQuery({}))).toBe("/explore");
  expect(directoryPage(readDirectoryQuery({ q: "a&b=c #1", asset: ASSET, sort: "claimed", cursor: "old" }), "new")).toBe(
    `/explore?q=a%26b%3Dc+%231&asset=${ASSET}&sort=claimed&cursor=new`,
  );
});
