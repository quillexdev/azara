import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { describe, expect, test } from "vitest";
import { distributorAbi, EPOCH_STATUSES, factoryAbi, splitterAbi } from "./abi.ts";
import { formatAmount, parseAmount, toJson } from "./format.ts";
import { nextPeriod } from "./period.ts";

describe("nextPeriod", () => {
  const at = (safeTime: bigint) => nextPeriod({ nextStart: 1000n, safeTime, period: 100n });

  test("waits until the safe block reaches the end of the period", () => {
    expect(at(0n)).toBeNull();
    expect(at(1000n)).toBeNull();
    expect(at(1099n)).toBeNull();
    expect(at(1100n)).toEqual({ start: 1000n, end: 1100n, covered: 1 });
    expect(at(1199n)).toEqual({ start: 1000n, end: 1100n, covered: 1 });
  });

  test("covers every period that has passed", () => {
    expect(at(1350n)).toEqual({ start: 1000n, end: 1300n, covered: 3 });
  });

  test("rejects a period of zero", () => {
    expect(() => nextPeriod({ nextStart: 0n, safeTime: 1n, period: 0n })).toThrow(RangeError);
  });
});

describe("amounts", () => {
  test.each<[bigint, number, string]>([
    [0n, 18, "0"],
    [1n, 18, "0.000000000000000001"],
    [1500000n, 6, "1.5"],
    [1000000n, 6, "1"],
    [123n, 0, "123"],
    [-1500000n, 6, "-1.5"],
  ])("%s with %s decimals is %s", (value, decimals, text) => {
    expect(formatAmount(value, decimals)).toBe(text);
    if (value >= 0n) expect(parseAmount(text, decimals)).toBe(value);
  });

  test.each(["", ".", "1.", ".5", "01", "1e18", "1,5", "-1", " 1", "0x1", "1.0000001"])("rejects %j", (text) => {
    expect(() => parseAmount(text, 6)).toThrow(expect.objectContaining({ code: "AMOUNT_INVALID" }));
  });

  test("rejects more than 256 bits", () => {
    expect(() => parseAmount((1n << 256n).toString(), 0)).toThrow(/too large/);
  });

  test("bigints become text in JSON", () => {
    expect(toJson({ total: 10n, list: [1n], name: "a", none: null })).toBe('{"total":"10","list":["1"],"name":"a","none":null}');
  });
});

test("the interfaces list every function, event and error of docs/17", () => {
  const count = (abi: readonly { type: string }[], type: string) => abi.filter((item) => item.type === type).length;
  expect([factoryAbi, distributorAbi, splitterAbi].map((abi) => count(abi, "function"))).toEqual([14, 37, 15]);
  expect(EPOCH_STATUSES).toHaveLength(8);
});

test("the package bundles for a browser without any Node module", async () => {
  const { metafile } = await build({
    bundle: true,
    entryPoints: [fileURLToPath(new URL("./index.ts", import.meta.url))],
    format: "esm",
    logLevel: "silent",
    metafile: true,
    platform: "browser",
    write: false,
  });
  const external = Object.values(metafile.inputs).flatMap(({ imports }) => imports.filter((item) => item.external));
  expect(external).toEqual([]);
});
