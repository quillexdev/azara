import { distributorAbi, factoryAbi, splitterAbi } from "@azara/protocol/abi";
import { preflightReasonSchema } from "@azara/protocol/api";
import { API_CODES, HOLD_CODES } from "@azara/protocol/errors";
import { describe, expect, test } from "vitest";
import {
  ApiError, CANNOT_LOAD, explainError, explainRevert, gasText, HOLD_TEXT, PREFLIGHT_TEXT, REVERT_TEXT, WALLET_TEXT,
} from "./errors.ts";

const FORBIDDEN = /audit|guarantee|trustless|risk-free|100%|\bbeta\b|dividend|yield|\bapy\b|investment|profit share/i;

const fail = (code: ApiError["code"], details?: ApiError["details"]) => explainError(new ApiError(code, "x", details));

describe("answers of the API", () => {
  test.each([...API_CODES, "UNREACHABLE", "BAD_ANSWER"] as const)("%s has a sentence", (code) => {
    expect(fail(code).text).toMatch(/^[A-Z].+\.$/);
  });

  test("an API that is down never makes anybody fear for their funds", () => {
    expect(fail("UNREACHABLE")).toEqual({ text: CANNOT_LOAD, action: "retry" });
    expect(fail("UPSTREAM_UNAVAILABLE")).toEqual({ text: CANNOT_LOAD, action: "retry" });
  });

  test("a token that can't be used names the rule it breaks", () => {
    for (const reason of preflightReasonSchema.options) {
      expect(fail("TOKEN_NOT_ELIGIBLE", { reason }).text).toBe(PREFLIGHT_TEXT[reason]);
    }
    expect(fail("TOKEN_NOT_ELIGIBLE", { reason: "toString" }).text).toBe("This token can't be used to compute shares.");
  });

  test("an unknown error carries the reference that support needs", () => {
    expect(fail("INTERNAL", { requestId: "req_1" }).text).toBe("Something went wrong. Reference: req_1");
    expect(explainError(new TypeError("boom")).text).toBe("Something went wrong.");
    expect(explainError(null).text).toBe("Something went wrong.");
  });

  test("a rate limit says how long to wait", () => {
    expect(fail("RATE_LIMITED", { retryAfter: 1 }).text).toBe("Too many requests. Try again in 1 second.");
    expect(fail("RATE_LIMITED").text).toBe("Too many requests. Try again in a minute.");
  });
});

test("every reason to hold an epoch has a text", () => {
  for (const code of HOLD_CODES) expect(HOLD_TEXT[code]).toMatch(/^[A-Z].+\.$/);
});

describe("contract errors", () => {
  const names = [...distributorAbi, ...factoryAbi, ...splitterAbi].flatMap((item) =>
    item.type === "error" ? [item.name] : [],
  );

  test("every error in the ABIs has a text", () => {
    expect(Object.keys(REVERT_TEXT).sort()).toEqual([...new Set(names)].sort());
  });

  test("the text of docs/08 is used unless the call brings a better one", () => {
    expect(explainRevert("AlreadyClaimed")).toEqual({ text: "This payout was already claimed." });
    expect(explainRevert("WrongStatus", { WrongStatus: "Claims are open, so this epoch can't be stopped." })).toEqual({
      text: "Claims are open, so this epoch can't be stopped.",
    });
  });

  test("a rejected transfer offers another address", () => {
    expect(explainRevert("TransferFailed").action).toBe("claim-to");
  });

  test("an unknown error never shows raw data", () => {
    for (const name of [null, "0xdeadbeef", "toString"]) {
      expect(explainRevert(name)).toEqual({ text: WALLET_TEXT.refused });
    }
  });
});

test("no text promises too much", () => {
  const texts = [
    ...Object.values(HOLD_TEXT), ...Object.values(PREFLIGHT_TEXT), ...Object.values(REVERT_TEXT),
    ...Object.values(WALLET_TEXT), gasText("0.01"), CANNOT_LOAD,
  ];
  for (const text of texts) expect(text).not.toMatch(FORBIDDEN);
});
