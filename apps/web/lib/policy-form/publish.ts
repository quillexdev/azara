// Rules have to be public before a contract can point to them.
import { hashPolicy, parsePolicy } from "@azara/protocol";
import type { Hex, Policy } from "@azara/protocol";
import { api } from "@/lib/api.ts";
import { ApiError, POLICY_FILE_TEXT, STILL_READING, WALLET_TEXT, WalletError } from "@/lib/errors.ts";

/** How often to ask again by itself. The API needs up to 45 seconds each time, and longer for an old token. */
export const REPEATS = 3;
export const PAUSE_MS = 3_000;

/** The API answers 503 for a token while it goes on reading its history. */
export const isStillReading = (error: unknown) => error instanceof ApiError && error.code === "UPSTREAM_UNAVAILABLE";

/**
 * Uploads the rules and returns their hash. The contract gets nothing but this hash, so it is
 * computed here, and the server has to come to the same one.
 */
export async function publishPolicy(policy: Policy, upload: typeof api.createPolicy = api.createPolicy): Promise<Hex> {
  const expected = hashPolicy(policy);
  for (let repeats = 0; ; repeats++) {
    try {
      const { policyHash } = await upload(policy);
      if (policyHash === expected) return expected;
      throw new WalletError({ text: WALLET_TEXT.otherRules });
    } catch (error) {
      if (!isStillReading(error)) throw error;
      if (repeats === REPEATS) throw new WalletError({ text: STILL_READING }, null, { cause: error });
    }
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
  }
}

/** The longest list of recipients needs less than half of this, also with a line for every value. */
export const MOST_FILE_BYTES = 200_000;

/** Reads the rules behind this hash from a file. A contract accepts no others. */
export async function readPolicyFile(file: Blob, hash: Hex): Promise<Policy> {
  let policy: Policy;
  try {
    if (file.size > MOST_FILE_BYTES) throw new Error(`${file.size} bytes`);
    policy = parsePolicy(JSON.parse(await file.text()));
  } catch (error) {
    throw new WalletError({ text: POLICY_FILE_TEXT.notRules }, null, { cause: error });
  }
  if (hashPolicy(policy) !== hash) throw new WalletError({ text: POLICY_FILE_TEXT.otherRules });
  return policy;
}
