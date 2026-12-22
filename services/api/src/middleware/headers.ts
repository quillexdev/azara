import type { MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import type { AppEnv } from "../context.ts";

/** Answers are data. No browser should run, frame or guess anything in them. */
export const securityHeaders: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  c.header("Strict-Transport-Security", "max-age=31536000");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
  c.header("Content-Security-Policy", "default-src 'none'");
};

/** Any website may read. Only Azara's own may write. */
export function crossOrigin(webOrigin: string): MiddlewareHandler<AppEnv> {
  const common = { exposeHeaders: ["Retry-After", "X-Request-Id"], maxAge: 86_400 };
  const readable = cors({ ...common, origin: "*", allowMethods: ["GET", "HEAD"] });
  const writable = cors({ ...common, origin: webOrigin, allowMethods: ["POST"], allowHeaders: ["Content-Type"] });
  return (c, next) => {
    // Before a browser sends a POST, it asks with OPTIONS whether it may.
    const method = c.req.method === "OPTIONS" ? c.req.header("Access-Control-Request-Method") : c.req.method;
    return (method === "POST" ? writable : readable)(c, next);
  };
}
