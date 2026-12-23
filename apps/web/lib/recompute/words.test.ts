import "@/test/settings.ts";
import { expect, test } from "vitest";
import { missingText, stepsOf, stepText, timeText, titleOf, verifyCommand } from "./words.ts";

const EPOCH = { distributor: `0x${"d1".repeat(20)}`, id: 6 } as const;

test("the steps name the size of the ledger and the number of payouts, once they are known", () => {
  const known = { bytes: 104_200, payouts: 1_260 };
  expect(stepsOf(false).map((step) => stepText(step, false, known))).toEqual([
    "Reading the epoch from the chain", "Downloading the ledger (104 KB)", "Matching its hash", "Computing 1,260 payouts", "Building the tree",
  ]);
  expect(stepsOf(true).map((step) => stepText(step, true, { bytes: null, payouts: null }))).toEqual([
    "Reading the file", "Reading the epoch from the chain", "Matching its hash", "Computing the payouts", "Building the tree",
  ]);
  expect(stepText("compute", false, { bytes: null, payouts: 1 })).toBe("Computing 1 payout");
  expect(stepText("compute", true, known)).toBe("Computing the payouts");
});

test.each([[0, "0.1 seconds"], [149, "0.1 seconds"], [950, "1.0 seconds"], [12_345, "12.3 seconds"]])("%d ms are %s", (milliseconds, text) => {
  expect(timeText(milliseconds)).toBe(text);
});

test("the command can be pasted into a terminal", () => {
  expect(verifyCommand(EPOCH)).toBe(
    `node packages/cli/src/main.ts verify \\\n    --distributor ${EPOCH.distributor} --epoch 6 \\\n    --rpc http://localhost:4010/rpc`,
  );
  expect(verifyCommand(EPOCH, true)).toMatch(/--rpc \S+ --ledger epoch\.ledger$/);
});

test("every result has a title", () => {
  expect(titleOf({ kind: "missing", missing: "no-epoch", epoch: EPOCH }, false)).toBe("Not found");
  expect(titleOf({ kind: "not-a-ledger" }, true)).toBe("This file isn't a ledger.");
  expect(titleOf({ kind: "too-large", bytes: 61_400_000, epoch: EPOCH }, false)).toBe("This ledger is 61 MB. Recompute it on a computer:");
});

test("an epoch without a usable number isn't called epoch 0", () => {
  expect(missingText("no-epoch", EPOCH)).toMatch(/no epoch 6/);
  expect(missingText("no-epoch", { ...EPOCH, id: 0 })).not.toMatch(/0/);
});
