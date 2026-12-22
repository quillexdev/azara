// Azara's API as anybody sees it from outside. It counts requests per address, and every scenario
// has the same one, so this client counts them too and waits before it would be refused.
import { errorResponse } from "@azara/protocol/api";
import { pause } from "@azara/shared";
import type { z } from "zod";
import { mustEqual } from "./check.ts";

const WINDOW_MS = 60_000;
/** The API allows 120 and 10 per minute. A few stay free for a browser at the same address. */
const READS = 100;
const WRITES = 9;
/** The first look at a token may take the API 45 seconds. */
const TIMEOUT_MS = 60_000;
const ATTEMPTS = 4;
const PATIENCE_SECONDS = 120;

export type Api = ReturnType<typeof createApi>;
export type Question = { method?: string; headers?: Record<string, string>; body?: string };

/** An answer that is not the wanted one. */
export class Refused extends Error {
  readonly status: number;
  /** Null when the answer doesn't have the shape that the API promises for errors. */
  readonly code: string | null;

  constructor(what: string, status: number, code: string | null, message: string) {
    super(`${what} answered with ${status}${code === null ? "" : ` ${code}`}: ${message}`);
    this.status = status;
    this.code = code;
  }
}

/**
 * Lets `limit` callers pass in any stretch of `windowMs`, in the order in which they came. One that
 * wants more room waits until so many could pass. `passed` holds the times of all of them, and
 * whoever adds one counts somebody else who didn't ask.
 */
export function createBudget(limit: number, windowMs: number, signal: AbortSignal, passed: number[] = []): (room?: number) => Promise<void> {
  let last: Promise<unknown> = Promise.resolve();
  const wait = async (room: number) => {
    for (;;) {
      signal.throwIfAborted();
      const [oldest] = passed;
      if (oldest === undefined || passed.length + room <= limit) break;
      const left = oldest + windowMs - performance.now();
      if (left <= 0) passed.shift();
      else await pause(left, signal);
    }
    passed.push(performance.now());
  };
  return (room = 1) => {
    const turn = last.then(() => wait(room));
    last = turn.catch(() => undefined);
    return turn;
  };
}

/** `pollMs` is the pause between two looks at the same thing. */
export function createApi({ url, pollMs, signal }: { url: string; pollMs: number; signal: AbortSignal }) {
  const reads: number[] = [];
  const mayRead = createBudget(READS, WINDOW_MS, signal, reads);
  const mayWrite = createBudget(WRITES, WINDOW_MS, signal);

  /** Returns any answer of the API, whatever its status. A read goes out again while the API is away, and anything after a full minute. */
  const request = async (path: string, init: Question = {}): Promise<Response> => {
    const isWrite = init.method === "POST";
    for (let attempt = 1; ; attempt++) {
      await (isWrite ? mayWrite : mayRead)();
      const limit = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]);
      const response = await fetch(`${url}${path}`, { ...init, signal: limit }).catch((error: unknown) => {
        // Nobody knows whether a write has arrived.
        if (isWrite || attempt === ATTEMPTS || signal.aborted) throw error;
        return null;
      });
      const isBusy = response?.status === 429;
      const isAway = !isWrite && (response === null || [502, 503, 504].includes(response.status));
      if (response !== null && (attempt === ATTEMPTS || (!isBusy && !isAway))) return response;
      await response?.body?.cancel();
      await pause(isBusy ? 1_000 * Number(response.headers.get("retry-after") ?? 60) : attempt * 1_000, signal);
    }
  };

  /** Reads an answer that has to be a success and to have exactly this shape. */
  const readAnswer = async <Schema extends z.ZodType>(what: string, response: Response, schema: Schema): Promise<z.infer<Schema>> => {
    const text = await response.text();
    if (!response.ok) {
      const { data } = errorResponse.safeParse(parseJson(text));
      throw new Refused(what, response.status, data?.error.code ?? null, data?.error.message ?? text.slice(0, 200));
    }
    const body = parseJson(text);
    const answer = schema.parse(body);
    // The schemas leave out what they don't know. Nothing may be in an answer that is not described.
    mustEqual(`the answer to ${what}`, body, answer);
    return answer;
  };

  const get = async <Schema extends z.ZodType>(path: string, schema: Schema): Promise<z.infer<Schema>> =>
    readAnswer(`GET ${path}`, await request(path), schema);

  return {
    url,
    request,
    readAnswer,
    get,
    /** A browser has the same address as this client. Before it opens a page, the page's requests have to fit into the minute. */
    makeRoom: (requests: number): Promise<void> => mayRead(requests),
    /** Counts a request that a browser has sent. */
    countRead: (): void => void reads.push(performance.now()),
    /** Takes one of the writes of this minute, for something that a page is about to send. */
    bookWrite: (): Promise<void> => mayWrite(),
    /** Asks for something that must not work, and returns the code of the error. */
    refusal: async (path: string, init: Question = {}): Promise<string> => {
      const { status, ok, body } = await request(path, init).then(async (response) => ({
        status: response.status, ok: response.ok, body: parseJson(await response.text()),
      }));
      if (ok) throw new Error(`${init.method ?? "GET"} ${path} answered with ${status} instead of an error`);
      return errorResponse.parse(body).error.code;
    },
    post: async <Schema extends z.ZodType>(path: string, body: unknown, schema: Schema): Promise<z.infer<Schema>> =>
      readAnswer(`POST ${path}`, await request(path, postOf(body)), schema),

    /**
     * Asks again until `test` finds something. The indexer follows the chain a few seconds behind,
     * so what a transaction has changed shows a little later.
     */
    until: async <Schema extends z.ZodType, Found>(
      path: string, schema: Schema, what: string, test: (answer: z.infer<Schema>) => Found | false | null | undefined, seconds = PATIENCE_SECONDS,
    ): Promise<Found> => {
      const deadline = Date.now() + seconds * 1_000;
      for (;;) {
        let problem: string;
        try {
          const answer = await get(path, schema);
          const found = test(answer);
          if (found !== false && found !== null && found !== undefined) return found;
          problem = JSON.stringify(answer).slice(0, 600);
        } catch (error) {
          signal.throwIfAborted();
          if (!(error instanceof Refused)) throw error;
          problem = error.message;
        }
        if (Date.now() > deadline) throw new Error(`the API never showed that ${what}. GET ${path}: ${problem}`);
        await pause(pollMs, signal);
      }
    },
  };
}

export const postOf = (body: unknown): Question => ({
  body: JSON.stringify(body), headers: { "content-type": "application/json" }, method: "POST",
});

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text.slice(0, 200);
  }
}
