import type { AddressReading } from "@/lib/address.ts";
import { CANNOT_LOAD } from "@/lib/errors.ts";

/**
 * Checking the capital letters of an address takes a hash function. Few visitors of the claim page
 * ever type an address, so it comes along with the click that needs it.
 */
export async function readTyped(how: "readAddress" | "readRecipient", text: string): Promise<AddressReading> {
  try {
    return (await import("@/lib/address.ts"))[how](text);
  } catch {
    return { address: null, problem: CANNOT_LOAD };
  }
}
