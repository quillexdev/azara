import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { TextWithAddresses, TitleAddress } from "./addresses.tsx";

const ADDRESS = "0x52fa00000000000000000000000000000000091c";
const WITH_CHECKSUM = "0x52FA00000000000000000000000000000000091c";
const HASH = `0x${"ab12".repeat(16)}`;

const read = (text: string) => renderToStaticMarkup(createElement(TextWithAddresses, { text }));
/** What stands in the typeface for addresses, and the text without any tags. */
const mono = (html: string) => [...html.matchAll(/<span class="[^"]*\bfont-mono\b[^"]*">([^<]*)<\/span>/g)].map(([, text]) => text);
const plain = (html: string) => html.replaceAll(/<[^>]*>/g, "");

test("sets the addresses in a sentence of a service in their own typeface, with their checksum", () => {
  const html = read(`Three payouts of ${ADDRESS} were claimed, and WETH is ${ADDRESS}.`);
  expect(mono(html)).toEqual([WITH_CHECKSUM, WITH_CHECKSUM]);
  expect(plain(html)).toBe(`Three payouts of ${WITH_CHECKSUM} were claimed, and WETH is ${WITH_CHECKSUM}.`);
});

test("knows whole hashes, short addresses and the numbers of blocks", () => {
  expect(mono(read(`The root is ${HASH}.`))).toEqual([HASH]);
  expect(mono(read("Now 0x52FA\u2026091c"))).toEqual(["0x52FA\u2026091c"]);
  expect(mono(read("Both agree on block 9114021 and on 1204 WETH events up to it."))).toEqual(["9114021"]);
});

test("leaves everything else as it is", () => {
  for (const text of ["The pool pays out what was there.", "All 9 checks passed.", "Line 3 is 0x12, and should be 0x34.", ""]) expect(read(text)).toBe(text);
});

test("writes the address of a title in a weight that this typeface has", () => {
  const html = renderToStaticMarkup(createElement(TitleAddress, { address: ADDRESS }));
  expect(mono(html)).toEqual(["0x52FA\u2026091c"]);
  expect(html).toContain("font-medium");
});
