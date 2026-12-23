// Sends ledgers and results as they were stored: packed with gzip, up to tens of megabytes.
import type { Db } from "@azara/db";
import { ledgers } from "@azara/db/schema";
import { AzaraError } from "@azara/protocol";
import type { Hex } from "@azara/protocol";
import { eq, sql } from "drizzle-orm";
import type { Context } from "hono";
import { CACHE } from "./caching.ts";
import type { AppEnv } from "./context.ts";

/** A slow download holds two or three of these in memory, however large the file is. */
const SLICE_BYTES = 131_072;

/**
 * Nothing here looks at the content. Whoever downloads a file hashes it, and has to see it when
 * the stored bytes are not the ones that were computed.
 */
export async function sendFile(c: Context<AppEnv>, db: Db, dataHash: Hex, column: "bodyGzip" | "resultGzip"): Promise<Response> {
  const [file] = await db
    .select({ packed: sql<number>`length(${ledgers[column]})` })
    .from(ledgers)
    .where(eq(ledgers.dataHash, dataHash));
  if (file === undefined) throw new AzaraError("LEDGER_NOT_FOUND");
  const headers = { "Cache-Control": CACHE.forever, "Content-Type": "text/plain; charset=utf-8", Vary: "Accept-Encoding" };
  const packed = readSlices(db, dataHash, column, file.packed);
  return acceptsGzip(c.req.header("Accept-Encoding"))
    ? c.body(packed, 200, { ...headers, "Content-Encoding": "gzip", "Content-Length": String(file.packed) })
    : c.body(packed.pipeThrough(new DecompressionStream("gzip")), 200, headers);
}

/** Reads the next slice only when the one before was sent. */
function readSlices(db: Db, dataHash: Hex, column: "bodyGzip" | "resultGzip", size: number): ReadableStream<Uint8Array<ArrayBuffer>> {
  let at = 0;
  return new ReadableStream({
    async pull(controller) {
      const [row] = await db
        .select({ slice: sql<Buffer<ArrayBuffer>>`substring(${ledgers[column]} from ${at + 1} for ${SLICE_BYTES})` })
        .from(ledgers)
        .where(eq(ledgers.dataHash, dataHash));
      if (row === undefined || row.slice.length === 0) throw new Error(`the file ${dataHash} ended after ${at} of ${size} bytes`);
      controller.enqueue(row.slice);
      at += row.slice.length;
      if (at >= size) controller.close();
    },
  }, { highWaterMark: 0 });
}

/** Browsers and most programs do. curl does only when it is told to. */
export function acceptsGzip(header = ""): boolean {
  const offers = new Map(
    header.toLowerCase().split(",").map((offer) => {
      const [name = "", ...options] = offer.split(";").map((part) => part.trim());
      return [name, !options.some((option) => /^q=0(\.0*)?$/.test(option))];
    }),
  );
  return offers.get("gzip") ?? offers.get("*") ?? false;
}
