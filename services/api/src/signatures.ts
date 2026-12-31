// Checks what the owner of a distributor signed. Nobody logs in to Azara, so every message
// carries its own proof.
import { ask } from "@azara/chain/strangers";
import type { Address, Hex } from "@azara/protocol";
import { AzaraError } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { encodeFunctionData, parseAbi, recoverAddress } from "viem";
import type { ApiContext } from "./context.ts";
import { fromChain } from "./flow.ts";

const LONGEST_SECONDS = 600;
/** The clock of the signer may be a little ahead of this one. */
const TOLERANCE_SECONDS = 60;

const walletAbi = parseAbi(["function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)"]);
/** What a contract wallet answers when it accepts a signature. See ERC-1271. */
const ACCEPTED = "0x1626ba7e";

/**
 * Measured by the clock of this server. A time that is too far ahead gets the same code as one that has passed. A wrong
 * clock can be the reason for both, and the signer has to do the same about them.
 */
export function checkDeadline(deadline: number, now = Date.now() / 1_000): void {
  if (deadline < now) throw new AzaraError("SIGNATURE_EXPIRED");
  if (deadline > now + LONGEST_SECONDS + TOLERANCE_SECONDS) {
    throw new AzaraError("SIGNATURE_EXPIRED", "deadline: must be at most ten minutes ahead");
  }
}

/** Returns the owner that the chain names now, when that is who signed `hash`. */
export async function checkOwner(
  { client, strangers }: Pick<ApiContext, "client" | "strangers">,
  distributor: Address,
  hash: Hex,
  signature: Hex,
): Promise<Address> {
  const named = await fromChain(client.readContract({ abi: distributorAbi, address: distributor, functionName: "owner" }));
  const owner = named.toLowerCase() as Address;
  // The bytes for a contract wallet can have any form, so they often give no address.
  const signer = await recoverAddress({ hash, signature }).catch(() => null);
  if (signer?.toLowerCase() === owner) return owner;

  if ((await fromChain(strangers.getCode({ address: owner }))) === undefined) {
    throw new AzaraError(signer === null ? "SIGNATURE_INVALID" : "NOT_OWNER");
  }
  const data = encodeFunctionData({ abi: walletAbi, functionName: "isValidSignature", args: [hash, signature] });
  const [answer] = await fromChain(ask(strangers, [{ to: owner, data }]));
  if (answer?.startsWith(ACCEPTED) !== true) throw new AzaraError("SIGNATURE_INVALID");
  return owner;
}
