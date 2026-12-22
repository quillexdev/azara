// The whole API as one Hono app. It needs no port, so tests call it directly.
import { AzaraError } from "@azara/protocol";
import type { ErrorResponse } from "@azara/protocol/api";
import { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import packageJson from "../package.json" with { type: "json" };
import { CACHE } from "./caching.ts";
import type { ApiContext, App, AppEnv } from "./context.ts";
import { explain, listProblems, MAX_BODY_KB, RateLimited } from "./errors.ts";
import { crossOrigin, securityHeaders } from "./middleware/headers.ts";
import { logRequests } from "./middleware/log.ts";
import { limitRate } from "./middleware/rate-limit.ts";
import { addDocument } from "./openapi.ts";
import { createPreflight } from "./preflight.ts";
import { addAccounts } from "./routes/accounts.ts";
import { addDistributor } from "./routes/distributor.ts";
import { addDistributors } from "./routes/distributors.ts";
import { addEpochs } from "./routes/epochs.ts";
import { addIssuer } from "./routes/issuer.ts";
import { addLaunch } from "./routes/launch.ts";
import { addLedgers } from "./routes/ledgers.ts";
import { addPolicies } from "./routes/policies.ts";
import { addSite } from "./routes/site.ts";
import { addStatus } from "./routes/status.ts";
import { addTokens } from "./routes/tokens.ts";

export function createApp(context: ApiContext): App {
  const { log, webOrigin, siteKey } = context;
  const app: App = new OpenAPIHono<AppEnv>({
    defaultHook: (result) => {
      if (!result.success) throw new AzaraError("BAD_REQUEST", listProblems(result.error));
    },
  });

  // Railway asks for these all the time, so nothing below counts or logs them.
  app.get("/healthz", (c) => c.json({ ok: true }));
  app.get("/readyz", (c) => c.json({ database: true, setup: true }));

  app.use(logRequests(log));
  app.use(securityHeaders);
  app.use(crossOrigin(webOrigin));
  app.use(limitRate(siteKey));
  app.use(bodyLimit({
    maxSize: MAX_BODY_KB * 1_024,
    onError: () => {
      throw new HTTPException(413);
    },
  }));

  const refuse = (c: Context<AppEnv>, error: unknown) => {
    const { status, ...explained } = explain(error);
    const requestId = c.get("requestId");
    if (status === 503) log.warn({ err: error, requestId }, "something that a request needs does not answer");
    else if (status >= 500) log.error({ err: error, requestId }, "a request failed");
    if (error instanceof RateLimited) c.header("Retry-After", String(error.seconds));
    const body: ErrorResponse = { error: { ...explained, requestId } };
    return c.json(body, status, { "Cache-Control": CACHE.never });
  };
  app.onError((error, c) => refuse(c, error));
  app.notFound((c) => refuse(c, new AzaraError("NOT_FOUND")));

  const preflight = createPreflight(context);
  addSite(app, context);
  addStatus(app, context);
  addLaunch(app, context);
  addDistributors(app, context);
  addDistributor(app, context);
  addIssuer(app, context);
  addEpochs(app, context);
  addAccounts(app, context);
  addLedgers(app, context);
  addPolicies(app, context, preflight);
  addTokens(app, preflight);
  addDocument(app, packageJson.version);
  return app;
}
