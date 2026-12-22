import { preflightResponse } from "@azara/protocol/api";
import type { PreflightResponse } from "@azara/protocol/api";
import { createRoute } from "@hono/zod-openapi";
import { CACHE } from "../caching.ts";
import type { App } from "../context.ts";
import { addressParams, answers } from "../openapi.ts";
import type { Preflight } from "../preflight.ts";

const route = createRoute({
  method: "get", path: "/v1/tokens/{address}/preflight", tags: ["Tokens"], summary: "Whether a token's holders can be paid",
  description:
    "Reads the token and its transfers, and looks for contracts that hold it. The first request for a token can take up to 45 seconds. " +
    "When that is not enough, the answer is `UPSTREAM_UNAVAILABLE` while the work goes on, so ask again. " +
    "One IP address can have three tokens checked at the same time.",
  request: { params: addressParams("The token.") },
  responses: answers("What was found. `eligible` says whether the token can be used.", preflightResponse, ["BAD_REQUEST"]),
});

export function addTokens(app: App, preflight: Preflight): void {
  app.openapi(route, async (c) => {
    const { token, reasons, totalSupply, transfers24h, projections, contracts, contractsAmong, at } =
      await preflight.inspect(c.req.valid("param").address, c.get("visitor"));
    const body: PreflightResponse = {
      token, reasons, transfers24h, projections, contracts, contractsAmong,
      eligible: reasons.length === 0,
      totalSupply: totalSupply === null ? null : String(totalSupply),
      asOfBlock: String(at.number),
      asOfTime: Number(at.timestamp),
    };
    return c.json(body, 200, { "Cache-Control": CACHE.list });
  });
}
