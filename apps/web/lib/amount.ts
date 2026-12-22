// Reads an amount that somebody typed.
import { AzaraError, parseAmount } from "@azara/protocol";

export type AmountReading = { amount: bigint; problem: null } | { amount: null; problem: string };

/** In the smallest unit of an asset with this many decimals, for example wei. */
export function readAmount(text: string, decimals: number): AmountReading {
  const typed = text.trim();
  if (typed === "") return { amount: null, problem: "Enter an amount." };
  try {
    return { amount: parseAmount(typed, decimals), problem: null };
  } catch (error) {
    if (!(error instanceof AzaraError)) throw error;
    return { amount: null, problem: `${error.message.slice(0, 1).toUpperCase()}${error.message.slice(1)}.` };
  }
}

/** For whatever leaves a wallet or a contract. */
export function readPayment(text: string, decimals: number): AmountReading {
  const reading = readAmount(text, decimals);
  return reading.amount === 0n ? { amount: null, problem: "Enter more than zero." } : reading;
}
