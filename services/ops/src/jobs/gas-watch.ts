// Keeps the operators supplied with gas. See docs/06 section 7 and docs/14 section 4.
import { formatAmount } from "@azara/protocol";
import type { Ops } from "../autopilot/context.ts";
import { isStopped, readStep } from "../autopilot/steps.ts";
import { distributeGas, LOW_GAS_DAYS } from "../funding.ts";
import { operatorNeeds, readGasPrices } from "../gas.ts";

const ETH_DECIMALS = 18;

/** Rounded up to two digits, so that the same shortage doesn't raise a new alarm with every wei. */
function roundUp(wei: bigint): bigint {
  const unit = 10n ** BigInt(Math.max(0, wei.toString().length - 2));
  return ((wei + unit - 1n) / unit) * unit;
}

/**
 * Fills up an operator that has gas for less than a week. The launch hands out the first gas
 * itself, right after the transactions that have to come before any other. While a step of it
 * needs attention, nothing is sent at all. Operators that work for an older factory already may
 * run low before that. Then only somebody else can help them.
 */
export async function watchGas(ops: Ops, signal: AbortSignal): Promise<void> {
  const { db, client, operators, treasury, alert, log, config } = ops;
  const supply = await readStep(db, config.appEnv === "production" ? "M4" : "T4");
  const isSupplied = supply?.state === "done";
  if (!isSupplied && config.olderFactories.length === 0) return;
  const needs = operatorNeeds(await readGasPrices(client));
  const balances = await Promise.all((["publisher", "attester"] as const).map(async (operator) => ({
    operator, balance: await client.getBalance({ address: operators[operator] }),
  })));
  const low = balances.filter(({ operator, balance }) => balance < LOW_GAS_DAYS * needs[operator]).map(({ operator }) => operator);
  if (low.length === 0) return;
  const names = `the ${low.join(" and the ")}`;
  if (!isSupplied) {
    const addresses = low.map((operator) => operators[operator]).join(" and ");
    alert("LOW_GAS", `${names} will run out of gas, and the new Treasury sends nothing before its contracts exist. Send some ETH to ${addresses}`);
    return;
  }
  if (await isStopped(db)) {
    alert("LOW_GAS", `${names} will run out of gas, and nothing is sent while a step of the launch needs attention`);
    return;
  }

  const shares = await ops.withTreasury(signal, (context) => distributeGas({ client, operators, treasury: context.treasury }));
  for (const { operator, sent, hash } of shares) if (hash !== null) log.info({ operator, sent, hash }, "sent gas to an operator");
  const missing = shares.reduce((sum, share) => sum + share.missing, 0n);
  if (missing > 0n) alert("LOW_GAS", `${names} will run out of gas. Send ${formatAmount(roundUp(missing), ETH_DECIMALS)} ETH to ${treasury}`);
}
