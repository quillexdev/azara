// `azara verify` against a private chain, from the first look at an epoch until it is stopped.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { deployAzara, ISSUER } from "@azara/chain/testing/azara";
import type { Address, Hex } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { afterAll, beforeAll, expect, it } from "vitest";

const MAIN = fileURLToPath(new URL("./main.ts", import.meta.url));
const HASH: Hex = `0x${"11".repeat(32)}`;
const scratch = mkdtempSync(path.join(tmpdir(), "azara-verify-"));

let chain: TestChain;
beforeAll(async () => {
  chain = await startChain();
});
afterAll(() => {
  chain.stop();
  rmSync(scratch, { recursive: true });
});

function verify(distributor: Address, epoch: number, ledger: Uint8Array) {
  const file = path.join(scratch, "epoch.ledger");
  writeFileSync(file, ledger);
  const args = ["verify", "--distributor", distributor, "--epoch", String(epoch), "--rpc", chain.url, "--ledger", file];
  const { status, stdout, stderr } = spawnSync(process.execPath, [MAIN, ...args], { encoding: "utf8" });
  return { status, stderr, lines: stdout.trimEnd().split("\n") };
}

it("compares an epoch with its ledger, and says what became of it", async () => {
  const azara = await deployAzara(chain);
  const startAt = (await chain.now()) - 200n;
  const { address } = await azara.createDistributor({ policyHash: HASH, startAt });
  await chain.send(ISSUER, address, "0x", 1_000n);
  const shares = [3, 4].map((i) => ({ account: chain.address(i), share: BigInt(i) })).sort((a, b) => (a.account < b.account ? -1 : 1));
  const order = { policyHash: HASH, periodStart: startAt, periodEnd: startAt + 60n, pool: 1_000n, shares };
  const first = await azara.propose(address, { ...order, epochId: 1n });

  const proposed = verify(address, 1, first.ledger);
  expect(proposed).toMatchObject({ status: 0, stderr: "" });
  expect(proposed.lines.filter((line) => line.startsWith("ok "))).toHaveLength(9);
  expect(proposed.lines.at(-2)).toBe("         Status        chain Proposed");
  expect(proposed.lines.at(-1)).toBe("Match. 2 payouts recomputed. The attester hasn't confirmed this epoch yet.");

  await azara.attest(address, 1n, first);
  expect(verify(address, 1, first.ledger).lines.at(-1)).toBe("Match. 2 payouts recomputed. The issuer can still stop this epoch.");
  await azara.call(ISSUER, address, distributorAbi, "cancel", [1n]);
  const cancelled = verify(address, 1, first.ledger);
  expect(cancelled.status).toBe(0);
  expect(cancelled.lines.at(-1)).toBe("Match. 2 payouts recomputed. This epoch was cancelled, so nobody can claim from it.");

  // The next proposal pays out something else, so the old ledger doesn't belong to it.
  const second = await azara.propose(address, { ...order, epochId: 2n, pool: 900n });
  const wrong = verify(address, 2, first.ledger);
  expect(wrong.status).toBe(1);
  expect(wrong.lines.filter((line) => line.startsWith("DIFFERS")).map((line) => line.slice(9, 23).trim())).toEqual(["Ledger hash", "Root", "Total", "Epoch"]);
  expect(wrong.lines.at(-1)).toBe("No match. The attester hasn't confirmed this epoch yet.");
  await azara.attest(address, 2n, second);
  await chain.wait(20);
  expect(verify(address, 2, second.ledger).lines.at(-1)).toBe("Match. 2 payouts recomputed.");
  expect(verify(address, 3, second.ledger)).toMatchObject({ status: 2, stderr: `epoch 3 does not exist on ${address}\n` });
});
