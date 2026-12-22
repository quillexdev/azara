import { AzaraError } from "./errors.ts";
import { MAX_UINT256 } from "./ledger.ts";

const AMOUNT = /^(0|[1-9][0-9]*)(?:\.([0-9]+))?$/;

/** Exact decimal text without trailing zeros, for example 1500000n with 6 decimals is "1.5". */
export function formatAmount(value: bigint, decimals: number): string {
  const digits = (value < 0n ? -value : value).toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, "");
  return `${value < 0n ? "-" : ""}${whole}${fraction === "" ? "" : `.${fraction}`}`;
}

/** The inverse of `formatAmount`. It rejects text that would need rounding. */
export function parseAmount(text: string, decimals: number): bigint {
  const [, whole, fraction = ""] = AMOUNT.exec(text) ?? [];
  if (whole === undefined) throw new AzaraError("AMOUNT_INVALID", "enter a number such as 1.5");
  if (fraction.length > decimals) {
    throw new AzaraError("AMOUNT_INVALID", `use at most ${decimals} decimal places`);
  }
  const value = BigInt(whole + fraction.padEnd(decimals, "0"));
  if (value > MAX_UINT256) throw new AzaraError("AMOUNT_INVALID", "the amount is too large");
  return value;
}

/** JSON text with every bigint written as a decimal string. */
export function toJson(value: unknown, indent?: number): string {
  return JSON.stringify(value, (_key, item: unknown) => (typeof item === "bigint" ? item.toString() : item), indent);
}
