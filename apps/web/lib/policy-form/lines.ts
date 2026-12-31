// Lists that people paste or upload: one recipient per line with a share, or one address per line.
// Every line that can't be used is named, because a list can have 500 of them.
import { MAX_UINT256 } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { readAddress, readRecipient } from "@/lib/address.ts";

export type LineProblem = { line: number; reason: string };
export type Share = { account: Address; share: string };

const SHARE_RULE = "the share must be a whole number above zero";

/**
 * Reads `address, share` lines, as people write them and as spreadsheets save them: with commas,
 * semicolons, tabs or spaces in between, with quotes, and with a first line that names the columns.
 */
export function readShares(text: string): { shares: Share[]; problems: LineProblem[] } {
  const shares: Share[] = [];
  const problems: LineProblem[] = [];
  const seen = new Map<Address, number>();
  for (const [index, { line, cells }] of linesOf(text).entries()) {
    if (index === 0 && !cells.some((cell) => /[0-9]/.test(cell))) continue;
    const refuse = (reason: string) => problems.push({ line, reason });
    const [first = "", second, ...rest] = cells;
    const { address, problem } = readRecipient(first);
    const earlier = address === null ? undefined : seen.get(address);
    if (address === null) refuse(asReason(problem));
    else if (earlier !== undefined) refuse(`this address is already on line ${earlier}`);
    else if (second === undefined) refuse("the share is missing");
    else if (rest.length > 0) refuse("write one address and one share, without a comma inside the share");
    else if (!/^[0-9]+$/.test(second) || BigInt(second) === 0n) refuse(SHARE_RULE);
    else if (BigInt(second) > MAX_UINT256) refuse("the share is too large");
    else shares.push({ account: address, share: String(BigInt(second)) });
    if (address !== null && earlier === undefined) seen.set(address, line);
  }
  return { shares, problems };
}

/** Reads any number of addresses. The same one twice is no mistake here, so it counts once. */
export function readAddresses(text: string): { addresses: Address[]; problems: LineProblem[] } {
  const addresses = new Set<Address>();
  const problems: LineProblem[] = [];
  for (const { line, cells } of linesOf(text)) {
    const words = cells.map(readAddress);
    for (const { address } of words) if (address !== null) addresses.add(address);
    // A line needs attention once, however many of its words are wrong.
    const wrong = words.find(({ address }) => address === null);
    if (wrong?.address === null) problems.push({ line, reason: asReason(wrong.problem) });
  }
  return { addresses: [...addresses], problems };
}

function linesOf(text: string): { line: number; cells: string[] }[] {
  return text
    .replace(/^\uFEFF/, "") // some spreadsheets mark the start of a file with this
    .split(/\r\n|\r|\n/)
    .map((line, index) => ({ line: index + 1, cells: line.replaceAll('"', "").split(/[\s,;]+/).filter((cell) => cell !== "") }))
    .filter(({ cells }) => cells.length > 0);
}

/** A sentence that goes on after `Line 3:`. */
function asReason(sentence: string): string {
  return `${sentence.slice(0, 1).toLowerCase()}${sentence.slice(1).replace(/\.$/, "")}`;
}

export function lineText({ line, reason }: LineProblem): string {
  return `Line ${line}: ${reason}.`;
}
