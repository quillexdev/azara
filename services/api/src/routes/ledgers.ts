// The files that everybody needs to compute an epoch again.
import { createRoute } from "@hono/zod-openapi";
import type { ApiContext, App } from "../context.ts";
import { hashParams, rawAnswers, TEXT } from "../openapi.ts";
import { sendFile } from "../stored-file.ts";

const PACKED = "The answer is packed with gzip when the request allows that.";
const params = hashParams("dataHash", "`dataHash` of the epoch: the keccak256 hash of its ledger.");

const ledgerRoute = createRoute({
  method: "get", path: "/v1/ledgers/{dataHash}", tags: ["Files"], summary: "The ledger of an epoch",
  description: `Everything the payouts were computed from, as lines of text. Its keccak256 hash is \`dataHash\`. ${PACKED}`,
  request: { params },
  responses: rawAnswers("The ledger, byte for byte.", TEXT, ["BAD_REQUEST", "LEDGER_NOT_FOUND"]),
});

const resultRoute = createRoute({
  method: "get", path: "/v1/ledgers/{dataHash}/result", tags: ["Files"], summary: "What was computed from a ledger",
  description: `Every payout and the Merkle root, in the format \`azara-result,1\`. ${PACKED}`,
  request: { params },
  responses: rawAnswers("The result.", TEXT, ["BAD_REQUEST", "LEDGER_NOT_FOUND"]),
});

export function addLedgers(app: App, { db }: ApiContext): void {
  app.openapi(ledgerRoute, (c) => sendFile(c, db, c.req.valid("param").dataHash, "bodyGzip"));
  app.openapi(resultRoute, (c) => sendFile(c, db, c.req.valid("param").dataHash, "resultGzip"));
}
