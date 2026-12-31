// Addresses inside a title or a sentence. They have a typeface of their own, like hashes and the numbers of blocks.
import type { Address } from "@azara/protocol";
import { shortAddress, withChecksums } from "@/lib/address.ts";
import { cx } from "@/lib/classes.ts";

/** For the title of a page about a contract that nobody has given a name. */
export function TitleAddress({ address }: { address: Address }) {
  return <span className="font-mono text-[0.88em] font-medium whitespace-nowrap">{shortAddress(address)}</span>;
}

/** A hash or an address, whole or as `0x52Fa…91C4`, and the number after the word "block". */
const IN_MONO = /\b(0x(?:[0-9a-fA-F]{64}|[0-9a-fA-F]{40}|[0-9a-fA-F]{4}…[0-9a-fA-F]{4})|(?<=\bblock )\d+)\b/;

/** A text that comes in one piece, for example from one of Azara's services. Those write every address in small letters. */
export function TextWithAddresses({ text }: { text: string }) {
  // Because of the brackets in the pattern, every second piece is one that it has found.
  return withChecksums(text)
    .split(IN_MONO)
    .map((piece, index) => (index % 2 === 0 ? piece : (
      <span className={cx("font-mono text-[0.88em]", piece.includes("…") && "whitespace-nowrap")} key={index}>
        {piece}
      </span>
    )));
}
