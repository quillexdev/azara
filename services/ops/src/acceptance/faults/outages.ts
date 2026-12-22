// What happens when an RPC or a process goes away at the worst moment. The proof is always the
// list of everything that the service has sent, which holds nothing twice.
import { outboxTxs } from "@azara/db/schema";
import type { Address } from "@azara/protocol";
import { eq } from "drizzle-orm";
import { must, mustEqual, present } from "../check.ts";
import { countEpochs, payIn, POOL, startPaying, untilOpen, untilProposed } from "../distributors.ts";
import type { Notes } from "../runner.ts";
import { newestBlock, readNow } from "../wallets.ts";
import { crewOf, killWorker } from "./control.ts";
import { callsOf, readReview, untilFound, withDoors } from "./shared.ts";
import type { FaultScenario, FaultWorld } from "./shared.ts";

/** Less than half of the time after which a proposal goes stale, and many rounds of the attester. */
const SILENCE_SECONDS = 45n;

const names = (calls: { name: string }[]): string[] => calls.map(({ name }) => name);

/** F3. First the door is shut. Then it swallows the answer to every transaction, but not the transaction. */
async function loseFirstRpc(world: FaultWorld, notes: Notes): Promise<void> {
  const { link, operators } = world;
  const { hash } = await world.fiveShares();
  const { number: since } = await newestBlock(link);
  const { address, issuer } = await withDoors(world, { a1: "closed" }, async () => {
    const paying = await startPaying(world, notes, hash);
    await untilOpen(world, paying.address);
    return paying;
  });
  await withDoors(world, { a1: "silent" }, async () => {
    await payIn(notes, issuer, address, POOL);
    await untilOpen(world, address, 2n);
  });
  const calls = await callsOf(world, operators.publisher, address, since);
  mustEqual("what the publisher sent", names(calls), ["propose", "propose"]);
  notes.evidence({ proposals: calls.map(({ hash: transaction }) => transaction) });
}

/** F4 */
async function loseAttestersRpc(world: FaultWorld, notes: Notes): Promise<void> {
  const { client, link, operators: { attester }, watch } = world;
  const { hash } = await world.fiveShares();
  const { number: since } = await newestBlock(link);
  const countSent = () => readNow(link, (blockNumber) => client.getTransactionCount({ address: attester, blockNumber }));
  const { address, silentUntil } = await withDoors(world, { b: "closed" }, async () => {
    const { address: distributor } = await startPaying(world, notes, hash);
    const { proposedAt } = await untilProposed(world, distributor);
    const before = await countSent();
    const until = await watch.untilTime(proposedAt + SILENCE_SECONDS);
    mustEqual("the number of transactions of the attester", await countSent(), before);
    mustEqual("what the attester has noted", await readReview(world, distributor, 1n), null);
    const { status } = await watch.until(distributor, "epoch 1 exists", ({ last }) => last);
    mustEqual("the status of the epoch", status, "Proposed");
    return { address: distributor, silentUntil: until };
  });
  const { proposedAt } = await untilOpen(world, address);
  mustEqual("what the attester sent once its RPC was back", names(await callsOf(world, attester, address, since)), ["attest"]);
  notes.evidence({ silentForSeconds: silentUntil - proposedAt });
}

/** F5. Both doors swallow the answer, so the publisher can't know that its transaction has arrived. */
async function killAfterSending(world: FaultWorld, notes: Notes): Promise<void> {
  const { database: { db }, env, link, operators } = world;
  const { hash } = await world.fiveShares();
  const { number: since } = await newestBlock(link);
  const { address, row } = await withDoors(world, { a1: "silent", a2: "silent" }, async () => {
    const { address: distributor } = await startPaying(world, notes, hash);
    const { dataHash } = await untilProposed(world, distributor);
    const sent = await readProposal(world, distributor, dataHash);
    mustEqual("what the publisher knows about its transaction", sent.status, "sent");
    await killWorker(env, "publisher");
    return { address: distributor, row: sent };
  });
  await untilOpen(world, address);
  const [after] = await db.select().from(outboxTxs).where(eq(outboxTxs.id, row.id));
  mustEqual("what the next publisher knows", { status: after?.status, hash: after?.txHash, nonce: after?.nonce }, { status: "confirmed", hash: row.txHash, nonce: row.nonce });
  const calls = await callsOf(world, operators.publisher, address, since);
  mustEqual("what was sent", calls, [{ name: "propose", hash: row.txHash }]);
  notes.evidence({ proposal: row.txHash });
}

async function readProposal({ database: { db } }: FaultWorld, distributor: Address, dataHash: string): Promise<typeof outboxTxs.$inferSelect> {
  const [row] = await db.select().from(outboxTxs).where(eq(outboxTxs.purpose, `propose:${distributor}:1:${dataHash}`));
  return present(row, "the publisher has noted no transaction");
}

/** F9. See D-48. */
async function takeTurns(world: FaultWorld, notes: Notes): Promise<void> {
  const { env, link, operators } = world;
  const crew = () => crewOf(env, "publisher");
  const before = await untilFound(world, "a second publisher that waits", async () => {
    const { working, waiting } = await crew();
    return working !== null && waiting.length > 0 ? { working, waiting } : null;
  }, 60);
  const { hash } = await world.fiveShares();
  const { number: since } = await newestBlock(link);
  const { address, issuer } = await startPaying(world, notes, hash);
  await untilOpen(world, address);
  mustEqual("who works after the first epoch", (await crew()).working, before.working);

  await killWorker(env, "publisher");
  const killedAt = performance.now();
  const next = await untilFound(world, "the other publisher", async () => {
    const { working } = await crew();
    return working === before.working ? null : working;
  }, 30);
  const tookOverAfterMs = Math.round(performance.now() - killedAt);
  must(before.waiting.includes(next), "somebody works who had not been waiting");
  await payIn(notes, issuer, address, POOL);
  await untilOpen(world, address, 2n);
  const after = await untilFound(world, "the first publisher, which has to wait now", async () => {
    const { working, waiting } = await crew();
    return waiting.length >= before.waiting.length ? { working, waiting } : null;
  }, 120);
  mustEqual("who works after the second epoch", after.working, next);

  mustEqual("what both of them sent", names(await callsOf(world, operators.publisher, address, since)), ["propose", "propose"]);
  mustEqual("the number of epochs", await countEpochs(world, address), 2n);
  notes.evidence({ publishers: 1 + before.waiting.length, tookOverAfterMs });
}

const ALONE = { environments: ["rehearsal"], isAlone: true } as const;

export const OUTAGES: readonly FaultScenario[] = [
  { ...ALONE, id: "F3", title: "Lose the first RPC of the publisher and send everything once through the other", run: loseFirstRpc },
  { ...ALONE, id: "F4", title: "Lose the RPC of the attester and confirm nothing until it is back", run: loseAttestersRpc },
  { ...ALONE, id: "F5", title: "Kill the publisher right after it has sent a proposal, and send it only once", run: killAfterSending },
  { ...ALONE, id: "F9", title: "Run two publishers of which only one works, and lose that one", run: takeTurns },
];
