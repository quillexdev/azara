// Publishes the source of the deployed contracts, so that anyone can read it next to them.
import type { ChainConfig } from "@azara/chain/config";
import type { Explorer, SourceSubmission } from "@azara/chain/explorer";
import type { Sourcify } from "@azara/chain/sourcify";
import type { Address } from "@azara/protocol";
import { censor, pause } from "@azara/shared";
import type { Operators } from "../context.ts";
import { creationCode } from "./build.ts";
import type { ContractBuilds, ContractName } from "./build.ts";
import { constructionOf } from "./deploy.ts";
import type { PlannedContract } from "./plan.ts";

const ACCEPTED_WITHIN_MS = 2 * 60_000;
const ASK_EVERY_MS = 5_000;

export type VerifyContext = {
  config: ChainConfig;
  builds: ContractBuilds;
  operators: Operators;
  minter: Address | null;
  explorer: Pick<Explorer, "isVerified" | "submitSource">;
  sourcify: Pick<Sourcify, "isVerified" | "verify">;
  signal: AbortSignal;
};

export type SourceResult = {
  name: ContractName;
  address: Address;
  /** Who has the source now. Null when nobody took it. */
  verifiedBy: "explorer" | "Sourcify" | null;
  error: string | null;
};

/**
 * Asks the explorer first. The one of mainnet may turn servers away, and then Sourcify gets
 * the source, which passes it on to the explorer.
 */
export async function verifySource(context: VerifyContext, { name, address }: PlannedContract): Promise<SourceResult> {
  const { config, builds, explorer, sourcify, signal } = context;
  const build = builds.contracts[name];
  const { args } = constructionOf(name, { ...context, appEnv: config.appEnv });
  const submission: SourceSubmission = {
    address,
    contractName: build.source,
    compilerVersion: builds.compiler,
    standardJson: JSON.stringify(build.standardJson),
    constructorArgs: `0x${creationCode(build, args).slice(build.bytecode.length)}`,
  };
  const askExplorer = async () => {
    if (await explorer.isVerified(address)) return;
    await explorer.submitSource(submission);
    const deadline = Date.now() + ACCEPTED_WITHIN_MS;
    do {
      await pause(ASK_EVERY_MS, signal);
      signal.throwIfAborted();
      if (await explorer.isVerified(address)) return;
    } while (Date.now() < deadline);
    throw new Error("it has not accepted the source within two minutes");
  };
  const askSourcify = async () => {
    if (!(await sourcify.isVerified(address))) await sourcify.verify(submission);
  };

  const problems: string[] = [];
  for (const [verifiedBy, ask] of [["explorer", askExplorer], ["Sourcify", askSourcify]] as const) {
    try {
      await ask();
      return { name, address, verifiedBy, error: null };
    } catch (error) {
      signal.throwIfAborted();
      problems.push(`${verifiedBy}: ${censor(error instanceof Error ? error.message : String(error)).slice(0, 300)}`);
    }
  }
  return { name, address, verifiedBy: null, error: problems.join(". ") };
}
