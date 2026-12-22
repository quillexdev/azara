import "@/test/settings.ts";
import { hashPolicy } from "@azara/protocol";
import type { Policy } from "@azara/protocol";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createApi } from "./api.ts";
import { ApiError } from "./errors.ts";

const api = createApi("https://api.example");
const ACCOUNT = "0x52fa8a7bd1c4e0f1a2b3c4d5e6f708192a3b91c4";
const HASH = `0x${"ab".repeat(32)}` as const;
const page = { items: [], nextCursor: null, asOfBlock: "10", asOfTime: 1_767_225_600 };
const policy: Policy = {
  version: "azara-policy-1", mode: "fixed-split", chainId: "46630", asset: ACCOUNT, periodSeconds: "86400",
  minPool: "0", minAmount: "0", shares: [{ account: ACCOUNT, share: "1" }],
};

const json = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), init);

/** Stands in for the network and remembers what was asked. */
function answer(reply: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const fetch = vi.fn(async (url: string, init: RequestInit) => await reply(url, init));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

async function errorOf(call: Promise<unknown>): Promise<ApiError> {
  const error = await call.then(() => null, (reason: unknown) => reason);
  if (!(error instanceof ApiError)) throw new Error("expected an ApiError", { cause: error });
  return error;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("a call", () => {
  test("asks the right address and leaves out what isn't given", async () => {
    const fetch = answer(() => json(page));
    await api.distributors({ q: "a b&c", sort: "claimed", asset: undefined, cursor: "" });
    await api.payouts(ACCOUNT, 7, { limit: 48 });
    await api.accountPayouts(ACCOUNT);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "https://api.example/v1/distributors?q=a+b%26c&sort=claimed",
      `https://api.example/v1/distributors/${ACCOUNT}/epochs/7/payouts?limit=48`,
      `https://api.example/v1/accounts/${ACCOUNT}/payouts`,
    ]);
  });

  test("lets Next reuse an answer only when the caller says so", async () => {
    const fetch = answer(() => json(page));
    await api.epochs(ACCOUNT, {}, { revalidate: 10 });
    await api.epochs(ACCOUNT);
    expect(fetch.mock.calls.map(([, init]) => init.next)).toEqual([{ revalidate: 10 }, undefined]);
  });

  test("goes past the cache of the browser only when the caller says so", async () => {
    const fetch = answer(() => json(page));
    await api.epochs(ACCOUNT, {}, { cache: "no-store" });
    await api.epochs(ACCOUNT);
    expect(fetch.mock.calls.map(([, init]) => init.cache)).toEqual(["no-store", undefined]);
  });

  test("never reuses an answer from an earlier time window", async () => {
    const fetch = answer(() => json(page));
    for (const now of [100_000, 109_999, 110_000]) {
      vi.spyOn(Date, "now").mockReturnValue(now);
      await api.epochs(ACCOUNT, {}, { revalidate: 10 });
    }
    // Next keeps every answer under its address and its headers.
    const [first, second, third] = fetch.mock.calls.map(([, init]) => init.headers);
    expect(second).toEqual(first);
    expect(third).not.toEqual(first);
  });

  test("shows the key of the site only from the server", async () => {
    const fetch = answer(() => json(page));
    await api.epochs(ACCOUNT);
    vi.stubEnv("SITE_SERVER_KEY", "a key");
    await api.epochs(ACCOUNT);
    await api.epochs(ACCOUNT, {}, { revalidate: 10 });
    vi.stubGlobal("window", {});
    await api.epochs(ACCOUNT, {}, { revalidate: 10 });
    const headers = fetch.mock.calls.map(([, init]) => new Headers(init.headers).get("x-azara-site"));
    expect(headers).toEqual([null, "a key", "a key", null]);
  });

  test("sends requests that change something as JSON", async () => {
    const fetch = answer(() => json({ ok: true }));
    await api.retryEpoch(ACCOUNT, { periodStart: 1, nonce: "2", deadline: 3, signature: "0x04" });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe(`https://api.example/v1/distributors/${ACCOUNT}/retry`);
    expect(init).toMatchObject({ method: "POST", headers: { "content-type": "application/json" } });
    expect(init?.body).toBe('{"periodStart":1,"nonce":"2","deadline":3,"signature":"0x04"}');
  });
});

describe("a failure", () => {
  test("keeps the code, the reason and the reference of the API", async () => {
    answer(() =>
      json({ error: { code: "TOKEN_NOT_ELIGIBLE", message: "no", reason: "CAPACITY", requestId: "r1" } }, { status: 422 }),
    );
    const error = await errorOf(api.preflight(ACCOUNT));
    expect(error.code).toBe("TOKEN_NOT_ELIGIBLE");
    expect(error.details).toMatchObject({ reason: "CAPACITY", requestId: "r1" });
  });

  test("tells how long a rate limit lasts", async () => {
    answer(() =>
      json(
        { error: { code: "RATE_LIMITED", message: "slow down", requestId: "r2" } },
        { status: 429, headers: { "retry-after": "17" } },
      ),
    );
    expect((await errorOf(api.stats())).details.retryAfter).toBe(17);
  });

  test("of the hosting counts as unreachable, not as an answer", async () => {
    answer(() => new Response("<html>bad gateway</html>", { status: 502 }));
    expect((await errorOf(api.status())).code).toBe("UNREACHABLE");
  });

  test.each([
    ["not JSON", () => new Response("oops")],
    ["another shape", () => json({ ...page, items: [{ id: 1 }] })],
    ["an unknown error", () => json({ error: "no" }, { status: 404 })],
  ])("with %s is a bad answer and never a crash", async (_name, reply) => {
    answer(reply);
    expect((await errorOf(api.epochs(ACCOUNT))).code).toBe("BAD_ANSWER");
  });

  test("of the network is unreachable", async () => {
    answer(() => Promise.reject(new TypeError("failed to fetch")));
    expect((await errorOf(api.config())).code).toBe("UNREACHABLE");
  });
});

/** Never answers, but gives up when it is told to, as fetch does. */
function silence(_url: string, { signal }: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => {
      reject(signal.reason as Error);
    });
  });
}

test("a server that stays silent is given up on", async () => {
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort(new DOMException("late", "TimeoutError")));
  answer((_url, { signal }) => {
    signal?.throwIfAborted();
    return json(page);
  });
  expect((await errorOf(api.config())).code).toBe("UNREACHABLE");
});

test("whatever checks a token has far more time than any other call", async () => {
  const timeout = vi.spyOn(AbortSignal, "timeout");
  answer(() => json(page));
  await errorOf(api.preflight(ACCOUNT));
  await errorOf(api.createPolicy(policy));
  await api.epochs(ACCOUNT);
  expect(timeout.mock.calls).toEqual([[50_000], [50_000], [8_000]]);
});

test("a cancelled call fails with the reason of its caller", async () => {
  answer(silence);
  const controller = new AbortController();
  const call = api.config({ signal: controller.signal });
  controller.abort(new Error("left the page"));
  await expect(call).rejects.toThrow("left the page");
});

describe("a policy", () => {
  test("is accepted when it belongs to the hash", async () => {
    answer(() => json(policy));
    expect(await api.policy(hashPolicy(policy))).toEqual(policy);
  });

  test("is refused when the server sends other rules", async () => {
    answer(() => json({ ...policy, minPool: "1" }));
    expect((await errorOf(api.policy(hashPolicy(policy)))).code).toBe("BAD_ANSWER");
  });
});

describe("a ledger", () => {
  const body = (...parts: string[]) =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const part of parts) controller.enqueue(new TextEncoder().encode(part));
          controller.close();
        },
      }),
    );

  test("arrives in one piece and reports its progress", async () => {
    const fetch = answer(() => body("azara-", "ledger", ",1\n"));
    const seen: number[] = [];
    const bytes = await api.ledger(HASH, { onProgress: (received) => seen.push(received) });
    expect(new TextDecoder().decode(bytes)).toBe("azara-ledger,1\n");
    expect(seen).toEqual([6, 12, 15]);
    expect(fetch.mock.calls[0]?.[0]).toBe(api.ledgerUrl(HASH));
  });

  test("that Azara doesn't have is named as such", async () => {
    answer(() => json({ error: { code: "LEDGER_NOT_FOUND", message: "no", requestId: "r" } }, { status: 404 }));
    expect((await errorOf(api.ledger(HASH))).code).toBe("LEDGER_NOT_FOUND");
  });

  test("that stops arriving is given up on", async () => {
    vi.useFakeTimers();
    answer(silence);
    const error = errorOf(api.ledger(HASH));
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await error).code).toBe("UNREACHABLE");
  });

  test("can be cancelled", async () => {
    answer(silence);
    const controller = new AbortController();
    const download = api.ledger(HASH, { signal: controller.signal });
    controller.abort(new Error("closed"));
    await expect(download).rejects.toThrow("closed");
  });
});
