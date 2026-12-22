import { describe, expect, it } from "vitest";
import { epochState } from "./epoch-state.ts";

const row = { proposedAt: 1_000n, claimableAt: null, expiresAt: null };
const confirmed = { status: "review" as const, proposedAt: 1_000n, claimableAt: 2_000n, expiresAt: 3_000n };

describe("the state of an epoch", () => {
  it("follows the time at the same second as the contract", () => {
    const proposed = { ...row, status: "proposed" as const };
    expect(epochState(proposed, 120n, 1_120n)).toBe("proposed");
    expect(epochState(proposed, 120n, 1_121n)).toBe("stale");
    expect(epochState(confirmed, 120n, 1_999n)).toBe("review");
    expect(epochState(confirmed, 120n, 2_000n)).toBe("open");
    expect(epochState(confirmed, 120n, 2_999n)).toBe("open");
    expect(epochState(confirmed, 120n, 3_000n)).toBe("ended");
  });

  it("stays what an event has made it", () => {
    expect(epochState({ ...confirmed, status: "cancelled" }, 120n, 2_500n)).toBe("cancelled");
    expect(epochState({ ...confirmed, status: "closed" }, 120n, 2_500n)).toBe("closed");
  });
});
