// Every endpoint of the API as a typed call, for the server and for the browser. What comes back
// has passed the schemas of @azara/protocol/api, or the call fails with an ApiError. See docs/07.
//
//   const epoch = await api.epoch(distributor, 7, { revalidate: 10 });   // server, cached 10 s
//   const status = await api.status({ signal });                          // browser, can be cancelled
import { hashPolicy } from "@azara/protocol";
import type { Address, Hex, Policy } from "@azara/protocol";
import {
  acceptedResponse, accountPayoutsResponse, configResponse, distributorResponse, distributorsResponse, epochResponse,
  epochsResponse, errorResponse, fundingsResponse, launchResponse, payoutsResponse, policyCreatedResponse,
  preflightResponse, proofResponse, statsResponse, statusResponse,
} from "@azara/protocol/api";
import type { PayoutStatus, ProfileRequest, RetryRequest } from "@azara/protocol/api";
import type { z } from "zod";
import { settings } from "./config.ts";
import { ApiError } from "./errors.ts";

export type CallOptions = {
  /** Cancels the request. The call then fails with the reason of the signal, not with an ApiError. */
  signal?: AbortSignal | undefined;
  /** Only on the server: how many seconds Next may reuse the answer. Without it, every render asks again. */
  revalidate?: number;
};

type Page = { cursor?: string | undefined; limit?: number | undefined };

const policyResponse = distributorResponse.shape.policy.unwrap();
const TIMEOUT_MS = 8_000;
/** A ledger can be large, so what counts is that bytes keep arriving. */
const STALL_MS = 20_000;

export function createApi(baseUrl: string) {
  const root = `${baseUrl}/v1`;

  async function call<T>(schema: z.ZodType<T>, path: string, options: CallOptions = {}, body?: unknown): Promise<T> {
    const { signal, revalidate } = options;
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const init: RequestInit = {
      signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
      ...(revalidate === undefined ? {} : { next: { revalidate } }),
      ...(body === undefined
        ? {}
        : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    };
    const [response, text] = await fetch(`${root}${path}`, init)
      .then(async (answer) => [answer, await answer.text()] as const)
      .catch((error: unknown) => {
        signal?.throwIfAborted();
        throw new ApiError("UNREACHABLE", `no answer from ${path}`, {}, { cause: error });
      });
    if (!response.ok) throw readError(response, text, path);
    const parsed = schema.safeParse(readJson(text));
    if (!parsed.success) {
      throw new ApiError("BAD_ANSWER", `${path} answered in an unknown shape`, {}, { cause: parsed.error });
    }
    return parsed.data;
  }

  const get = <T>(schema: z.ZodType<T>, path: string, options?: CallOptions) => call(schema, path, options);
  const epochPath = (distributor: Address, id: number) => `/distributors/${distributor}/epochs/${id}`;

  return {
    config: (options?: CallOptions) => get(configResponse, "/config", options),
    stats: (options?: CallOptions) => get(statsResponse, "/stats", options),
    status: (options?: CallOptions) => get(statusResponse, "/status", options),
    /** Fails with NOT_FOUND in production. */
    launch: (options?: CallOptions) => get(launchResponse, "/launch", options),

    distributors: (
      query: Page & { sort?: "recent" | "claimed"; asset?: Address | undefined; q?: string | undefined } = {},
      options?: CallOptions,
    ) => get(distributorsResponse, withQuery("/distributors", query), options),
    distributor: (address: Address, options?: CallOptions) =>
      get(distributorResponse, `/distributors/${address}`, options),
    fundings: (address: Address, page: Page = {}, options?: CallOptions) =>
      get(fundingsResponse, withQuery(`/distributors/${address}/fundings`, page), options),

    epochs: (address: Address, page: Page = {}, options?: CallOptions) =>
      get(epochsResponse, withQuery(`/distributors/${address}/epochs`, page), options),
    epoch: (address: Address, id: number, options?: CallOptions) => get(epochResponse, epochPath(address, id), options),
    /** Largest payout first. `account` narrows it down to one address. */
    payouts: (
      address: Address,
      id: number,
      query: Page & { account?: Address | undefined } = {},
      options?: CallOptions,
    ) => get(payoutsResponse, withQuery(`${epochPath(address, id)}/payouts`, query), options),
    proof: (address: Address, id: number, account: Address, options?: CallOptions) =>
      get(proofResponse, `${epochPath(address, id)}/proof/${account}`, options),

    accountPayouts: (
      account: Address,
      query: Page & { status?: PayoutStatus | undefined } = {},
      options?: CallOptions,
    ) => get(accountPayoutsResponse, withQuery(`/accounts/${account}/payouts`, query), options),

    /** The rules behind a hash. Nobody has to trust the server here, because the hash is checked. */
    policy: async (hash: Hex, options?: CallOptions): Promise<Policy> => {
      const policy = await get(policyResponse, `/policies/${hash}`, options);
      if (hashPolicy(policy) !== hash) throw new ApiError("BAD_ANSWER", `the policy doesn't match ${hash}`);
      return policy;
    },
    /** Can take a few seconds the first time, because the server reads the token's history. */
    preflight: (token: Address, options?: CallOptions) =>
      get(preflightResponse, `/tokens/${token}/preflight`, options),

    /** Where a person can download the ledger. */
    ledgerUrl: (dataHash: Hex) => `${root}/ledgers/${dataHash}`,
    ledger: (dataHash: Hex, options?: DownloadOptions) => download(`${root}/ledgers/${dataHash}`, options),

    createPolicy: (policy: Policy, options?: CallOptions) =>
      call(policyCreatedResponse, "/policies", options, policy),
    saveProfile: (distributor: Address, profile: ProfileRequest, options?: CallOptions) =>
      call(acceptedResponse, `/distributors/${distributor}/profile`, options, profile),
    retryEpoch: (distributor: Address, request: RetryRequest, options?: CallOptions) =>
      call(acceptedResponse, `/distributors/${distributor}/retry`, options, request),
  };
}

export type Api = ReturnType<typeof createApi>;

export const api = createApi(settings.apiUrl);

// ------------------------------------------------------------ helpers

function withQuery(path: string, query: Record<string, string | number | undefined>): string {
  const given = Object.entries(query).filter(([, value]) => value !== undefined && value !== "");
  if (given.length === 0) return path;
  return `${path}?${new URLSearchParams(given.map(([name, value]) => [name, String(value)])).toString()}`;
}

function readJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined; // no schema accepts this, so the caller reports a bad answer
  }
}

function readError(response: Response, text: string, path: string): ApiError {
  const parsed = errorResponse.safeParse(readJson(text));
  // Not from the API itself, for example a page that the hosting shows while a service restarts.
  if (!parsed.success) {
    return new ApiError(response.status >= 500 ? "UNREACHABLE" : "BAD_ANSWER", `${path} answered ${response.status}`);
  }
  const { code, message, reason, requestId } = parsed.data.error;
  const seconds = Number(response.headers.get("retry-after") ?? Number.NaN);
  return new ApiError(code, message, { reason, requestId, retryAfter: seconds > 0 ? seconds : undefined });
}

export type DownloadOptions = {
  signal?: AbortSignal | undefined;
  /** How many bytes have arrived, after unpacking. */
  onProgress?: (received: number) => void;
};

async function download(url: string, { signal, onProgress }: DownloadOptions = {}): Promise<Uint8Array> {
  const stalled = new AbortController();
  const giveUp = () => {
    stalled.abort();
  };
  let timer = setTimeout(giveUp, STALL_MS);
  try {
    const response = await fetch(url, {
      signal: signal === undefined ? stalled.signal : AbortSignal.any([signal, stalled.signal]),
    });
    if (!response.ok) throw readError(response, await response.text(), "/ledgers");
    const chunks: Uint8Array[] = [];
    let received = 0;
    const reader = response.body?.getReader();
    for (let part = await reader?.read(); part?.value !== undefined; part = await reader?.read()) {
      clearTimeout(timer);
      timer = setTimeout(giveUp, STALL_MS);
      chunks.push(part.value);
      received += part.value.length;
      onProgress?.(received);
    }
    return concat(chunks, received);
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof ApiError) throw error;
    throw new ApiError("UNREACHABLE", "the ledger didn't arrive", {}, { cause: error });
  } finally {
    clearTimeout(timer);
  }
}

function concat(chunks: readonly Uint8Array[], size: number): Uint8Array {
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return all;
}
