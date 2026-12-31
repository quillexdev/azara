import { distributorAbi, factoryAbi, splitterAbi } from "@azara/protocol/abi";
import { preflightReasonSchema } from "@azara/protocol/api";
import { API_CODES, HOLD_CODES } from "@azara/protocol/errors";
import { describe, expect, test } from "vitest";
import {
  ApiError, CANNOT_LOAD, CONTRACTS_NOT_LIVE, COPY_REFUSED, explainError, explainWallet, gasText, notEnoughText, PREFLIGHT_TEXT,
  SETTINGS_MISMATCH, WALLET_TEXT, WalletError, whyNothingIsSent,
} from "./errors.ts";
import { amountText } from "./format.ts";
import { HOLD_TEXT } from "./hold-text.ts";
import { ASSET_REFUSES, explainRevert, REVERT_TEXT } from "./revert-text.ts";

const FORBIDDEN = /audit|guarantee|trustless|risk-free|100%|\bbeta\b|dividend|yield|\bapy\b|investment|profit share/i;

const fail = (code: ApiError["code"], details?: ApiError["details"]) => explainError(new ApiError(code, "x", details));

describe("sending is off", () => {
  const [factory, older] = [`0x${"fa".repeat(20)}`, `0x${"fb".repeat(20)}`] as const;
  const build = { factory, chainId: 4_663, olderFactories: [] };
  const server = { factory, chainId: 4_663, contractsReady: true };

  test("while the site and its server name different contracts, whatever else is true", () => {
    expect(whyNothingIsSent(server, build)).toBeNull();
    expect(whyNothingIsSent({ ...server, factory: older }, { ...build, olderFactories: [older] })).toBe(SETTINGS_MISMATCH);
    expect(whyNothingIsSent({ ...server, chainId: 46_630, contractsReady: false }, build)).toBe(SETTINGS_MISMATCH);
  });

  test("while there are no contracts at all, but not for those of an older factory", () => {
    const missing = { ...server, contractsReady: false };
    expect(whyNothingIsSent(missing, build)).toBe(CONTRACTS_NOT_LIVE);
    expect(whyNothingIsSent(missing, { ...build, olderFactories: [older] })).toBeNull();
  });
});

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

  test("a signature that has expired or was used already can be given again, and the clock may be the reason", () => {
    expect(fail("SIGNATURE_EXPIRED").text).toBe("The signature has expired. Sign again. If that doesn't help, check the clock of this device.");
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

describe("wallet errors", () => {
  const named = (name: string) => Object.assign(new Error("x"), { name });

  test.each([
    ["the code of EIP-1193", { code: 4001, message: "denied" }, WALLET_TEXT.declined],
    ["the name viem gives it", named("UserRejectedRequestError"), WALLET_TEXT.declined],
    ["another network", named("ChainMismatchError"), WALLET_TEXT.wrongNetwork],
    ["no connection", named("ConnectorNotConnectedError"), WALLET_TEXT.noWallet],
    ["anything else", new Error("nonce too low"), WALLET_TEXT.walletFailed],
    ["nothing at all", undefined, WALLET_TEXT.walletFailed],
  ])("%s is recognised, also deep inside other errors", (_name, error, text) => {
    expect(explainWallet(error).text).toBe(text);
    expect(explainWallet(new Error("outer", { cause: new Error("inner", { cause: error }) })).text).toBe(text);
  });

  test("a wrong network can be switched", () => {
    expect(explainWallet(named("ConnectorChainMismatchError")).action).toBe("switch-network");
  });

  test("words that were already found are kept", () => {
    const error = new WalletError({ text: "This payout was already claimed." });
    expect(explainWallet(error)).toBe(error.explanation);
    expect(explainError(error)).toBe(error.explanation);
  });
});

test("gas that costs next to nothing has a limit, and no number", () => {
  expect(gasText("0.000156")).toBe("You need about 0.000156 ETH for gas.");
  expect(gasText(amountText(1n, 18).short)).toBe("You need less than 0.000001 ETH for gas.");
});

test("no text promises too much", () => {
  const texts = [
    ...Object.values(HOLD_TEXT), ...Object.values(PREFLIGHT_TEXT), ...Object.values(REVERT_TEXT),
    ...Object.values(WALLET_TEXT), ASSET_REFUSES, gasText("0.01"), notEnoughText("1"), CANNOT_LOAD, COPY_REFUSED,
  ];
  for (const text of texts) expect(text).not.toMatch(FORBIDDEN);
});
