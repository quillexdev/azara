// The website as people use it, in a real browser, and compared with the chain. See docs/12
// section 5. In production the suite has no wallets, and looks only at what is there.
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { censor } from "@azara/shared";
import type { z } from "zod";
import type { Outcome, Run } from "../../command.ts";
import { canaryWallets, testWallets } from "../../context.ts";
import { shareWorld } from "../chain/shared.ts";
import { describeEpoch, findSample } from "../endpoints/shared.ts";
import { EVERYWHERE, runScenarios, Skipped, stageOf, TEST_NETWORKS } from "../runner.ts";
import { openSite, withWorld, worldVariables } from "../world.ts";
import type { Site } from "../world.ts";
import { claimPayouts, claimWhatWorks, declineEverything } from "./claims.ts";
import { prepareExamples, showEveryStatus } from "./epochs.ts";
import { findDistributors } from "./explore.ts";
import { compareNumbers, meetHome } from "./home.ts";
import { useKeyboardAlone } from "./keyboard.ts";
import { beFast } from "./lighthouse.ts";
import { manageDistributor } from "./manage.ts";
import { surviveOutage } from "./outage.ts";
import { noticeDamage, recomputeFromChain } from "./recompute.ts";
import { keep, labOf, shareLab } from "./shared.ts";
import type { Flow, Lab, Web } from "./shared.ts";
import { breakNoRule, fitEveryScreen, planTour, takeTour } from "./tour.ts";
import { withVisits } from "./visits.ts";
import { createForHolders, createWithList, refuseMistakes } from "./wizard.ts";

const variables = {
  ...worldVariables,
  TEST_MNEMONIC: testWallets.TEST_MNEMONIC.optional(),
  CANARY_MNEMONIC: canaryWallets.CANARY_MNEMONIC.optional(),
};

/** Where the pictures of the last run are. */
const FOLDER = path.join(tmpdir(), "azara-web");

/**
 * Plays a flow once more after a failure, with new data, and says so. A browser and a busy machine
 * can fail by chance, but what fails twice in a row is broken.
 */
export function twice({ run, ...flow }: Flow): Flow {
  return {
    ...flow,
    run: async (web, notes) => {
      try {
        await run(web, notes);
      } catch (error) {
        if (error instanceof Skipped || web.signal.aborted) throw error;
        const repeatedAfter = censor(error instanceof Error ? error.message : String(error));
        web.log.warn({ flow: flow.id, reason: repeatedAfter }, "a flow failed and is played once more");
        notes.evidence({ repeatedAfter });
        await run(web, notes);
      }
    },
  };
}

/** The last ones compare numbers or measure times, and need a machine that does nothing else. */
const FLOWS: readonly Flow[] = [
  twice({ id: "W1", title: "Open the home page without a wallet", environments: EVERYWHERE, run: meetHome }),
  twice({ id: "W3", title: "Search and filter the directory, and find nothing", environments: EVERYWHERE, run: findDistributors }),
  twice({ id: "W4", title: "Create a distributor for a fixed list in the wizard", environments: TEST_NETWORKS, run: createWithList }),
  twice({ id: "W5", title: "Create one for token holders, with exclusions and a splitter", environments: TEST_NETWORKS, run: createForHolders }),
  twice({ id: "W6", title: "Enter everything wrong that the wizard has to refuse", environments: TEST_NETWORKS, run: refuseMistakes }),
  twice({ id: "W7", title: "Show an epoch in every state", environments: TEST_NETWORKS, run: showEveryStatus }),
  twice({ id: "W8", title: "Claim through a pasted address, and through a wallet", environments: EVERYWHERE, run: claimPayouts }),
  twice({ id: "W9", title: "Claim all, also when one of the payouts fails", environments: TEST_NETWORKS, run: claimWhatWorks }),
  twice({ id: "W10", title: "Decline everything, and come from another network", environments: TEST_NETWORKS, run: declineEverything }),
  twice({ id: "W11", title: "Recompute an epoch in the browser, against the chain and not the API", environments: EVERYWHERE, run: recomputeFromChain }),
  twice({ id: "W12", title: "Notice a ledger that was changed on its way", environments: TEST_NETWORKS, run: noticeDamage }),
  twice({ id: "W13", title: "Stop an epoch, and change everything that an issuer can", environments: TEST_NETWORKS, run: manageDistributor }),
  twice({ id: "W14", title: "Say so when the API is gone, and still claim and stop", environments: TEST_NETWORKS, run: surviveOutage }),
  twice({ id: "W17", title: "Claim and create with the keyboard alone", environments: TEST_NETWORKS, run: useKeyboardAlone }),
  twice({ id: "W2", title: "Compare the numbers on the home page with the chain", environments: EVERYWHERE, isAlone: true, run: compareNumbers }),
  { id: "W15", title: "Break no rule of accessibility on any page", environments: EVERYWHERE, isAlone: true, run: breakNoRule },
  { id: "W16", title: "Fit every screen without scrolling sideways", environments: EVERYWHERE, isAlone: true, run: fitEveryScreen },
  twice({ id: "W18", title: "Be fast and sound on a phone", environments: TEST_NETWORKS, isAlone: true, run: beFast }),
];

export const webSuite = {
  variables,
  run: async (run: Run<z.infer<z.ZodObject<typeof variables>>>): Promise<Outcome> => {
    const { env, log, signal } = run;
    const { TEST_MNEMONIC, CANARY_MNEMONIC: canary = [], WEB_URL: url, SITE_PREVIEW_SECRET: secret } = env;
    await rm(FOLDER, { recursive: true, force: true });
    await mkdir(FOLDER, { recursive: true });
    const play = (site: Site, lab: Lab | null) => withVisits({ url, secret, api: site.api, folder: FOLDER, log, signal }, async (visit) => {
      const web: Web = {
        ...site, url, visit, folder: FOLDER, canary, lab,
        sample: keep(async () => (lab === null ? await findSample(site) : await describeEpoch(site, (await lab.payday()).ether.address, 1))),
        examples: keep(() => prepareExamples(labOf(web))),
        tour: keep(async () => await takeTour(web, await planTour(web))),
      };
      return await runScenarios(FLOWS, { world: web, ...stageOf(run) });
    });
    if (TEST_MNEMONIC === undefined) return await play(await openSite(run), null);
    return await withWorld({ ...run, env: { ...env, TEST_MNEMONIC } }, (world) => play(world, shareLab(shareWorld(world))));
  },
};
