import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { Hex } from "../types.ts";

export const VECTOR_NAMES = ["V1", "V2", "V3", "V4", "V5"] as const;
export type VectorName = (typeof VECTOR_NAMES)[number];

const DEFAULT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../engine/vectors");

const hex = z.custom<Hex>((value) => typeof value === "string" && /^0x[0-9a-f]*$/.test(value));
const canonicalSchema = z.object({
  firstProof: z.record(z.enum(VECTOR_NAMES), z.array(hex)),
  keccak: z.array(z.object({ text: z.string(), hash: hex })),
  encodedLeaf: hex,
});
const brokenSchema = z.array(z.object({ name: z.string(), code: z.string(), ledger: z.string() }));

export type Vector = { name: VectorName; ledger: Uint8Array; result: string; firstProof: Hex[] };

/** Reads the canonical vectors of docs/04 section 10 and the broken ledgers next to them. */
export function loadVectors(dir = DEFAULT_DIR): {
  vectors: Vector[];
  broken: z.infer<typeof brokenSchema>;
  keccak: { text: string; hash: Hex }[];
  encodedLeaf: Hex;
} {
  const canonical = canonicalSchema.parse(JSON.parse(readFileSync(path.join(dir, "canonical.json"), "utf8")));
  return {
    vectors: VECTOR_NAMES.map((name) => ({
      name,
      ledger: new Uint8Array(readFileSync(path.join(dir, `${name}.ledger`))),
      result: readFileSync(path.join(dir, `${name}.result`), "utf8"),
      firstProof: canonical.firstProof[name],
    })),
    broken: brokenSchema.parse(JSON.parse(readFileSync(path.join(dir, "errors.json"), "utf8"))),
    keccak: canonical.keccak,
    encodedLeaf: canonical.encodedLeaf,
  };
}
