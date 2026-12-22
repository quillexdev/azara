// A private chain for tests, with the contracts that `forge build` compiled.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import type { Address, Hex } from "@azara/protocol";
import { createTestClient, createWalletClient, http, publicActions } from "viem";
import type { Abi, PublicClient } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import type { HDAccount } from "viem/accounts";
import { robinhoodTestnet } from "viem/chains";
import { createReader } from "../clients.ts";
import { freePort } from "./ports.ts";

const OUT = new URL("../../../../contracts/out/", import.meta.url);
const MULTICALL3: Address = "0xca11bde05977b3631167028862be2a173976ca11";
/** Foundry's well-known test phrase. It has never held anything of value. */
const PHRASE = "test test test test test test test test test test test junk";

export type Artifact = { abi: Abi; bytecode: Hex; deployedBytecode: Hex };

/** For example `artifact("AzaraFactory")` or `artifact("StagingUSD", "Tokens")`. */
export function artifact(contract: string, file = contract): Artifact {
  const parsed = JSON.parse(readFileSync(new URL(`${file}.sol/${contract}.json`, OUT), "utf8")) as {
    abi: Abi; bytecode: { object: Hex }; deployedBytecode: { object: Hex };
  };
  return { abi: parsed.abi, bytecode: parsed.bytecode.object, deployedBytecode: parsed.deployedBytecode.object };
}

export type TestChain = Awaited<ReturnType<typeof startChain>>;

/** Starts anvil. Every transaction gets its own block, and time moves only through `wait`. */
export async function startChain(startTime = 1_767_225_600) {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const child = spawn("anvil", [
    "--port", String(port), "--chain-id", "46630", "--timestamp", String(startTime), "--mnemonic", PHRASE,
    "--accounts", "12", "--hardfork", "cancun", "--silent",
  ], { stdio: "ignore" });
  const failed = new Promise<never>((_, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => {
      reject(new Error(`anvil stopped with code ${code}`));
    });
  });
  failed.catch(() => undefined); // it also "fails" when the test stops it

  const client = createTestClient({ cacheTime: 0, chain: robinhoodTestnet, mode: "anvil", transport: http(url, { retryCount: 0 }) }).extend(publicActions);
  const ready = async () => {
    for (let i = 0; i < 100; i++) {
      if (await client.getChainId().then(() => true, () => false)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("anvil gave no answer within 10 seconds");
  };
  await Promise.race([ready(), failed]);
  await client.setCode({ address: MULTICALL3, bytecode: readFileSync(new URL("./multicall3.hex", import.meta.url), "utf8").trim() as Hex });

  const accounts: HDAccount[] = Array.from({ length: 12 }, (_, addressIndex) => mnemonicToAccount(PHRASE, { addressIndex }));
  const accountAt = (index: number): HDAccount => {
    const account = accounts[index];
    if (account === undefined) throw new Error(`there is no test account ${index}`);
    return account;
  };
  const wallet = createWalletClient({ chain: robinhoodTestnet, transport: http(url, { retryCount: 0 }) });
  const reader: PublicClient = createReader({ chainId: 46630, urls: [url], requestsPerSecond: 1_000 });

  /** Sends a transaction, waits for it and fails when it reverted. */
  const send = async (from: number, to: Address | null, data: Hex, value = 0n) => {
    const account = accountAt(from);
    const hash = await wallet.sendTransaction({ account, to, data, value });
    const receipt = await client.waitForTransactionReceipt({ hash, pollingInterval: 20 });
    if (receipt.status !== "success") throw new Error(`transaction ${hash} reverted`);
    return receipt;
  };
  return {
    url,
    client,
    reader,
    account: accountAt,
    address: (index: number) => accountAt(index).address.toLowerCase() as Address,
    send,
    async deploy(from: number, data: Hex): Promise<Address> {
      const { contractAddress } = await send(from, null, data);
      if (contractAddress === null || contractAddress === undefined) throw new Error("nothing was deployed");
      return contractAddress.toLowerCase() as Address;
    },
    now: async () => (await client.getBlock({ blockTag: "latest" })).timestamp,
    /** Moves the clock forward and mines a block at that time. */
    async wait(seconds: number | bigint) {
      await client.increaseTime({ seconds: Number(seconds) });
      await client.mine({ blocks: 1 });
    },
    stop: () => void child.kill("SIGKILL"),
  };
}
