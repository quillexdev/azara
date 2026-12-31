import { expect, test } from "vitest";
import { addressAtEnd, titleStyle } from "./title.ts";

const SIZES = { width: 544, short: 72, medium: 56, long: 46 };

test("gives a longer title a smaller size", () => {
  expect(titleStyle("Rose Garden", SIZES)).toEqual({ fontSize: 72, textWrap: "balance" });
  expect(titleStyle("Epoch 40 of Sage Collective", SIZES)).toEqual({ fontSize: 56, textWrap: "balance" });
  expect(titleStyle("The Fern and Bracken Exchange Fee Return", SIZES)).toEqual({ fontSize: 46, textWrap: "balance" });
});

test("finds the address that stands in for a name", () => {
  expect(addressAtEnd("Distributor 0x52FA\u2026091c")).toBe("0x52FA\u2026091c");
  expect(addressAtEnd("Epoch 7 of 0x52FA\u2026091c")).toBe("0x52FA\u2026091c");
  for (const title of ["Rose Garden", "Revenue payouts anyone can recompute.", "0x52FA\u2026091c fees"]) expect(addressAtEnd(title)).toBeNull();
});

test("counts that capitals are wider", () => {
  expect(titleStyle("Meadow Community Rewards", SIZES).fontSize).toBe(56);
  expect(titleStyle("Meadow community reward", SIZES).fontSize).toBe(72);
  expect(titleStyle("MEADOW COMMUNITY REWARD", SIZES).fontSize).toBe(56);
  expect(titleStyle("THE MEADOW COMMUNITY REWARD FUND", SIZES).fontSize).toBe(46);
});

test("breaks a word only when it fits into no line, and then not without an end", () => {
  expect(titleStyle("Internationalization Gesellschaft gGmbHx", SIZES)).toEqual({ fontSize: 46, textWrap: "balance" });
  for (const name of ["W".repeat(40), "m".repeat(40), `Epoch 7 of ${"INTERNATIONALIZATION".repeat(2)}`]) {
    expect(titleStyle(name, SIZES)).toMatchObject({ wordBreak: "break-word", lineClamp: 3 });
  }
});
