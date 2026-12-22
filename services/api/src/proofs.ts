// Takes Merkle proofs out of the stored trees. A tree with 100,000 leaves has 6.4 MB, and
// Postgres can read single nodes of it, so nothing here loads a whole one.
import type { Db } from "@azara/db";
import { ledgers } from "@azara/db/schema";
import type { Hex } from "@azara/protocol";
import { eq, sql } from "drizzle-orm";

export type Leaf = { dataHash: Hex; treeIndex: number };

/** The nodes beside the way from a leaf to the root, in the order of a proof. */
export function siblingsOf(treeIndex: number): number[] {
  const siblings: number[] = [];
  for (let at = treeIndex; at > 0; at = (at - 1) >> 1) siblings.push(at % 2 === 1 ? at + 1 : at - 1);
  return siblings;
}

/** One proof for each leaf, or null for a leaf whose tree Azara doesn't have. */
export async function readProofs(db: Db, leaves: readonly Leaf[]): Promise<(Hex[] | null)[]> {
  const wanted = leaves.flatMap(({ dataHash, treeIndex }, leaf) => siblingsOf(treeIndex).map((node) => ({ leaf, dataHash, node })));
  const nodes = new Map<string, Hex>();
  if (wanted.length > 0) {
    const list = sql`unnest(${sql.param(wanted.map(({ dataHash }) => dataHash))}::text[], ${sql.param(wanted.map(({ node }) => node))}::int[])`;
    const rows = await db
      .select({ dataHash: ledgers.dataHash, node: sql<number>`wanted.node`, hash: sql<Hex>`'0x' || encode(substring(${ledgers.tree} from wanted.node * 32 + 1 for 32), 'hex')` })
      .from(ledgers)
      .innerJoin(sql`${list} as wanted (data_hash, node)`, eq(ledgers.dataHash, sql`wanted.data_hash`));
    for (const { dataHash, node, hash } of rows) nodes.set(`${dataHash} ${node}`, hash);
  }
  return leaves.map(({ dataHash, treeIndex }) => {
    const proof = siblingsOf(treeIndex).map((node) => nodes.get(`${dataHash} ${node}`));
    return proof.every((hash) => hash !== undefined) ? proof : null;
  });
}
