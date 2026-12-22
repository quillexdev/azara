import { computeEpoch, writeLedger, writeResult } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { describe, expect, test } from "vitest";
import { toCsv } from "./csv.ts";

const account = (index: number): Address => `0x${index.toString(16).padStart(40, "0")}`;

const result = new TextDecoder().decode(
  writeResult(computeEpoch(writeLedger({
    mode: "fixed-split", chainId: 1n, distributor: account(99), epochId: 1n, policyHash: `0x${"ab".repeat(32)}`,
    startBlock: 1n, endBlock: 2n, periodStart: 1n, periodEnd: 2n, pool: 4_000_000_000_000_000_001n, minAmount: 0n,
    shares: [{ account: account(1), share: 1n }, { account: account(2), share: 3n }],
  }))),
);

/** Sends the text in pieces of a given size, as a network would. */
async function convert(text: string, size: number, decimals = 18): Promise<string> {
  let from = 0;
  const pieces = new ReadableStream<string>({
    pull: (controller) => {
      if (from < text.length) controller.enqueue(text.slice(from, from + size));
      else controller.close();
      from += size;
    },
  });
  return await new Response(pieces.pipeThrough(toCsv(decimals)).pipeThrough(new TextEncoderStream())).text();
}

const TABLE = [
  "address,amount,amount_in_smallest_unit,weight",
  `${account(1)},1,1000000000000000000,1`,
  `${account(2)},3,3000000000000000000,3`,
  "",
].join("\r\n");

describe("the payouts as a table", () => {
  test.each([1, 7, 64, 100_000])("are the same in pieces of %s letters", async (size) => {
    expect(await convert(result, size)).toBe(TABLE);
  });

  test("follow the decimals of the asset", async () => {
    expect(await convert(result, 100, 6)).toContain(`${account(2)},3000000000000,3000000000000000000,3`);
  });

  test("of an epoch without any are a header", async () => {
    expect(await convert("azara-result,1\ncount,0\nend,0\n", 5)).toBe("address,amount,amount_in_smallest_unit,weight\r\n");
  });

  test.each([
    ["is cut off", result.slice(0, -10)],
    ["ends inside its last line", result.slice(0, -1)],
    ["lost a row", result.replace(/^a,.*\n/m, "")],
    ["is something else", "<html>502 Bad Gateway</html>\n"],
  ])("fail when the result %s", async (_, text) => {
    await expect(convert(text, 50)).rejects.toThrow("ended too early");
  });
});
