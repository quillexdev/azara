// Reads an address that somebody typed or pasted, and writes one for people to read and copy. A typo
// can send money to nobody, and the capital letters of an address are there to give one away (EIP-55).
// Everything else uses small letters: links, comparisons, and what goes to the API or the chain.
import { keccak256Hex, ZERO_ADDRESS } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { shortHex } from "./format.ts";

export type AddressReading = { address: Address; problem: null } | { address: null; problem: string };

const refuse = (problem: string): AddressReading => ({ address: null, problem });

export function readAddress(text: string): AddressReading {
  const typed = text.trim();
  if (typed === "") return refuse("Enter an address.");
  if (!/^0x[0-9a-f]{40}$/i.test(typed)) return refuse("An address is 0x and 40 characters, digits or letters from a to f.");
  const address = typed.toLowerCase() as Address;
  if (!isChecksumRight(typed.slice(2), address)) return refuse("This address has a typo. Copy it again.");
  return { address, problem: null };
}

/** For whoever receives money. */
export function readRecipient(text: string): AddressReading {
  return refuseZero(readAddress(text), "Nobody can use what is sent there.");
}

/** For whoever gets a role, such as the owner or an operator. */
export function readRole(text: string): AddressReading {
  return refuseZero(readAddress(text), "Nobody can use it.");
}

/** Nobody holds the key of the zero address. */
function refuseZero(reading: AddressReading, effect: string): AddressReading {
  return reading.address === ZERO_ADDRESS ? refuse(`This is the zero address. ${effect}`) : reading;
}

/** Letters that are all small or all large say nothing about typos. */
function isChecksumRight(digits: string, address: Address): boolean {
  return digits === digits.toLowerCase() || digits === digits.toUpperCase() || `0x${digits}` === withChecksum(address);
}

/** The whole address, as people see and copy it. */
export function withChecksum(address: Address): Address {
  const digits = address.slice(2).toLowerCase();
  const hash = keccak256Hex(new TextEncoder().encode(digits)).slice(2);
  return `0x${Array.from(digits, (digit, index) => (Number.parseInt(hash[index] ?? "0", 16) >= 8 ? digit.toUpperCase() : digit)).join("")}`;
}

/** The first four and the last four digits: `0x52Fa…91C4`. */
export function shortAddress(address: Address): string {
  return shortHex(withChecksum(address));
}

/** A sentence from one of Azara's services, which write every address in small letters. */
export function withChecksums(sentence: string): string {
  return sentence.replace(/\b0x[0-9a-f]{40}\b/g, (address) => withChecksum(address as Address));
}
