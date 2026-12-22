import { expect, test } from "vitest";
import { piecesOf } from "./pieces.ts";

const REPORT = "https://github.com/quillexdev/azara/blob/main/reports/run-1/rehearsal-3.md";

test("leaves a text without addresses alone", () => {
  expect(piecesOf("Every test passed.")).toEqual([{ text: "Every test passed.", href: null }]);
  expect(piecesOf("")).toEqual([]);
});

test("names a link after its file", () => {
  expect(piecesOf(`v1.0.0 passed the last three of 5 runs. ${REPORT}`)).toEqual([
    { text: "v1.0.0 passed the last three of 5 runs. ", href: null },
    { text: "rehearsal-3.md", href: REPORT },
  ]);
});

test("leaves the punctuation of the sentence outside", () => {
  expect(piecesOf(`See ${REPORT}, and https://rpc.mainnet.chain.robinhood.com.`)).toEqual([
    { text: "See ", href: null },
    { text: "rehearsal-3.md", href: REPORT },
    { text: ", and ", href: null },
    { text: "rpc.mainnet.chain.robinhood.com", href: "https://rpc.mainnet.chain.robinhood.com" },
    { text: ".", href: null },
  ]);
});

test("doesn't link to anything but https", () => {
  expect(piecesOf("javascript:alert(1) http://example.com")).toEqual([{ text: "javascript:alert(1) http://example.com", href: null }]);
});
