// What an owner can change with a signature instead of a transaction: the texts of the profile, and
// the order to propose a stopped period again. See docs/07 for what the API accepts.
import type { Address } from "@azara/protocol";
import { SIGNATURE_TYPES, signatureDomain } from "@azara/protocol/api";
import { settings } from "@/lib/config.ts";
import { countText } from "@/lib/format.ts";
import { readServerTime } from "@/lib/server-time.ts";

export type Profile = { name: string; description: string; website: string };
export const LONGEST = { name: 40, description: 280, website: 200 } as const;

export type ProfileReading = {
  /** Exactly what gets signed, and what the page shows afterwards. */
  value: Profile;
  problems: Partial<Record<keyof Profile, string>>;
};

export function readProfile(entries: Profile): ProfileReading {
  const [name, description] = [oneLine(entries.name), oneLine(entries.description)];
  const { website, problem } = readWebsite(entries.website.trim());
  const problems: ProfileReading["problems"] = {};
  if (name === "") problems.name = "Enter a name.";
  else if (name.length > LONGEST.name) problems.name = tooLong("name", name);
  if (description.length > LONGEST.description) problems.description = tooLong("description", description);
  if (problem !== null) problems.website = problem;
  return { value: { name, description, website }, problems };
}

/** The API shows both texts as one line and drops characters that nobody can see. What is signed is what is shown. */
const oneLine = (text: string) => {
  const spaces = /\s+/g;
  return text.replace(spaces, " ").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cs}]/gu, "").replace(spaces, " ").trim();
};

const tooLong = (field: keyof typeof LONGEST, text: string) =>
  `Use at most ${countText(LONGEST[field])} characters. This ${field} has ${countText(text.length)}.`;

function readWebsite(typed: string): { website: string; problem: string | null } {
  if (typed === "") return { website: "", problem: null };
  const text = /^[a-z][a-z\d+.-]*:/i.test(typed) ? typed : `https://${typed}`;
  const refuse = (problem: string) => ({ website: typed, problem });
  if (!URL.canParse(text)) return refuse("This isn't the address of a website.");
  const { protocol, hostname, username, password, href } = new URL(text);
  if (protocol !== "https:") return refuse("Use an address that starts with https://.");
  if (!hostname.includes(".")) return refuse("This isn't the address of a website.");
  if (username !== "" || password !== "") return refuse("Leave the user name out of the address.");
  return href.length > LONGEST.website ? refuse(tooLong("website", href)) : { website: href, problem: null };
}

/**
 * The API takes ten minutes at most, by the clock of its server. The clock of this device can be wrong by more than
 * that, and so can the time on the chain. So the page needs a `ServerClock`.
 */
export const newDeadline = () => readServerTime() + 300;

const signedFor = (distributor: Address) => ({ domain: signatureDomain(settings.chainId, distributor) });

/** `nonce` is the `profileNonce` of the distributor, so each signature counts once. */
export function profileMessage(distributor: Address, profile: Profile, nonce: string, deadline: number) {
  return {
    ...signedFor(distributor), types: { Profile: SIGNATURE_TYPES.Profile }, primaryType: "Profile",
    message: { ...profile, nonce: BigInt(nonce), deadline: BigInt(deadline) },
  } as const;
}

/** `epochId` is the epoch that the owner stopped. */
export function retryMessage(distributor: Address, { periodStart, epochId }: { periodStart: number; epochId: number }, deadline: number) {
  return {
    ...signedFor(distributor), types: { Retry: SIGNATURE_TYPES.Retry }, primaryType: "Retry",
    message: { periodStart: BigInt(periodStart), nonce: BigInt(epochId), deadline: BigInt(deadline) },
  } as const;
}
