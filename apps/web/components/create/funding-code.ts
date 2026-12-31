import { ZERO_ADDRESS } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { withChecksum } from "@/lib/address.ts";

/**
 * What a camera finds in the QR code. For ETH that is a request with the network in it, so that a wallet can't
 * send to the same address on another chain.
 *
 * A request for a token would start with the address of the token, and name the recipient at its end. A wallet
 * that doesn't know this form takes the first address for the recipient, and what is sent there is lost. So a
 * token gets the plain address, and the asset and the network stand next to the code.
 */
export function fundingCode(asset: Address, target: Address, chainId: number): string {
  const address = withChecksum(target);
  return asset === ZERO_ADDRESS ? `ethereum:${address}@${chainId}` : address;
}
