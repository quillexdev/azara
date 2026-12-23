import { once } from "node:events";
import { connect } from "node:net";
import type { Socket } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { freePort } from "@azara/chain/testing/ports";
import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import { startServer } from "./server.ts";
import type { WebServer } from "./server.ts";

const STALLED_AFTER_MS = 1_000;

let server: WebServer;
const clients: Socket[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) client.destroy();
  await server.close();
});

/** Asks for a download that never ends. `onGone` is called when the server gives it up. */
async function download(onGone: () => void): Promise<Socket> {
  const port = await freePort();
  server = await startServer(port, STALLED_AFTER_MS);
  const app = new Hono();
  app.get("/", (c) => c.body(new ReadableStream({
    pull: (controller) => { controller.enqueue(new Uint8Array(65_536)); },
    cancel: onGone,
  }, { highWaterMark: 0 })));
  server.serve(app);
  const client = connect(port, "127.0.0.1").on("error", () => undefined);
  clients.push(client);
  client.pause().write("GET / HTTP/1.1\r\nHost: azara\r\n\r\n");
  return client;
}

it("gives up a download that nobody goes on reading", async () => {
  const onGone = vi.fn();
  await download(onGone);
  await vi.waitFor(() => { expect(onGone).toHaveBeenCalledOnce(); }, { timeout: 10_000, interval: 100 });
});

it("waits for a client that reads slowly", async () => {
  const onGone = vi.fn();
  const client = await download(onGone);
  let bytes = 0;
  const until = Date.now() + 3 * STALLED_AFTER_MS;
  while (Date.now() < until) {
    if (client.readableLength === 0) await once(client, "readable");
    bytes += (client.read() as Buffer | null)?.length ?? 0;
    await sleep(STALLED_AFTER_MS / 10);
  }
  expect(bytes).toBeGreaterThan(1_000_000);
  expect(onGone).not.toHaveBeenCalled();
});
