// Everything an agent wants to know first: what is deployed, who holds how much, which
// services are alive, and how the launch is going.
import { attesterHeartbeats, heartbeats, launchSteps, opsRuns } from "@azara/db/schema";
import { asc, desc, isNotNull } from "drizzle-orm";
import { defineCommand } from "../command.ts";
import { lowercase, openChain, operatorsOf, treasuryAccess } from "../context.ts";
import { planContracts } from "../contracts/plan.ts";
import { countActive } from "../hidden.ts";

const RECENT_RUNS = 10;

export default defineCommand({
  name: "status",
  variables: treasuryAccess,
  run: async ({ env, database: { db }, log, signal }) => {
    const { config, client } = await openChain(env, { log, signal });
    const treasury = lowercase(env.DEPLOYER_PRIVATE_KEY.address);
    const wallets = { treasury, ...operatorsOf(env) };
    const [block, contracts, balances, beats, attesterBeats, steps, runs] = await Promise.all([
      client.getBlock({ blockTag: "latest" }),
      Promise.all(
        planContracts(config.appEnv, treasury).map(async ({ name, address }) => ({
          name, address, isDeployed: (await client.getCode({ address })) !== undefined,
        })),
      ),
      Promise.all(
        Object.entries(wallets).map(async ([wallet, address]) => ({
          wallet, address,
          balance: await client.getBalance({ address }),
          transactions: await client.getTransactionCount({ address }),
        })),
      ),
      db.select().from(heartbeats),
      db.select().from(attesterHeartbeats),
      db.select().from(launchSteps).orderBy(asc(launchSteps.id)),
      db.select().from(opsRuns).where(isNotNull(opsRuns.passed)).orderBy(desc(opsRuns.id)).limit(RECENT_RUNS),
    ]);
    const services = [...beats, ...attesterBeats].map(({ service, version, detail, at }) => ({
      service, version, state: detail.state, secondsAgo: Math.round((Date.now() - at.getTime()) / 1_000), alerts: detail.alerts ?? [],
    }));
    return {
      passed: true,
      summary: {
        chain: { id: config.chainId, block: block.number, time: block.timestamp },
        contracts, wallets: balances, services,
        activeDistributors: await countActive(db, block.timestamp),
        launch: steps.map(({ id, state, attempt, detail }) => ({ id, state, attempt, message: detail.message ?? null })),
        runs: runs.map(({ command, commit, passed, startedAt }) => ({ command, commit, passed, startedAt })),
      },
    };
  },
});
