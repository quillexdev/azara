// Loads what the images of links show. An image never fails: what can't be loaded is left out, and
// without anything it shows the promise of the home page.
import "server-only";
import type { Address } from "@azara/protocol";
import { branchOf, DRAWN_PAYOUTS } from "@/components/branch/branch.ts";
import type { Branch } from "@/components/branch/branch.ts";
import { api } from "@/lib/api.ts";
import type { CallOptions } from "@/lib/api.ts";
import { firstAnswer } from "@/lib/first-answer.ts";
import { distributorCard, epochCard, PROMISE } from "./cards.ts";
import type { Card } from "./cards.ts";

/** Nobody waits for an image, except for the server that asks for it once and then keeps it for days. */
const OPTIONS = { revalidate: 60, patienceMs: 6_000 };
const OPENED = ["open", "ended", "closed"];

export type Picture = Card & { branch: Branch | null };

export const NOTHING: Picture = { ...PROMISE, branch: null };

export async function distributorPicture(address: Address): Promise<Picture> {
  const [{ data: distributor }, { data: branch }] = await Promise.all([
    firstAnswer((options) => api.distributor(address, options), OPTIONS),
    firstAnswer((options) => latestBranch(address, options), OPTIONS),
  ]);
  return distributor === null ? NOTHING : { ...distributorCard(distributor), branch };
}

export async function epochPicture(address: Address, id: number): Promise<Picture> {
  const { data } = await firstAnswer((options) => loadEpoch(address, id, options), OPTIONS);
  if (data === null) return NOTHING;
  const [epoch, payouts] = data;
  return { ...epochCard(epoch), branch: branchOf(epoch, payouts.items) };
}

/** Of the last epoch that opened. The list begins with the newest one. */
async function latestBranch(address: Address, options: CallOptions): Promise<Branch | null> {
  const { items } = await api.epochs(address, {}, options);
  const latest = items.find(({ status }) => OPENED.includes(status));
  if (latest === undefined) return null;
  const [epoch, payouts] = await loadEpoch(address, latest.id, options);
  return branchOf(epoch, payouts.items);
}

function loadEpoch(address: Address, id: number, options: CallOptions) {
  return Promise.all([api.epoch(address, id, options), api.payouts(address, id, { limit: DRAWN_PAYOUTS }, options)]);
}
