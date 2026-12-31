// Which epoch somebody means. See docs/08 section 7.
import type { Address } from "@azara/protocol";
import { readAddress } from "../address.ts";

export type EpochRef = { distributor: Address; id: number };

export type TargetReading = { epoch: EpochRef; problem: null } | { epoch: null; problem: string };

const refuse = (problem: string): TargetReading => ({ epoch: null, problem });

/** The number of an epoch as it stands in a link. Longer ones don't fit into the database of the API. */
export function readEpochId(text: string): number | null {
  return /^[1-9]\d{0,8}$/.test(text) ? Number(text) : null;
}

/** An address on its own, not the start of a longer hash. */
const ADDRESS = /(?<![0-9a-z])0x[0-9a-f]{40}(?![0-9a-z])/i;
/** What may stand between the address and the ID: nothing but signs, or the way to an epoch in a link. */
const ID_AFTER = /^(?:\/epochs\/|[\s,;:/#]*(?:epoch\s*)?#?)(\d+)(?![0-9a-z])/i;

/** Takes the link of an epoch, on whatever site it is, or an address followed by an ID. */
export function readTarget(text: string): TargetReading {
  if (text.trim() === "") return refuse("Paste the link of an epoch, or choose a ledger file.");
  const found = ADDRESS.exec(text);
  if (found === null) return refuse("There is no address in this. Paste the link of an epoch, or an address and the number of the epoch.");
  const { address, problem } = readAddress(found[0]);
  if (address === null) return refuse(problem);
  const id = readEpochId(ID_AFTER.exec(text.slice(found.index + found[0].length))?.[1] ?? "");
  if (id === null) return refuse("Add the number of the epoch after the address, for example 6.");
  return { epoch: { distributor: address, id }, problem: null };
}
