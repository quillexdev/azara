import { api } from "../api.ts";
import { ApiError } from "../errors.ts";
import { factsOf } from "./facts.ts";
import type { Facts } from "./run.ts";
import type { EpochRef } from "./target.ts";

/** What Azara's API knows about an epoch that somebody named. Where it is silent, only words are missing. */
export async function askApi({ distributor, id }: EpochRef, signal: AbortSignal): Promise<Facts | null> {
  try {
    return factsOf(await api.epoch(distributor, id, { signal }));
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ApiError) return null;
    throw error;
  }
}
