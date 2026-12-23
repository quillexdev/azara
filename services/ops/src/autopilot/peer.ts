// Staging and production tell each other how the launch is going. See docs/07 section 3.
import { writeSetting } from "@azara/db";
import type { Settings } from "@azara/db";
import { peerLaunchResponse } from "@azara/protocol/api";
import type { LaunchStepId } from "@azara/protocol/launch";
import { SIGNATURE_HEADER, signRequest } from "@azara/shared";
import type { Ops } from "./context.ts";

const REQUEST = { method: "GET", path: "/v1/internal/launch" } as const;
const TIMEOUT_MS = 10_000;
const OTHER = { staging: "production", production: "staging" } as const;

/** Whether the other environment has finished this step. A new factory starts all of them again, also when its website is open. */
export const hasDone = (peer: Settings["peer"] | null, step: LaunchStepId): boolean =>
  peer?.steps.find(({ id }) => id === step)?.state === "done";

/** Asks the other environment and stores the answer. The rehearsal is alone and asks nobody. */
export async function askPeer({ env, db }: Pick<Ops, "env" | "db">, signal: AbortSignal): Promise<void> {
  const { APP_ENV: appEnv, PEER_API_URL: url, INTERNAL_HMAC_SECRET: secret } = env;
  if (appEnv === "rehearsal" || url === null) return;
  const response = await fetch(`${url}${REQUEST.path}`, {
    headers: { [SIGNATURE_HEADER]: signRequest(secret, REQUEST) },
    signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
  });
  // It gives the same answer to a stranger, so a wrong secret looks like this, too.
  if (response.status === 404) throw new Error("the other environment does not accept our signature");
  if (!response.ok) throw new Error(`the other environment answered with ${response.status}`);
  const answer = peerLaunchResponse.parse(await response.json());
  if (answer.env !== OTHER[appEnv]) throw new Error(`PEER_API_URL leads to ${answer.env}, not to ${OTHER[appEnv]}`);
  await writeSetting(db, "peer", { ...answer, receivedAt: Math.floor(Date.now() / 1_000) });
}
