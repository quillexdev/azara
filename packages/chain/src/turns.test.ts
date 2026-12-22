import type { Address } from "@azara/protocol";
import { describe, expect, it } from "vitest";
import { takeTurns } from "./turns.ts";

const token = (i: number): Address => `0x${i.toString(16).padStart(40, "0")}`;
const SAFE = 10_000_000n;

describe("takeTurns", () => {
  it("serves every token that is almost up to date, and two of the others", () => {
    const candidates = [
      { token: token(1), next: null, weight: 5n },
      { token: token(2), next: SAFE - 10n, weight: 0n },
      { token: token(3), next: 4_000_000n, weight: 9n },
      { token: token(4), next: null, weight: 7n },
      { token: token(5), next: SAFE + 1n, weight: 3n },
    ];
    const rounds = [0, 1, 2].map((round) => takeTurns(candidates, SAFE, round));
    expect(rounds).toEqual([
      [2, 5, 3, 4].map(token),
      [2, 5, 3, 1].map(token),
      [2, 5, 3, 4].map(token),
    ]);
  });

  it("serves everything on a young chain", () => {
    const candidates = [1, 2, 3, 4].map((i) => ({ token: token(i), next: null, weight: 0n }));
    expect(takeTurns(candidates, 90_000n, 7)).toEqual([1, 2, 3, 4].map(token));
    expect(takeTurns([], SAFE, 0)).toEqual([]);
  });
});
