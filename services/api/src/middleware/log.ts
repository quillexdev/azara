// Names every request and writes one line about it. Addresses of visitors stay out of the log.
import { randomUUID } from "node:crypto";
import type { Logger } from "@azara/shared";
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../context.ts";

export function logRequests(log: Logger): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const startedAt = performance.now();
    // Never taken from the request, or somebody could make lines that point to another one.
    const requestId = randomUUID();
    c.set("requestId", requestId);
    await next();
    c.header("X-Request-Id", requestId);
    const { method, path } = c.req;
    log.info({ requestId, method, path, status: c.res.status, ms: Math.round(performance.now() - startedAt) }, "request");
  };
}
