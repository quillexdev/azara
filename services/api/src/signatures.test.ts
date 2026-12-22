import { describe, expect, it } from "vitest";
import { checkDeadline } from "./signatures.ts";

describe("the deadline of a signature", () => {
  const now = 1_800_000_000.5;

  it("may be up to ten minutes ahead, by a clock that is up to a minute wrong", () => {
    for (const ahead of [1, 600, 660]) expect(() => { checkDeadline(1_800_000_000 + ahead, now); }).not.toThrow();
    expect(() => { checkDeadline(1_800_000_661, now); }).toThrow(expect.objectContaining({ code: "BAD_REQUEST" }));
  });

  it("must not have passed", () => {
    expect(() => { checkDeadline(1_800_000_000, now); }).toThrow(expect.objectContaining({ code: "SIGNATURE_EXPIRED" }));
  });
});
