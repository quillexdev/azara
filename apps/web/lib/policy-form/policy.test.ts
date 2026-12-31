import { BURN, ETH, POOL, PRODUCTION, ROSE, ROSE_CHECK, USDG } from "@/test/samples.ts";
import { canonicalizePolicy } from "@azara/protocol";
import { describe, expect, test } from "vitest";
import { withChecksum } from "@/lib/address.ts";
import { PREFLIGHT_TEXT } from "@/lib/errors.ts";
import { entriesOf, NO_POLICY, readPolicy, readRecipients, recipientsOf, suggestPolicy } from "./policy.ts";
import type { PolicyContext, PolicyEntries } from "./policy.ts";

const [A, B] = ["0x1111111111111111111111111111111111111111", "0x2222222222222222222222222222222222222222"];
const context: PolicyContext = { config: PRODUCTION, asset: ETH, check: ROSE_CHECK };
const holders: PolicyEntries = { ...NO_POLICY, mode: "holders-twab", token: ROSE };
const list: PolicyEntries = { ...NO_POLICY, mode: "fixed-split", shares: `${B}, 40\n${A}, 60` };

const problemsOf = (entries: PolicyEntries, changes: Partial<PolicyContext> = {}) => readPolicy(entries, { ...context, ...changes }).problems;

describe("without touching a field", () => {
  test("holders get paid every week, above the smallest pool and payout that are suggested", () => {
    expect(readPolicy(holders, context)).toEqual({
      problems: {},
      value: {
        version: "azara-policy-1", chainId: "4663", asset: ETH.address, mode: "holders-twab", token: ROSE, exclude: [BURN],
        periodSeconds: "604800", minPool: "10000000000000000", minAmount: "1000000000000",
      },
    });
  });

  test("a fixed list has no smallest payout, and is sorted", () => {
    expect(readPolicy(list, { ...context, asset: USDG, check: null }).value).toEqual({
      version: "azara-policy-1", chainId: "4663", asset: USDG.address, mode: "fixed-split",
      shares: [{ account: A, share: "60" }, { account: B, share: "40" }], periodSeconds: "604800", minPool: "25000000", minAmount: "0",
    });
  });

  test("the longest period that this token fits into is suggested", () => {
    const busy = { ...ROSE_CHECK, projections: ROSE_CHECK.projections.map((item, index) => ({ ...item, fits: index === 0 })) };
    expect(suggestPolicy(holders, { ...context, check: busy }).periodSeconds).toBe(86_400);
    // A list has no transfers, whatever token was typed before.
    expect(suggestPolicy(list, { ...context, check: busy }).periodSeconds).toBe(604_800);
  });

  test("a network without weeks gets its longest period", () => {
    expect(suggestPolicy(list, { ...context, config: { ...PRODUCTION, periods: [60, 600] } }).periodSeconds).toBe(600);
  });
});

test("the same rules have the same canonical form, however they were typed", () => {
  const typed = { ...holders, picked: [], excluded: `${BURN}\n${POOL}`, minPool: "0.010", periodSeconds: 604_800 };
  const picked = { ...holders, picked: [BURN, POOL, BURN] };
  const forms = [typed, picked].map((entries) => readPolicy(entries, context).value).map((policy) => policy && canonicalizePolicy(policy));
  expect(forms[0]).toBeTypeOf("string");
  expect(forms[0]).toBe(forms[1]);
});

describe("rules that exist", () => {
  const stranger = "0x3333333333333333333333333333333333333333";

  test.each([
    ["of token holders", { ...holders, picked: [POOL], excluded: stranger, minPool: "0.25" }], ["of a list", { ...list, periodSeconds: 86_400 }],
  ])("%s survive the way into the form and back", (_name, entries) => {
    const { value } = readPolicy(entries, context);
    if (value === null) throw new Error("these rules are valid");
    expect(readPolicy(entriesOf(value, ETH, ROSE_CHECK), context)).toEqual({ value, problems: {} });
  });

  test("show an excluded address where the form has a place for it", () => {
    const { value } = readPolicy({ ...holders, picked: [POOL], excluded: stranger }, context);
    if (value === null) throw new Error("these rules are valid");
    expect(entriesOf(value, ETH, ROSE_CHECK)).toMatchObject({ picked: [POOL], excluded: stranger });
    // Without the list of contracts, everything goes to the field that anybody can fill in.
    expect(entriesOf(value, ETH, null)).toMatchObject({ picked: [], excluded: `${stranger}\n${withChecksum(POOL)}` });
  });

  test("name the token of the holders once it has been checked", () => {
    const [rules, shares] = [holders, list].map((entries) => readPolicy(entries, context).value);
    if (!rules || !shares) throw new Error("these rules are valid");
    expect(recipientsOf(rules, ROSE_CHECK)).toEqual({ kind: "holders", token: ROSE_CHECK.token });
    expect(recipientsOf(rules, null)).toEqual({ kind: "unknown" });
    expect(recipientsOf(shares, null)).toEqual({ kind: "fixed", count: 2 });
  });
});

describe("problems", () => {
  test("start with the first question", () => {
    expect(readPolicy(NO_POLICY, { ...context, check: null })).toEqual({ value: null, problems: { mode: "Choose who gets paid." } });
    expect(problemsOf({ ...NO_POLICY, mode: "holders-twab" }, { check: null })).toEqual({ token: "Enter the address of the token." });
  });

  test("a token has to be checked, and to pass", () => {
    expect(problemsOf(holders, { check: null }).token).toBe("This token has to be checked before you can go on.");
    for (const reason of ["NOT_ERC20", "BALANCES_DONT_RECONCILE"] as const) {
      expect(problemsOf(holders, { check: { ...ROSE_CHECK, eligible: false, reasons: [reason] } }).token).toBe(PREFLIGHT_TEXT[reason]);
    }
    expect(problemsOf({ ...holders, token: "0x12" }).token).toMatch(/40 characters/);
    expect(problemsOf({ ...holders, token: ETH.address }).token).toBe(PREFLIGHT_TEXT.NOT_ERC20);
  });

  test("a period with too many transfers is refused with their number", () => {
    expect(problemsOf({ ...holders, periodSeconds: 2_592_000 })).toEqual({
      periodSeconds: "ROSE has about 150,000 transfers in 30 days, more than one epoch can hold. Choose a shorter period.",
    });
    expect(problemsOf({ ...list, periodSeconds: 2_592_000 })).toEqual({});
  });

  test("a period from another network is refused", () => {
    expect(problemsOf({ ...list, periodSeconds: 600 }).periodSeconds).toBe("Choose a period from the list.");
  });

  test.each([
    ["", "Enter an amount."], ["1,5", "Enter a number such as 1.5."], ["-1", "Enter a number such as 1.5."],
    ["0.0000000000000000001", "Use at most 18 decimal places."],
    ["2.000000000000000001", "One epoch pays out at most 2 ETH, so a larger minimum would never be reached."],
  ])("a minimum pool of %j", (minPool, problem) => {
    expect(problemsOf({ ...list, minPool })).toEqual({ minPool: problem });
  });

  test("the largest pool is allowed as the smallest one, and so is none", () => {
    for (const minPool of ["2", "0", " 1.5 "]) expect(problemsOf({ ...list, minPool })).toEqual({});
  });

  test("holders need a smallest payout, exactly the one that the API asks for", () => {
    const problem = "Token holders need a minimum payout of at least 0.000001 ETH.";
    expect(problemsOf({ ...holders, minAmount: "0.000000999999999999" })).toEqual({ minAmount: problem });
    expect(problemsOf({ ...holders, minAmount: "0.000001" })).toEqual({});
    expect(problemsOf({ ...holders, minAmount: "0.002499" }, { asset: USDG }).minAmount).toBe("Token holders need a minimum payout of at least 0.0025 USDG.");
    expect(problemsOf({ ...list, minAmount: "0" })).toEqual({});
  });

  test("a smallest payout that nobody could reach is refused", () => {
    const problem = (most: string) => `Nobody can get more than ${most} from one epoch, so nobody would ever be paid.`;
    // The largest share of the list is 60%, and one epoch pays out at most 2 ETH.
    expect(problemsOf({ ...list, minAmount: "1.2" })).toEqual({});
    expect(problemsOf({ ...list, minAmount: "1.200000000000000001" })).toEqual({ minAmount: problem("1.2 ETH") });
    expect(problemsOf({ ...holders, minAmount: "2" })).toEqual({});
    expect(problemsOf({ ...holders, minAmount: "2.1" })).toEqual({ minAmount: problem("2 ETH") });
    // As long as the list itself is wrong, there is nothing to compare with.
    expect(problemsOf({ ...list, shares: "", minAmount: "5" })).toEqual({ shares: "Enter at least one recipient." });
  });

  test("lists name one wrong line, or how many there are", () => {
    expect(problemsOf({ ...list, shares: `${A}, 1\n${B}` }).shares).toBe("Line 2: the share is missing.");
    expect(problemsOf({ ...list, shares: `${A}\n${B}` }).shares).toBe("2 lines need attention.");
    expect(problemsOf({ ...list, shares: "" }).shares).toBe("Enter at least one recipient.");
    expect(problemsOf({ ...holders, excluded: "pool" }).excluded).toMatch(/^Line 1: /);
  });

  test("lists have their largest size", () => {
    const addresses = Array.from({ length: 501 }, (_, index) => `0x${(index + 1).toString(16).padStart(40, "0")}`);
    const shares = (count: number) => addresses.slice(0, count).map((address) => `${address}, 1`).join("\n");
    expect(problemsOf({ ...list, shares: shares(500) })).toEqual({});
    expect(problemsOf({ ...list, shares: shares(501) }).shares).toBe("The list has 501 recipients. It can have at most 500.");
    expect(problemsOf({ ...holders, excluded: addresses.slice(0, 199).join("\n") })).toEqual({});
    expect(problemsOf({ ...holders, excluded: addresses.slice(0, 200).join("\n") }).excluded).toBe("201 addresses are excluded. At most 200 can be.");
  });

  test("shares that add up to more than a contract can count are refused", () => {
    const half = 1n << 255n;
    expect(readRecipients(`${A}, ${half}\n${B}, ${half}`).problem).toBe("The shares add up to too much. Use smaller numbers.");
    expect(readRecipients(`${A}, ${half}\n${B}, ${half - 1n}`).problem).toBeNull();
  });
});
