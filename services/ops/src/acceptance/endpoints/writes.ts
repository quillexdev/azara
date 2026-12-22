// What owners send, and what the API refuses. In production nothing of this runs, except for the
// last scenario, which only reads.
import { hashPolicy } from "@azara/protocol";
import { acceptedResponse, distributorResponse, distributorsResponse, errorResponse, SIGNATURE_TYPES, signatureDomain, statsResponse } from "@azara/protocol/api";
import { pause } from "@azara/shared";
import { hideDistributors } from "../../hidden.ts";
import { postOf } from "../api.ts";
import type { Question } from "../api.ts";
import { must, mustEqual, present } from "../check.ts";
import { fixedRules, holderRules } from "../distributors.ts";
import { EVERYWHERE, TEST_NETWORKS } from "../runner.ts";
import type { Notes } from "../runner.ts";
import type { Wallet } from "../wallets.ts";
import { page } from "./shared.ts";
import type { ApiScenario, ApiWorld } from "./shared.ts";

const WINDOW_MS = 61_000;
const READS = 120;
const WRITES = 10;
/** One replica counts for itself, and a large operator can send from several addresses. */
const MOST_REPLICAS = 4;

/** API8 */
async function refuseRules(world: ApiWorld, { evidence }: Notes): Promise<void> {
  const { api } = world;
  const { world: chain } = await world.own();
  const rules = fixedRules(chain, [{ account: chain.stranger.address, share: 1n }]);
  const json = { "content-type": "application/json" };
  const refused: [what: string, init: Question, status: number, code: string, reason?: string][] = [
    ["text that is not JSON", { method: "POST", headers: json, body: "{" }, 400, "BAD_REQUEST"],
    ["JSON that doesn't say so", { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify(rules) }, 415, "BAD_REQUEST"],
    ["more than 64 KB", { method: "POST", headers: json, body: JSON.stringify({ ...rules, note: "a".repeat(66_000) }) }, 413, "BAD_REQUEST"],
    ["rules for another chain", postOf({ ...rules, chainId: "1" }), 422, "POLICY_INVALID"],
    ["rules that pay holders next to nothing", postOf(holderRules(chain, chain.stranger.address, [], { minAmount: 0n })), 422, "POLICY_INVALID"],
    ["rules for a token that is none", postOf(holderRules(chain, chain.stranger.address, [])), 422, "TOKEN_NOT_ELIGIBLE", "NOT_ERC20"],
  ];
  for (const [what, init, status, code, reason] of refused) {
    const response = await api.request("/v1/policies", init);
    const { error } = errorResponse.parse(await response.json());
    mustEqual(`the answer to ${what}`, [response.status, error.code, error.reason], [status, code, reason]);
  }
  mustEqual("the answer for rules that were refused", await api.refusal(`/v1/policies/${hashPolicy({ ...rules, chainId: "1" })}`), "NOT_FOUND");
  evidence({ refused: refused.map(([what]) => what) });
}

type Texts = { name: string; description: string; website: string };

/** API9 */
async function acceptOwners(world: ApiWorld, { evidence }: Notes): Promise<void> {
  const { api, config } = world;
  const { world: { stranger }, owner, resting } = await world.own();
  const before = await api.until(page(resting), distributorResponse, "the distributor exists", (answer) => answer);
  const now = Math.floor(Date.now() / 1_000);
  const texts: Texts = { name: "Acceptance run", description: "Shows that only the owner can name a distributor.", website: "https://example.org/" };
  const sign = async (signer: Wallet, { nonce = before.profileNonce, deadline = now + 300, ...change }: Partial<Texts> & { nonce?: string; deadline?: number } = {}) => {
    const message = { ...texts, ...change };
    const signature = await signer.account.signTypedData({
      domain: signatureDomain(config.chainId, resting), types: SIGNATURE_TYPES, primaryType: "Profile",
      message: { ...message, nonce: BigInt(nonce), deadline: BigInt(deadline) },
    });
    return { ...message, nonce, deadline, signature };
  };
  const refusal = async (body: object, path = page(resting)) => await api.refusal(`${path}/profile`, postOf(body));

  mustEqual("the answer to a stranger", await refusal(await sign(stranger)), "NOT_OWNER");
  mustEqual("the answer to a changed text", await refusal({ ...(await sign(owner)), name: "Somebody else" }), "NOT_OWNER");
  mustEqual("the answer to bytes that are no signature", await refusal({ ...(await sign(owner)), signature: "0x1234" }), "SIGNATURE_INVALID");
  mustEqual("the answer to an old signature", await refusal(await sign(owner, { deadline: now - 10 })), "SIGNATURE_EXPIRED");
  mustEqual("the answer to one for tomorrow", await refusal(await sign(owner, { deadline: now + 86_400 })), "BAD_REQUEST");
  const good = await sign(owner);
  await api.post(`${page(resting)}/profile`, good, acceptedResponse);
  mustEqual("the answer to the same signature again", await refusal(good), "SIGNATURE_EXPIRED");
  const after = await api.get(page(resting), distributorResponse);
  const { updatedAt, ...profile } = present(after.profile, "the profile was not stored");
  mustEqual("the profile", { profile, nonce: after.profileNonce }, { profile: texts, nonce: String(BigInt(before.profileNonce) + 1n) });
  must(Math.abs(updatedAt - now) < 600, `the profile was changed at ${updatedAt}`);

  // Nothing was stopped here, so there is nothing to propose again.
  const retry = { periodStart: BigInt(before.startAt), nonce: 1n, deadline: BigInt(now + 300) };
  const signature = await owner.account.signTypedData({
    domain: signatureDomain(config.chainId, resting), types: SIGNATURE_TYPES, primaryType: "Retry", message: retry,
  });
  const body = { periodStart: before.startAt, nonce: "1", deadline: now + 300, signature };
  mustEqual("the answer to an owner without a stopped epoch", await api.refusal(`${page(resting)}/retry`, postOf(body)), "RETRY_NOT_ALLOWED");
  evidence({ distributor: resting, owner: owner.address });
}

/** API10 */
async function hideFromDirectory(world: ApiWorld, { evidence }: Notes): Promise<void> {
  const { api, database } = world;
  const { owner, paying, resting } = await world.own();
  const search = (question: string) => `/v1/distributors?limit=100&${question}`;
  const has = (address: string) => ({ items }: { items: { address: string }[] }) => items.some((item) => item.address === address);
  await api.until(search(`q=${resting}`), distributorsResponse, "the directory has the new distributor", has(resting));
  await api.until(search(`q=${paying}`), distributorsResponse, "the directory has the other one", has(paying));
  const before = await api.get("/v1/stats", statsResponse);
  await hideDistributors(database.db, [resting]);
  await api.until(search(`q=${resting}`), distributorsResponse, "the distributor is hidden", ({ items }) => items.length === 0);
  const after = await api.get("/v1/stats", statsResponse);
  mustEqual("the number of distributors", after.distributors, before.distributors - 1);
  must(has(resting)(await api.get(search(`owner=${owner.address}`), distributorsResponse)), "its owner doesn't find it any more");
  mustEqual("its own page", (await api.get(page(resting), distributorResponse)).address, resting);
  must(has(paying)(await api.get(search(`q=${paying}`), distributorsResponse)), "the other distributor of this owner has gone, too");
  evidence({ hidden: resting });
}

/** API11 */
async function countRequests({ api: { url }, config: { appEnv }, webUrl, signal }: ApiWorld, { evidence }: Notes): Promise<void> {
  // These don't go through the client of the suite, which would wait before it is refused.
  const ask = async (path: string, question: Question = {}) => {
    const response = await fetch(`${url}${path}`, { ...question, headers: { ...question.headers, origin: webUrl }, signal });
    const text = await response.text();
    if (response.status !== 429) return null;
    mustEqual("the code of the refusal", errorResponse.parse(JSON.parse(text)).error.code, "RATE_LIMITED");
    const wait = Number(response.headers.get("retry-after"));
    must(Number.isInteger(wait) && wait >= 1 && wait <= 60, `Retry-After is ${response.headers.get("retry-after") ?? "missing"}`);
    must(response.headers.get("access-control-allow-origin") !== null, "a website can't read the refusal");
    return wait;
  };
  /** Returns how many requests went through before the first refusal, and how long to wait then. */
  const spend = async (limit: number, send: () => Promise<number | null>) => {
    const allowed = await Promise.all(Array.from({ length: limit }, send));
    mustEqual(`the refusals among the first ${limit} requests`, allowed.filter((wait) => wait !== null), []);
    for (let sent = limit; sent < MOST_REPLICAS * limit; sent++) {
      const wait = await send();
      if (wait !== null) return { allowed: sent, wait };
    }
    throw new Error(`nobody refused ${MOST_REPLICAS * limit} requests within a minute`);
  };
  await pause(WINDOW_MS, signal);
  signal.throwIfAborted();
  const reads = await spend(READS, () => ask("/v1/config"));
  mustEqual("the answer to a monitor that asks for the health", (await fetch(`${url}/healthz`, { signal })).status, 200);
  // Both are counted separately. This body is refused before anything happens with it.
  const writes = appEnv === "production" ? null : await spend(WRITES, () => ask("/v1/policies", postOf({})));
  await pause(1_000 * Math.max(reads.wait, writes?.wait ?? 0), signal);
  signal.throwIfAborted();
  mustEqual("the answer after the wait", await ask("/v1/config"), null);
  evidence({ readsPerMinute: reads.allowed, writesPerMinute: writes?.allowed });
}

export const WRITES_AND_LIMITS: readonly ApiScenario[] = [
  { id: "API8", title: "Refuse rules that can't be read or followed", environments: TEST_NETWORKS, run: refuseRules },
  { id: "API9", title: "Take the signature of the owner, once and in time", environments: TEST_NETWORKS, run: acceptOwners },
  { id: "API10", title: "Leave a hidden distributor out of the directory, and keep its page", environments: TEST_NETWORKS, run: hideFromDirectory },
  { id: "API11", title: "Count the requests of an address and say when to come back", environments: EVERYWHERE, isAlone: true, run: countRequests },
];
