// The private chain of the rehearsal, with the functions that only `ops` may use. The
// other environments have no such chain. See services/chain/serve.mjs.
import { readFileSync } from "node:fs";
import type { Address, Hex } from "@azara/protocol";
import { pause } from "@azara/shared";
import { createTestClient, http, publicActions } from "viem";
import { robinhoodTestnet } from "viem/chains";

const MULTICALL3: Address = "0xca11bde05977b3631167028862be2a173976ca11";
const MULTICALL3_CODE = new URL("../../../packages/chain/src/testing/multicall3.hex", import.meta.url);
const LISTENS_WITHIN_MS = 30_000;

/** What a door can do to the requests that come through it. */
export type Doors = Record<string, "closed" | "silent">;

export type RehearsalChain = ReturnType<typeof openRehearsalChain>;

/** `rpcUrl` may be any door of the chain. The admin functions use none of them. */
export function openRehearsalChain(rpcUrl: string, secret: string) {
  const headers = { "content-type": "application/json", "x-admin-secret": secret };
  const client = createTestClient({
    cacheTime: 0,
    chain: robinhoodTestnet,
    mode: "anvil",
    transport: http(new URL("/", rpcUrl).href, { fetchOptions: { headers } }),
  }).extend(publicActions);
  const post = async (path: string, body: unknown) => {
    const response = await fetch(new URL(path, rpcUrl), {
      body: JSON.stringify(body), headers, method: "POST", signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error(`the private chain answered ${path} with status ${response.status}`);
  };
  return {
    /** Every method of anvil, for example `setBalance`, `increaseTime` and `mine`. */
    client,

    /** Empties the chain and puts back the one contract that every service expects. */
    async reset(signal: AbortSignal): Promise<void> {
      await post("/reset", {});
      // It answers a moment before the new chain does.
      const deadline = Date.now() + LISTENS_WITHIN_MS;
      while (!(await client.getChainId().then(() => true, () => false))) {
        signal.throwIfAborted();
        if (Date.now() > deadline) throw new Error("the private chain did not come back after its reset");
        await pause(250, signal);
      }
      await client.setCode({ address: MULTICALL3, bytecode: readFileSync(MULTICALL3_CODE, "utf8").trim() as Hex });
    },

    /** Shuts doors or makes them swallow answers. `{}` opens all of them again. */
    setDoors: (doors: Doors) => post("/doors", doors),
  };
}
