// Reads an address that somebody typed or pasted. A typo can send money to nobody, and the capital
// letters of an address are there to give one away (EIP-55).
import { keccak256Hex, ZERO_ADDRESS } from "@azara/protocol";
import type { Address } from "@azara/protocol";

export type AddressReading = { address: Address; problem: null } | { address: null; problem: string };

const refuse = (problem: string): AddressReading => ({ address: null, problem });

export function readAddress(text: string): AddressReading {
  const typed = text.trim();
  if (typed === "") return refuse("Enter an address.");
  if (!/^0x[0-9a-f]{40}$/i.test(typed)) return refuse("An address is 0x and 40 characters, digits or letters from a to f.");
  const address = typed.toLowerCase() as Address;
  if (!isChecksumRight(typed.slice(2))) return refuse("This address has a typo. Copy it again.");
  return { address, problem: null };
}

/** For whoever receives money or rights. Nobody holds the key of the zero address. */
export function readRecipient(text: string): AddressReading {
  const reading = readAddress(text);
  return reading.address === ZERO_ADDRESS ? refuse("This is the zero address. Nobody can use what is sent there.") : reading;
}

/** Letters that are all small or all large say nothing about typos. */
function isChecksumRight(digits: string): boolean {
  const lower = digits.toLowerCase();
  if (digits === lower || digits === digits.toUpperCase()) return true;
  const hash = keccak256Hex(new TextEncoder().encode(lower)).slice(2);
  return Array.from(lower).every((digit, index) => digits[index] === (Number.parseInt(hash[index] ?? "0", 16) >= 8 ? digit.toUpperCase() : digit));
}
