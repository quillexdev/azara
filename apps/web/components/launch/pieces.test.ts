import { expect, test } from "vitest";
import { piecesOf } from "./pieces.ts";

const REPO = "https://github.com/quillexdev/azara";
const REPORT = `${REPO}/blob/main/reports/run-1/rehearsal-3.md`;

test("leaves a text without addresses alone", () => {
  expect(piecesOf("Every test passed.", REPO)).toEqual([{ text: "Every test passed.", href: null }]);
  expect(piecesOf("", REPO)).toEqual([]);
});

test("names a link after its file", () => {
  expect(piecesOf(`v1.0.0 passed the last three of 5 runs. ${REPORT}`, REPO)).toEqual([
    { text: "v1.0.0 passed the last three of 5 runs. ", href: null },
    { text: "rehearsal-3.md", href: REPORT },
  ]);
});

test("leaves the punctuation of the sentence outside", () => {
  expect(piecesOf(`See ${REPORT}, and ${REPO}/tree/main/reports.`, REPO)).toEqual([
    { text: "See ", href: null },
    { text: "rehearsal-3.md", href: REPORT },
    { text: ", and ", href: null },
    { text: "reports", href: `${REPO}/tree/main/reports` },
    { text: ".", href: null },
  ]);
});

test("links to nothing but the repository", () => {
  for (const text of [
    "Trying again after a problem: https://rpc.example/\u2026 took too long.",
    "The explorer said: see https://github.com/quillexdev/azara-verified/claim.",
    `${REPO}.example/claim`,
    "https://",
    "javascript:alert(1) http://example.com",
  ]) {
    const pieces = piecesOf(text, REPO);
    expect(pieces.filter(({ href }) => href !== null)).toEqual([]);
    expect(pieces.map((piece) => piece.text).join("")).toBe(text);
  }
});
