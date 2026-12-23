// M1 to M6: production. Two things have to happen before anything is sent: the test network has
// passed everything with this very commit, and the owner has sent ETH. See docs/15 section 5.
import { readSetting, writeSetting } from "@azara/db";
import { pause } from "@azara/shared";
import { payFirstEpoch } from "./canary.ts";
import type { Ops } from "./context.ts";
import { checkDeployment, createFactory, publishSources, supplyServices } from "./deployment.ts";
import { hasFactory, hideFunding, waitForFunds } from "./funds.ts";
import { whyClosed } from "./gate.ts";
import type { Pace } from "./pace.ts";
import { explain, NeedsAgent } from "./steps.ts";
import type { Progress, Step } from "./steps.ts";
import { runSuites, SUITES } from "./suites.ts";
import type { Tools } from "./tools.ts";
import { until } from "./until.ts";

const PAGE_MS = 20_000;
/** Those that send no transactions, because these would cost real money. */
const HARMLESS = SUITES.filter((command) => command !== "acceptance chain");

export async function launchMainnet(ops: Ops, pace: Pace, tools: Tools, work: (step: Step) => Promise<void>): Promise<void> {
  const { db, commit } = ops;
  const whyNot = async () => whyClosed(await readSetting(db, "peer"), commit);
  const awaitFunds = (progress: Progress, signal: AbortSignal) => waitForFunds(ops, progress, signal, { everyMs: pace.balanceMs, whyNot });

  await work({
    id: "M1", tries: Infinity,
    run: async ({ note }, signal) => {
      for (;;) {
        // It could only be created after the gate had passed. What follows takes care of it.
        if (await hasFactory(ops)) return "The contracts exist already.";
        const reason = await whyNot();
        if (reason === null) return "The test network has passed every check with this version.";
        // Nobody may see an address, or pay into it, before that.
        await hideFunding(ops);
        await note({ message: reason }, "waiting");
        await pause(pace.balanceMs, signal);
        signal.throwIfAborted();
      }
    },
  });
  await work({ id: "M2", tries: Infinity, run: awaitFunds });
  await work({
    id: "M3", tries: 3,
    run: async (progress, signal) => {
      // The gate can close again while this step waits for something or needs an agent.
      await awaitFunds(progress, signal);
      const created = await createFactory(ops, pace, progress, signal);
      const checked = await checkDeployment(ops);
      const published = await publishSources(ops, progress, signal).catch((error: unknown) => {
        signal.throwIfAborted();
        throw new NeedsAgent(explain(error));
      });
      return `${created} ${checked} ${published}`;
    },
  });
  await work({ id: "M4", tries: 6, run: (progress, signal) => supplyServices(ops, pace, progress, signal) });
  await work({
    id: "M5", tries: 5,
    run: async ({ note }, signal) => {
      const { distributor, claimedOnSite } = await payFirstEpoch(ops, { tools, pace, signal, note: (message, transactions) => note({ message, transactions }) });
      const claims = claimedOnSite === 3
        ? `Three payouts of ${distributor} were claimed through the website`
        : `Of the three payouts of ${distributor}, ${claimedOnSite} were claimed through the website, and somebody else claimed the rest for their recipients`;
      return `${claims}. The website computed them again with the same result.`;
    },
  });
  await work({
    id: "M6", tries: 3,
    run: async (progress, signal) => {
      const openedAt = typeof progress.detail.openedAt === "number" ? progress.detail.openedAt : Date.now();
      await writeSetting(db, "site_open", { open: true });
      await progress.note({ openedAt });
      const waiting = { note: (message: string) => progress.note({ message }), signal, everyMs: pace.pollMs, limitMs: pace.servicesMs };
      await until(async () => {
        // While it is closed, the website sends every visitor of this page away.
        const page = await fetch(`${ops.env.WEB_URL}/explore`, { redirect: "manual", signal: AbortSignal.any([signal, AbortSignal.timeout(PAGE_MS)]) });
        return page.ok ? page : "Waiting until the website opens.";
      }, waiting);
      await runSuites(ops, progress, { commands: HARMLESS, since: new Date(openedAt), tools, signal });
      return "The site is open, and every test of it passed.";
    },
  });
}
