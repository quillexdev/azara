import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { createApi, createBudget } from "./api.ts";

const { signal } = new AbortController();
const pet = z.object({ name: z.string() });
let close = () => undefined as unknown;
afterEach(() => close());

/** Answers one request after the other. The last answer stays. */
async function serve(...answers: ((request: IncomingMessage, response: ServerResponse) => void)[]) {
  let count = 0;
  const server = createServer((request, response) => {
    const answer = answers[Math.min(count, answers.length - 1)];
    count += 1;
    answer?.(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  close = () => {
    server.closeAllConnections();
    return server.close();
  };
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { api: createApi({ url, pollMs: 5, signal }), asked: () => count };
}

const say = (body: unknown, status = 200, headers = {}) => (_: IncomingMessage, response: ServerResponse) => {
  response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
};
const refuse = (status: number, code: string) => say({ error: { code, message: "No.", requestId: "r1" } }, status);

it("reads what the schema describes, and nothing else", async () => {
  const { api } = await serve(say({ name: "Rex" }), say({ name: "Rex", secret: 1 }), say({ name: 7 }));
  expect(await api.get("/pet", pet)).toEqual({ name: "Rex" });
  await expect(api.get("/pet", pet)).rejects.toThrow("the answer to GET /pet is { name: 'Rex', secret: 1 }, not { name: 'Rex' }");
  await expect(api.get("/pet", pet)).rejects.toThrow("name");
});

it("says how it was refused", async () => {
  const { api } = await serve(refuse(404, "NOT_FOUND"));
  await expect(api.get("/pet", pet)).rejects.toMatchObject({ status: 404, code: "NOT_FOUND", message: "GET /pet answered with 404 NOT_FOUND: No." });
  expect((await api.request("/pet")).status).toBe(404);
});

it("waits as long as it is told, also before it writes", async () => {
  const { api, asked } = await serve(say({}, 429, { "retry-after": "0" }), say({ name: "Rex" }));
  expect(await api.post("/pet", { name: "Rex" }, pet)).toEqual({ name: "Rex" });
  expect(asked()).toBe(2);
});

it("reads again after a broken connection, but never writes twice", async () => {
  const hangUp = (request: IncomingMessage) => void request.socket.destroy();
  const reading = await serve(hangUp, say({ name: "Rex" }));
  expect(await reading.api.get("/pet", pet)).toEqual({ name: "Rex" });
  close();
  const writing = await serve(hangUp, say({ name: "Rex" }));
  await expect(writing.api.post("/pet", {}, pet)).rejects.toThrow();
  expect(writing.asked()).toBe(1);
}, 10_000);

it("asks until it finds what it looks for, and says what it saw when it never does", async () => {
  const { api } = await serve(refuse(404, "NOT_FOUND"), say({ name: "Tom" }), say({ name: "Rex" }));
  expect(await api.until("/pet", pet, "it is Rex", ({ name }) => name === "Rex" && name.length)).toBe(3);
  await expect(api.until("/pet", pet, "it is Tom", ({ name }) => name === "Tom", 0.05)).rejects.toThrow(
    'the API never showed that it is Tom. GET /pet: {"name":"Rex"}',
  );
});

it("lets only so many pass in one stretch of time", async () => {
  const pass = createBudget(3, 100, signal);
  const startedAt = performance.now();
  const times = await Promise.all(Array.from({ length: 7 }, async () => {
    await pass();
    return performance.now() - startedAt;
  }));
  expect(times.map((time) => Math.floor((time + 2) / 100))).toEqual([0, 0, 0, 1, 1, 1, 2]);
  const stopped = createBudget(1, 60_000, AbortSignal.timeout(20));
  await stopped();
  await expect(stopped()).rejects.toThrow();
});

it("waits for more room when somebody else has used it", async () => {
  const others = [performance.now(), performance.now()];
  const pass = createBudget(4, 100, signal, others);
  await pass(2);
  const [startedAt] = others;
  expect(performance.now() - (startedAt ?? 0)).toBeLessThan(90);
  await pass(2);
  expect(performance.now() - (startedAt ?? 0)).toBeGreaterThanOrEqual(99);
  expect(others).toHaveLength(3);
});

it("leaves room for a browser at the same address", async () => {
  const { api, asked } = await serve(say({ name: "Rex" }));
  const waiting = AbortSignal.timeout(300);
  const strict = createApi({ url: api.url, pollMs: 5, signal: waiting });
  for (let sent = 0; sent < 93; sent++) strict.countRead();
  await strict.get("/pet", pet);
  expect(asked()).toBe(1);
  await expect(strict.makeRoom(8)).rejects.toThrow();
});
