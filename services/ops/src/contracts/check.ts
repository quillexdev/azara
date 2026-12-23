// Compares what is on chain with what was built. It reads everything through the RPC and
// trusts nothing that `ops` remembers about the deployment. See docs/11 section 8.
import { setTimeout as sleep } from "node:timers/promises";
import { factoryAbi } from "@azara/protocol/abi";
import type { Address, Hex } from "@azara/protocol";
import { getContractAddress } from "viem";
import { lowercase } from "../context.ts";
import { expectedCode } from "./build.ts";
import { constructionOf } from "./deploy.ts";
import type { DeployContext } from "./deploy.ts";

export type Check = {
  name: string;
  passed: boolean;
  detail: string;
  /** The RPC knows no contract here. That can still pass by itself, and a contract that differs can't. */
  isMissing?: true;
};

const NODES_AGREE_WITHIN_MS = 5_000;

const VALUES = [
  "publisher", "attester", "roleDelay", "staleAfter", "minReviewPeriod", "maxReviewPeriod", "minClaimWindow", "maxClaimWindow",
] as const;

export type FactoryContext = Pick<DeployContext, "config" | "client" | "builds" | "operators"> & { treasury: Address };

/** The factory may be a moment old, and the nodes behind one RPC address don't all know the newest block at once. */
async function findCode({ config, client }: Pick<FactoryContext, "config" | "client">): Promise<Hex | undefined> {
  const deadline = Date.now() + NODES_AGREE_WITHIN_MS;
  for (;;) {
    const code = await client.getCode({ address: config.factory });
    if (code !== undefined || Date.now() > deadline) return code;
    await sleep(250);
  }
}

/** Checks the address, the code, and every value that is fixed for good. */
export async function checkFactory({ config, client, builds, operators, treasury }: FactoryContext): Promise<Check[]> {
  const address = config.factory;
  const { immutables } = constructionOf("AzaraFactory", { appEnv: config.appEnv, operators, minter: null });
  const compare = (name: string, found: bigint | string, wanted: bigint | string | undefined): Check =>
    found === wanted
      ? { name, passed: true, detail: String(found) }
      : { name, passed: false, detail: `it is ${String(found)}, not ${String(wanted)}` };

  const code = await findCode({ config, client });
  const checks = [compare("address", address, lowercase(getContractAddress({ from: treasury, nonce: 0n })))];
  if (code === undefined) return [...checks, { name: "code", passed: false, detail: `there is no contract at ${address}`, isMissing: true }];
  const isAsBuilt = code === expectedCode(builds.contracts.AzaraFactory, immutables);
  checks.push({ name: "code", passed: isAsBuilt, detail: isAsBuilt ? `${(code.length - 2) / 2} bytes, as built` : "it differs from the build" });

  const values = await Promise.all(
    VALUES.map(async (functionName) => {
      const value = client.readContract({ abi: factoryAbi, address, functionName });
      // Other code may not have these functions at all, and that is no failure of the RPC.
      return await (isAsBuilt ? value : value.catch(() => "nothing"));
    }),
  );
  values.forEach((value, i) => {
    const name = VALUES[i] ?? "";
    checks.push(compare(name, typeof value === "string" ? value.toLowerCase() : value, immutables[name]));
  });
  return checks;
}
