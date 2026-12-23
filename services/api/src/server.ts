// The port in front of the app.
import type { Server } from "node:http";
import { createAdaptorServer } from "@hono/node-server";
import { Hono } from "hono";

/** Longer than the 60 seconds after which Railway's proxy drops an idle connection, so that it is never this side that hangs up on a request. */
const KEEP_ALIVE_MS = 65_000;
/** A slower request is not a person. */
const RECEIVE_WITHIN_MS = 30_000;
/** Whoever takes nothing for this long is gone, and may not keep a download in memory. The check of a token says nothing for up to 45 seconds. */
const STALLED_AFTER_MS = 60_000;
/** Downloads may finish. The frame ends the process after 25 seconds. */
const FINISH_WITHIN_MS = 20_000;

type Handler = { fetch: (request: Request, bindings: object) => Response | Promise<Response> };

export type WebServer = {
  /** Answers everything with `app` from now on. */
  serve(app: Handler): void;
  /** Takes no new requests and waits for the running ones. */
  close(): Promise<void>;
};

/** Listens at once, and answers 503 until there is an app. */
export async function startServer(port: number, stalledAfterMs = STALLED_AFTER_MS): Promise<WebServer> {
  const starting = new Hono();
  starting.get("/healthz", (c) => c.json({ ok: true }));
  starting.all("*", (c) => c.json({ ok: false }, 503));
  let current: Handler = starting;

  const server = createAdaptorServer({
    fetch: (request, bindings) => current.fetch(request, bindings),
    overrideGlobalObjects: false,
    serverOptions: { keepAliveTimeout: KEEP_ALIVE_MS, requestTimeout: RECEIVE_WITHIN_MS },
  }) as Server;
  server.setTimeout(stalledAfterMs);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    // Railway's private network uses IPv6. This address takes both.
    server.listen(port, "::", resolve);
  });

  return {
    serve(app) {
      current = app;
    },
    async close() {
      const closed = new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
      // A connection stays open after its answer, in case the client wants more.
      const idle = setInterval(() => {
        server.closeIdleConnections();
      }, 250);
      const late = setTimeout(() => {
        server.closeAllConnections();
      }, FINISH_WITHIN_MS);
      await closed;
      clearInterval(idle);
      clearTimeout(late);
    },
  };
}
