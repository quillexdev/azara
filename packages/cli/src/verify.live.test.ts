// `azara verify` against a private chain, from the first look at an epoch until it is stopped.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { deployAzara, ISSUER } from "@azara/chain/testing/azara";
import type { Address, Hex } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { afterAll, beforeAll, expect, it } from "vitest";

const MAIN = fileURLToPath(new URL("./main.ts", import.meta.url));
const HASH: Hex = `0x${"11".repeat(32)}`;
const scratch = mkdtempSync(path.join(tmpdir(), "azara-verify-"));

/** What the publisher's website has. A path that isn't in here is not found. */
const published = new Map<string, Uint8Array>();
const website = createServer((request, response) => {
  const file = published.get(request.url ?? "");
  response.writeHead(file === undefined ? 404 : 200).end(file);
});

let chain: TestChain;
let azara: Awaited<ReturnType<typeof deployAzara>>;
beforeAll(async () => {
  website.listen(0, "127.0.0.1");
  await once(website, "listening");
  chain = await startChain();
  azara = await deployAzara(chain);
});
afterAll(() => {
  website.close();
  chain.stop();
  rmSync(scratch, { recursive: true });
});

/** Without a ledger, the tool has to find it. This process goes on in the meantime, because it is the website as well. */
async function verify(distributor: Address, epoch: number, ledger?: Uint8Array) {
  const args = ["verify", "--distributor", distributor, "--epoch", String(epoch), "--rpc", chain.url];
  if (ledger !== undefined) {
    const file = path.join(scratch, "epoch.ledger");
    writeFileSync(file, ledger);
    args.push("--ledger", file);
  }
  const tool = spawn(process.execPath, [MAIN, ...args]);
  const closed = once(tool, "close") as Promise<[number | null]>;
  const [stdout, stderr, [status]] = await Promise.all([text(tool.stdout), text(tool.stderr), closed]);
  return { status, stderr, lines: stdout.trimEnd().split("\n") };
}

/** A distributor with 1,000 wei, and a period of it that is over. */
async function openDistributor() {
  const startAt = (await chain.now()) - 200n;
  const { address } = await azara.createDistributor({ policyHash: HASH, startAt });
  await chain.send(ISSUER, address, "0x", 1_000n);
  const shares = [3, 4].map((i) => ({ account: chain.address(i), share: BigInt(i) })).sort((a, b) => (a.account < b.account ? -1 : 1));
  return { address, order: { policyHash: HASH, periodStart: startAt, periodEnd: startAt + 60n, pool: 1_000n, shares } };
}

it("compares an epoch with its ledger, and says what became of it", async () => {
  const { address, order } = await openDistributor();
  const first = await azara.propose(address, { ...order, epochId: 1n });

  const proposed = await verify(address, 1, first.ledger);
  expect(proposed).toMatchObject({ status: 0, stderr: "" });
  expect(proposed.lines.filter((line) => line.startsWith("ok "))).toHaveLength(9);
  expect(proposed.lines.at(-2)).toBe("         Status        chain Proposed");
  expect(proposed.lines.at(-1)).toBe("Match. 2 payouts recomputed. The attester hasn't confirmed this epoch yet.");

  await azara.attest(address, 1n, first);
  expect((await verify(address, 1, first.ledger)).lines.at(-1)).toBe("Match. 2 payouts recomputed. The issuer can still stop this epoch.");
  await azara.call(ISSUER, address, distributorAbi, "cancel", [1n]);
  const cancelled = await verify(address, 1, first.ledger);
  expect(cancelled.status).toBe(0);
  expect(cancelled.lines.at(-1)).toBe("Match. 2 payouts recomputed. This epoch was cancelled, so nobody can claim from it.");

  // The next proposal pays out something else, so the old ledger doesn't belong to it.
  const second = await azara.propose(address, { ...order, epochId: 2n, pool: 900n });
  const wrong = await verify(address, 2, first.ledger);
  expect(wrong.status).toBe(1);
  expect(wrong.lines.filter((line) => line.startsWith("DIFFERS")).map((line) => line.slice(9, 23).trim())).toEqual(["Ledger hash", "Root", "Total", "Epoch"]);
  expect(wrong.lines.at(-1)).toBe("No match. The attester hasn't confirmed this epoch yet.");
  await azara.attest(address, 2n, second);
  await chain.wait(20);
  expect((await verify(address, 2, second.ledger)).lines.at(-1)).toBe("Match. 2 payouts recomputed.");
  expect(await verify(address, 3, second.ledger)).toMatchObject({ status: 2, stderr: `epoch 3 does not exist on ${address}\n` });
});

it("finds the ledger by itself, and believes only the hash on chain", async () => {
  const { address, order } = await openDistributor();
  const uri = `http://127.0.0.1:${(website.address() as AddressInfo).port}/ledger`;
  const { ledger } = await azara.propose(address, { ...order, epochId: 1n }, { dataURI: uri });
  expect(await verify(address, 1)).toMatchObject({ status: 2, stderr: `${uri} answered with status 404, so pass --ledger\n` });

  // As the API sends it, and as somebody may have saved it.
  for (const file of [ledger, gzipSync(ledger)]) {
    published.set("/ledger", file);
    const { status, stderr, lines } = await verify(address, 1);
    expect({ status, stderr, last: lines.at(-1) }).toEqual({
      status: 0, stderr: "", last: "Match. 2 payouts recomputed. The attester hasn't confirmed this epoch yet.",
    });
    await chain.wait(20); // from now on, the proposal is no longer in the newest block
  }

  const other = await openDistributor();
  published.set("/ledger", (await azara.propose(other.address, { ...other.order, epochId: 1n })).ledger);
  expect(await verify(address, 1)).toMatchObject({
    status: 2, stderr: `the file at ${uri} is not the ledger of this epoch, so find it elsewhere and pass --ledger\n`,
  });

  await azara.call(ISSUER, address, distributorAbi, "cancel", [1n]);
  await azara.propose(address, { ...order, epochId: 2n }, { dataURI: "ipfs://ledger" });
  expect(await verify(address, 2)).toMatchObject({ status: 2, stderr: "the ledger is published at ipfs://ledger, so download it and pass --ledger\n" });
});
