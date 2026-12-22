// The autopilot as `launch.ts` runs it: in a hurry, and with stand-ins for the suites and for the
// browser. The test decides what these answer.
import type { Hex } from "@azara/protocol";
import { startAutopilot } from "../autopilot/index.ts";
import { lowercase } from "../context.ts";

async function ask(path: string, question: unknown): Promise<unknown> {
  const response = await fetch(`${process.env.STAGE_URL ?? ""}/tools/${path}`, { method: "POST", body: JSON.stringify(question) });
  if (!response.ok) throw new Error(`the stage answered with ${response.status}: ${await response.text()}`);
  return await response.json();
}

await startAutopilot({
  run: async (words) => (await ask("run", words.join(" "))) === true,
  readEvidence: () => ask("evidence", null),
  claimOnSite: async (_site, { account }, distributor) => (await ask("claim", { account: lowercase(account.address), distributor })) as Hex,
  recomputeOnSite: async (_site, distributor, epoch) => {
    await ask("recompute", { distributor, epoch: String(epoch) });
  },
}, { balanceMs: 200, retryMs: 200, pollMs: 200, peerMs: 200, gateMs: 1_000, driftMs: 1_000 });
