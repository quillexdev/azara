import { describe, expect, it } from "vitest";
import { checkDeadline } from "./signatures.ts";

describe("the deadline of a signature", () => {
  const now = 1_800_000_000.5;

  it("may be up to ten minutes ahead, by a clock that is up to a minute wrong", () => {
    for (const ahead of [1, 600, 660]) expect(() => { checkDeadline(1_800_000_000 + ahead, now); }).not.toThrow();
  });

  it.each([["passed", 1_800_000_000], ["too far ahead", 1_800_000_661]])("is refused with the same code when it is %s", (_, deadline) => {
    expect(() => { checkDeadline(deadline, now); }).toThrow(expect.objectContaining({ code: "SIGNATURE_EXPIRED" }));
  });
});
