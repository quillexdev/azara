// Every endpoint of the API as a typed call, for the server and for the browser. What comes back
// has passed the schemas of @azara/protocol/api, or the call fails with an ApiError. See docs/07.
//
//   const epoch = await api.epoch(distributor, 7, { revalidate: 10 });   // server, cached 10 s
//   const status = await api.status({ signal });                          // browser, can be cancelled
import { hashPolicy } from "@azara/protocol";
import type { Address, Hex, Policy } from "@azara/protocol";
import {
  acceptedResponse, accountPayoutsResponse, configResponse, distributorResponse, distributorsResponse, epochResponse,
  epochsResponse, errorResponse, fundingsResponse, payoutsResponse, policyCreatedResponse, preflightResponse,
  proofResponse, statsResponse, statusResponse,
} from "@azara/protocol/api";
import type { PayoutStatus, ProfileRequest, RetryRequest } from "@azara/protocol/api";
import { z } from "zod";
import { settings } from "./config.ts";
import { ApiError } from "./errors.ts";

export type CallOptions = {
  /** Cancels the request. The call then fails with the reason of the signal, not with an ApiError. */
  signal?: AbortSignal | undefined;
  /** Only on the server: for how many seconds Next may reuse an answer. Without it, every render asks again. */
  revalidate?: number;
  /** Only in the browser: asks the API itself, because an answer that the browser kept doesn't show a change of the visitor yet. */
  cache?: "no-store";
};

type Page = { cursor?: string | undefined; limit?: number | undefined };

const policyResponse = distributorResponse.shape.policy.unwrap();
/** What a list of all endpoints needs of the OpenAPI document. */
const openapiResponse = z.object({
  paths: z.record(z.string(), z.record(z.string(), z.object({ summary: z.string(), tags: z.array(z.string()) }))),
});

const TIMEOUT_MS = 8_000;
/** The API reads a day of transfers before it answers for a new token, and says that this takes up to 45 seconds. */
const PREFLIGHT_TIMEOUT_MS = 50_000;
/** A ledger can be large, so what counts is that bytes keep arriving. */
const STALL_MS = 20_000;

export function createApi(baseUrl: string) {
  const root = `${baseUrl}/v1`;

  type Call = CallOptions & { body?: unknown; timeoutMs?: number };

  async function call<T>(schema: z.ZodType<T>, path: string, options: Call = {}): Promise<T> {
    const { signal, revalidate, cache, body, timeoutMs = TIMEOUT_MS } = options;
    const timeout = AbortSignal.timeout(timeoutMs);
    const isServer = typeof window === "undefined";
    const init: RequestInit = {
      signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
      headers: {
        ...(isServer ? asSite() : {}),
        ...(isServer && revalidate !== undefined ? timeWindow(revalidate) : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(isServer && revalidate !== undefined ? { next: { revalidate } } : {}),
      ...(cache === undefined ? {} : { cache }),
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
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

  const epochPath = (distributor: Address, id: number) => `/distributors/${distributor}/epochs/${id}`;

  return {
    config: (options?: CallOptions) => call(configResponse, "/config", options),
    stats: (options?: CallOptions) => call(statsResponse, "/stats", options),
    status: (options?: CallOptions) => call(statusResponse, "/status", options),
    /**
     * Production has no launch, and none of its scripts may name the test network. Next replaces the
     * variable while it builds and leaves out a branch that nothing can reach, and the schema with it.
     */
    launch: async (options?: CallOptions) => {
      if (process.env.NEXT_PUBLIC_APP_ENV !== "production") {
        const { launchResponse } = await import("@azara/protocol/launch");
        return call(launchResponse, "/launch", options);
      }
      throw new ApiError("NOT_FOUND", "production has no launch page");
    },

    /** The directory. With an `owner` also what it leaves out, such as distributors of an asset that Azara didn't check. */
    distributors: (
      query: Page & {
        sort?: "recent" | "claimed";
        asset?: Address | undefined;
        owner?: Address | undefined;
        q?: string | undefined;
      } = {},
      options?: CallOptions,
    ) => call(distributorsResponse, withQuery("/distributors", query), options),
    distributor: (address: Address, options?: CallOptions) =>
      call(distributorResponse, `/distributors/${address}`, options),
    fundings: (address: Address, page: Page = {}, options?: CallOptions) =>
      call(fundingsResponse, withQuery(`/distributors/${address}/fundings`, page), options),

    epochs: (address: Address, page: Page = {}, options?: CallOptions) =>
      call(epochsResponse, withQuery(`/distributors/${address}/epochs`, page), options),
    epoch: (address: Address, id: number, options?: CallOptions) => call(epochResponse, epochPath(address, id), options),
    /** Largest payout first. `account` narrows it down to one address. */
    payouts: (
      address: Address,
      id: number,
      query: Page & { account?: Address | undefined } = {},
      options?: CallOptions,
    ) => call(payoutsResponse, withQuery(`${epochPath(address, id)}/payouts`, query), options),
    proof: (address: Address, id: number, account: Address, options?: CallOptions) =>
      call(proofResponse, `${epochPath(address, id)}/proof/${account}`, options),

    accountPayouts: (
      account: Address,
      query: Page & { status?: PayoutStatus | undefined } = {},
      options?: CallOptions,
    ) => call(accountPayoutsResponse, withQuery(`/accounts/${account}/payouts`, query), options),

    /** The rules behind a hash. Nobody has to trust the server here, because the hash is checked. */
    policy: async (hash: Hex, options?: CallOptions): Promise<Policy> => {
      const policy = await call(policyResponse, `/policies/${hash}`, options);
      if (hashPolicy(policy) !== hash) throw new ApiError("BAD_ANSWER", `the policy doesn't match ${hash}`);
      return policy;
    },
    /** Can take up to 45 seconds for a token that nobody has asked about, so a page has to say that it is working. */
    preflight: (token: Address, options?: CallOptions) =>
      call(preflightResponse, `/tokens/${token}/preflight`, { ...options, timeoutMs: PREFLIGHT_TIMEOUT_MS }),

    /** The addresses are for people who want to download the file. */
    ledgerUrl: (dataHash: Hex) => `${root}/ledgers/${dataHash}`,
    ledger: (dataHash: Hex, options?: DownloadOptions) => download(`${root}/ledgers/${dataHash}`, options),
    resultUrl: (dataHash: Hex) => `${root}/ledgers/${dataHash}/result`,
    result: (dataHash: Hex, options?: DownloadOptions) => download(`${root}/ledgers/${dataHash}/result`, options),
    openapiUrl: `${root}/openapi.json`,
    openapi: (options?: CallOptions) => call(openapiResponse, "/openapi.json", options),

    /** Checks the token once more when its last check is some minutes old, so it can take as long as `preflight`. */
    createPolicy: (policy: Policy, options?: CallOptions) =>
      call(policyCreatedResponse, "/policies", { ...options, body: policy, timeoutMs: PREFLIGHT_TIMEOUT_MS }),
    saveProfile: (distributor: Address, profile: ProfileRequest, options?: CallOptions) =>
      call(acceptedResponse, `/distributors/${distributor}/profile`, { ...options, body: profile }),
    retryEpoch: (distributor: Address, request: RetryRequest, options?: CallOptions) =>
      call(acceptedResponse, `/distributors/${distributor}/retry`, { ...options, body: request }),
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

/**
 * When an answer has become too old, Next hands it out once more and asks again afterwards. On a
 * quiet site it could be days old by then. So the time window becomes part of the key under which
 * Next keeps the answer, and nobody finds one from an earlier window.
 */
const timeWindow = (seconds: number) => ({ "x-time-window": String(Math.floor(Date.now() / 1_000 / seconds)) });

/**
 * The API allows each address a number of requests, and this server asks for all visitors from the
 * same few. The key gives it an allowance of its own. It never reaches the browser.
 */
function asSite(): Record<string, string> {
  const key = process.env.SITE_SERVER_KEY ?? "";
  return key === "" ? {} : { "x-azara-site": key };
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
    if (!response.ok) throw readError(response, await response.text(), url);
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
    throw new ApiError("UNREACHABLE", `${url} didn't arrive`, {}, { cause: error });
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
