import { MAX_UINT256 } from "@azara/protocol";
import { describe, expect, test } from "vitest";
import { lineText, readAddresses, readShares } from "./lines.ts";

const [A, B, C] = ["0x1111111111111111111111111111111111111111", "0x2222222222222222222222222222222222222222", "0x3333333333333333333333333333333333333333"];

const linesWith = (text: string) => readShares(text).problems.map(lineText);

describe("a list of shares", () => {
  test.each([
    ["with commas", `${A}, 60\n${B}, 40`],
    ["from a spreadsheet in Windows", `\uFEFFaddress,share\r\n${A},60\r\n${B},40\r\n`],
    ["with quotes and semicolons", `"Address";"Share %"\n"${A}";"60"\n"${B}";"40"`],
    ["with tabs, blank lines and spaces", `\n${A}\t60\n\n   ${B}     40   \n\n`],
    ["with zeros in front and a comma at the end", `${A},060,\n${B},40`],
  ])("%s is read", (_name, text) => {
    expect(readShares(text)).toEqual({ shares: [{ account: A, share: "60" }, { account: B, share: "40" }], problems: [] });
  });

  test("names every line that can't be used, by its number in the text", () => {
    const text = [
      `${A}, 60`, "", "0x12, 5", B, `${C}, 1,000`, `${B}, 33.5`, `${C}, 0`, `${C}, -1`, `${A.toUpperCase().replace("X", "x")}, 7`,
      "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD, 5", `0x${"00".repeat(20)}, 5`,
    ].join("\n");
    expect(linesWith(text)).toEqual([
      "Line 3: an address is 0x and 40 characters, digits or letters from a to f.",
      "Line 4: the share is missing.",
      "Line 5: write one address and one share, without a comma inside the share.",
      "Line 6: this address is already on line 4.",
      "Line 7: this address is already on line 5.",
      "Line 8: this address is already on line 5.",
      "Line 9: this address is already on line 1.",
      "Line 10: this address has a typo. Copy it again.",
      "Line 11: this is the zero address. Nobody can use what is sent there.",
    ]);
  });

  test.each(["33.5", "0", "-1", "60%", "1e3", "ten"])("refuses a share of %s", (share) => {
    expect(linesWith(`${A}, ${share}`)).toEqual(["Line 1: the share must be a whole number above zero."]);
  });

  test("takes the largest share that a contract can count, and no larger one", () => {
    expect(readShares(`${A}, ${MAX_UINT256}`).problems).toEqual([]);
    expect(linesWith(`${A}, ${MAX_UINT256 + 1n}`)).toEqual(["Line 1: the share is too large."]);
  });

  test("a first line with an address in it is never taken for a title", () => {
    expect(readShares(A).problems).toHaveLength(1);
    expect(linesWith("azara.eth, 5")).toHaveLength(1);
  });

  test("nothing is an empty list, not an error", () => {
    expect(readShares(" \n\r\n ")).toEqual({ shares: [], problems: [] });
  });
});

describe("a list of addresses", () => {
  test("counts each address once, whatever stands between them", () => {
    expect(readAddresses(`${B}\n${A}, ${B}\r\n\n${C};`)).toEqual({ addresses: [B, A, C], problems: [] });
  });

  test("names what isn't an address", () => {
    const { addresses, problems } = readAddresses(`${A}\npool\n${B}`);
    expect(addresses).toEqual([A, B]);
    expect(problems.map(({ line }) => line)).toEqual([2]);
  });

  test("names a line once, however many of its words are wrong", () => {
    const { addresses, problems } = readAddresses(`${A} pool ${B} 0x12\nburn`);
    expect(addresses).toEqual([A, B]);
    expect(problems.map(lineText)).toEqual([1, 2].map((line) => `Line ${line}: an address is 0x and 40 characters, digits or letters from a to f.`));
  });
});
