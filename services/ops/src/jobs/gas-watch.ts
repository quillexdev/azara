// Keeps the operators supplied with gas. See docs/06 section 7 and docs/14 section 4.
import { formatAmount } from "@azara/protocol";
import type { Ops } from "../autopilot/context.ts";
import { isStopped, readStep } from "../autopilot/steps.ts";
import { distributeGas, LOW_GAS_DAYS } from "../funding.ts";
import { operatorNeeds, readGasPrices } from "../gas.ts";
import type { OperatorNeeds } from "../gas.ts";

const ETH_DECIMALS = 18;
/** The price of gas can rise for minutes or hours. What is sent at such a price stays in the wallet of the operator afterwards. */
const CALM_MS = 3 * 3_600_000;

/** Rounded up to two digits, so that the same shortage doesn't raise a new alarm with every wei. */
function roundUp(wei: bigint): bigint {
  const unit = 10n ** BigInt(Math.max(0, wei.toString().length - 2));
  return ((wei + unit - 1n) / unit) * unit;
}

const lowest = (values: readonly bigint[]): bigint => values.reduce((one, other) => (one < other ? one : other));

/** Returns the round of the watch, which remembers what the operators needed at the prices of the last hours. */
export function createGasWatch(ops: Ops): (signal: AbortSignal) => Promise<void> {
  let looks: { at: number; needs: OperatorNeeds }[] = [];
  return async (signal) => {
    const at = Date.now();
    const needs = operatorNeeds(await readGasPrices(ops.client));
    looks = [...looks.filter((look) => at - look.at < CALM_MS), { at, needs }];
    const lowestOf = (operator: keyof OperatorNeeds) => lowest(looks.map((look) => look.needs[operator]));
    await watchGas(ops, { publisher: lowestOf("publisher"), attester: lowestOf("attester") }, signal);
  };
}

/**
 * Fills up an operator that has gas for less than a week. The launch hands out the first gas
 * itself, right after the transactions that have to come before any other. While a step of it
 * needs attention, nothing is sent at all. Operators that work for an older factory already may
 * run low before that. Then only somebody else can help them.
 */
async function watchGas(ops: Ops, needs: OperatorNeeds, signal: AbortSignal): Promise<void> {
  const { db, client, operators, treasury, alert, log, config } = ops;
  const supply = await readStep(db, config.appEnv === "production" ? "M4" : "T4");
  const isSupplied = supply?.state === "done";
  if (!isSupplied && config.olderFactories.length === 0) return;
  const balances = await Promise.all((["publisher", "attester"] as const).map(async (operator) => ({
    operator, balance: await client.getBalance({ address: operators[operator] }),
  })));
  const low = balances.filter(({ operator, balance }) => balance < LOW_GAS_DAYS * needs[operator]).map(({ operator }) => operator);
  if (low.length === 0) return;
  const namesOf = (those: readonly string[]) => `the ${those.join(" and the ")}`;
  const names = namesOf(low);
  if (!isSupplied) {
    const addresses = low.map((operator) => operators[operator]).join(" and ");
    alert("LOW_GAS", `${names} will run out of gas, and the new Treasury sends nothing before its contracts exist. Send some ETH to ${addresses}`, {}, `${names} before a new Treasury`);
    return;
  }
  if (await isStopped(db)) {
    alert("LOW_GAS", `${names} will run out of gas, and nothing is sent while a step of the launch needs attention`, {}, `${names} while a step needs attention`);
    return;
  }

  const shares = await ops.withTreasury(signal, (context) => distributeGas({ client, operators, treasury: context.treasury, needs }));
  for (const { operator, sent, hash } of shares) if (hash !== null) log.info({ operator, sent, hash }, "sent gas to an operator");
  for (const { operator, address, isRefused } of shares) {
    if (!isRefused) continue;
    alert("LOW_GAS", `the ${operator} has got gas for weeks within the last days, and it is nearly gone. The Treasury sends no more for now. `
      + `Find out where the ETH of ${address} went. If Azara didn't use it, the key was stolen. If all is well, send some ETH there directly`, {}, `the limit for the ${operator}`);
  }
  // The amount follows the price of gas, so it is no part of what the alarm is about.
  const unpaid = shares.filter(({ missing, isRefused }) => missing > 0n && !isRefused);
  const missing = unpaid.reduce((sum, share) => sum + share.missing, 0n);
  const unpaidNames = namesOf(unpaid.map(({ operator }) => operator));
  if (missing > 0n) {
    alert("LOW_GAS", `${unpaidNames} will run out of gas. Send ${formatAmount(roundUp(missing), ETH_DECIMALS)} ETH to ${treasury}`, {}, `${unpaidNames} with an empty Treasury`);
  }
}
