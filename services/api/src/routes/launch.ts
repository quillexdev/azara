// The way from the first deployment to mainnet. Staging shows it. Production only tells staging,
// in a signed request, how its own half is going.
import { readSetting } from "@azara/db";
import type { Settings } from "@azara/db";
import { launchSteps } from "@azara/db/schema";
import { AzaraError } from "@azara/protocol";
import { launchResponse } from "@azara/protocol/api";
import type { Gate, LaunchResponse, LaunchStep, PeerLaunchResponse } from "@azara/protocol/api";
import { MAINNET_STEPS, TESTNET_STEPS } from "@azara/protocol/launch";
import type { LaunchStepId } from "@azara/protocol/launch";
import { isSignedRequest, SIGNATURE_HEADER } from "@azara/shared";
import { createRoute } from "@hono/zod-openapi";
import { CACHE } from "../caching.ts";
import type { ApiContext, App } from "../context.ts";
import { answers } from "../openapi.ts";
import { isSiteOpen } from "./site.ts";

const route = createRoute({
  method: "get", path: "/v1/launch", tags: ["Site"], summary: "The way to mainnet",
  description: "Every step of the launch and what it waits for. Production answers `NOT_FOUND`.",
  responses: answers("Both halves of the launch.", launchResponse, ["NOT_FOUND"]),
});

export function addLaunch(app: App, context: ApiContext): void {
  const { config, db, commit, peerSecret, webOrigin } = context;

  app.openapi(route, async (c) => {
    if (config.appEnv === "production") throw new AzaraError("NOT_FOUND");
    const [funding, gate, peer, { steps, soakEndsAt }] = await Promise.all([
      readFunding(), readGate(), readSetting(db, "peer"), readSteps(TESTNET_STEPS),
    ]);
    // `ops` stores it soon after its first start. Until then there is no address to show.
    if (funding === null) throw new AzaraError("UPSTREAM_UNAVAILABLE", "The launch hasn't started yet. Try again in a minute.");
    const mainnetSteps = MAINNET_STEPS.map(({ id, label }) => peer?.steps.find((step) => step.id === id) ?? notStarted(id, label));
    // The way is free only for the version that has passed. Nothing closes it any more once the contracts exist.
    const isUnlocked = stateOf(mainnetSteps, "M3") === "done" || (gate.passed && peer?.commit === commit);
    const mainnetFunding = isUnlocked ? (peer?.funding ?? null) : null;
    const body: LaunchResponse = {
      commit,
      testnet: {
        state: testnetState(steps),
        chainId: config.chainId,
        address: funding.address,
        requiredWei: funding.requiredWei,
        costs: funding.costs,
        balanceWei: funding.balanceWei,
        soakEndsAt,
        steps,
      },
      gate,
      mainnet: {
        state: mainnetState(mainnetSteps, isUnlocked),
        address: mainnetFunding?.address ?? null,
        requiredWei: mainnetFunding?.requiredWei ?? null,
        costs: mainnetFunding?.costs ?? null,
        balanceWei: mainnetFunding?.balanceWei ?? null,
        siteUrl: peer?.siteOpen === true ? (peer.siteUrl ?? null) : null,
        steps: mainnetSteps,
      },
    };
    return c.json(body, 200, { "Cache-Control": CACHE.live });
  });

  // Not in the document, because nobody else can use it.
  app.get("/v1/internal/launch", async (c) => {
    const { method, path } = c.req;
    const isPeer = peerSecret !== null && isSignedRequest(peerSecret, { method, path }, c.req.header(SIGNATURE_HEADER));
    if (config.appEnv === "rehearsal" || !isPeer) throw new AzaraError("NOT_FOUND");
    const [gate, funding, siteOpen, { steps }] = await Promise.all([
      readGate(), readFunding(), isSiteOpen(context), readSteps(config.appEnv === "production" ? MAINNET_STEPS : TESTNET_STEPS),
    ]);
    const body: PeerLaunchResponse = {
      env: config.appEnv,
      commit,
      gate,
      funding: funding === null ? null : {
        address: funding.address, requiredWei: funding.requiredWei, costs: funding.costs, balanceWei: funding.balanceWei,
      },
      siteOpen,
      siteUrl: webOrigin,
      steps,
    };
    return c.json(body, 200, { "Cache-Control": CACHE.never });
  });

  /** What the owner is asked for. `ops` hides it while nobody should pay. */
  async function readFunding(): Promise<Settings["funding"] | null> {
    const funding = await readSetting(db, "funding");
    return funding?.isHidden === true ? null : funding;
  }

  /** An older version may have passed the gate. That says nothing about this one. */
  async function readGate(): Promise<Gate> {
    const stored = await readSetting(db, "gate");
    if (stored?.commit !== commit) return { passed: false, checkedAt: null, items: [] };
    const { passed, checkedAt, items } = stored;
    return { passed, checkedAt, items };
  }

  async function readSteps(wanted: readonly { id: LaunchStepId; label: string }[]): Promise<{ steps: LaunchStep[]; soakEndsAt: number | null }> {
    const rows = await db.select().from(launchSteps);
    const steps = wanted.map(({ id, label }) => {
      const row = rows.find((step) => step.id === id);
      if (row === undefined) return notStarted(id, label);
      const { state, startedAt, finishedAt, detail: { transactions = [], message = null } } = row;
      return { id, label, state, startedAt: toSeconds(startedAt), finishedAt: toSeconds(finishedAt), transactions, detail: message };
    });
    return { steps, soakEndsAt: rows.find(({ id }) => id === "T7")?.detail.endsAt ?? null };
  }
}

function notStarted(id: LaunchStepId, label: string): LaunchStep {
  return { id, label, state: "pending", startedAt: null, finishedAt: null, transactions: [], detail: null };
}

function toSeconds(time: Date | null): number | null {
  return time === null ? null : Math.floor(time.getTime() / 1_000);
}

const stateOf = (steps: readonly LaunchStep[], id: LaunchStepId) => steps.find((step) => step.id === id)?.state;
const needsAgent = (steps: readonly LaunchStep[]) => steps.some(({ state }) => state === "needs_agent");

export function testnetState(steps: readonly LaunchStep[]): LaunchResponse["testnet"]["state"] {
  if (needsAgent(steps)) return "needs_agent";
  if (stateOf(steps, "T8") === "done") return "done";
  const soak = stateOf(steps, "T7");
  if (soak === "running" || soak === "waiting") return "soaking";
  return stateOf(steps, "T1") === "done" ? "running" : "waiting_for_funds";
}

export function mainnetState(steps: readonly LaunchStep[], isUnlocked: boolean): LaunchResponse["mainnet"]["state"] {
  if (stateOf(steps, "M6") === "done") return "done";
  if (needsAgent(steps)) return "needs_agent";
  if (!isUnlocked) return "locked";
  return stateOf(steps, "M2") === "done" ? "running" : "waiting_for_funds";
}
