// How amounts, times and addresses are written. Everything here gives the same text on the server
// and in every browser: no locale, and no time zone but UTC.
import { formatAmount } from "@azara/protocol";

// ------------------------------------------------------------ numbers

export type AmountText = {
  /** At most six significant digits, cut off and never rounded up. */
  short: string;
  /** Every digit there is. */
  exact: string;
};

const DIGITS = 6;
const SMALLEST = "<0.000001";
const UNITS = [
  { name: "T", zeros: 12 },
  { name: "B", zeros: 9 },
  { name: "M", zeros: 6 },
];

/** Takes whole units of an asset, for example wei, as a bigint or as the text the API sends. */
export function amountText(value: bigint | string, decimals: number): AmountText {
  const [whole = "0", fraction = ""] = formatAmount(BigInt(value), decimals).split(".");
  const exact = join(group(whole), fraction);
  if (whole.length > DIGITS) return { short: shortenLarge(whole), exact };
  const room = whole === "0" ? DIGITS : DIGITS - whole.length;
  const short = join(group(whole), trimZeros(fraction.slice(0, room)));
  return { short: short === "0" && fraction !== "" ? SMALLEST : short, exact };
}

function shortenLarge(whole: string): string {
  const digits = whole.slice(0, DIGITS);
  const unit = UNITS.find(({ zeros }) => whole.length > zeros);
  const lead = whole.length - (unit?.zeros ?? 0);
  if (unit === undefined || lead > DIGITS) {
    return `${join(digits.slice(0, 1), trimZeros(digits.slice(1)))}e${whole.length - 1}`;
  }
  return `${join(group(digits.slice(0, lead)), trimZeros(digits.slice(lead)))}${unit.name}`;
}

function join(whole: string, fraction: string): string {
  return fraction === "" ? whole : `${whole}.${fraction}`;
}

function trimZeros(fraction: string): string {
  return fraction.replace(/0+$/, "");
}

function group(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+$)/g, ",");
}

export function countText(count: number): string {
  return group(String(count));
}

/** `1 payout`, `3 payouts`, `1,204 addresses`. */
export function countOf(count: number, one: string, many = `${one}s`): string {
  return `${countText(count)} ${count === 1 ? one : many}`;
}

/** Whole percents. Anything above zero shows as at least `<1%`, and only everything is `100%`. */
export function percentText(part: bigint, whole: bigint): string {
  if (part <= 0n || whole <= 0n) return "0%";
  if (part >= whole) return "100%";
  const percent = (part * 100n) / whole;
  return percent === 0n ? "<1%" : `${percent}%`;
}

/** Hundredths of a percent, as contracts count shares: 1250 is `12.5%`. */
export function bpsText(bps: number): string {
  return `${formatAmount(BigInt(bps), 2)}%`;
}

/** The share of one recipient, cut off after two decimals: `33.33%`. Anything above zero shows as at least `<0.01%`. */
export function partText(part: bigint, whole: bigint): string {
  if (part <= 0n || whole <= 0n) return "0%";
  const bps = Number((part * 10_000n) / whole);
  return bps === 0 ? "<0.01%" : bpsText(bps);
}

export function bytesText(bytes: number): string {
  if (bytes < 1_000) return countOf(bytes, "byte");
  const [size, unit] = bytes < 1_000_000 ? [bytes / 1_000, "KB"] : [bytes / 1_000_000, "MB"];
  return `${size < 10 ? size.toFixed(1).replace(".0", "") : String(Math.round(size))} ${unit}`;
}

// -------------------------------------------------------------- times

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const LENGTHS = [
  { name: "day", seconds: DAY },
  { name: "hour", seconds: HOUR },
  { name: "minute", seconds: MINUTE },
  { name: "second", seconds: 1 },
];

/** `23 Dec 2026`. A line never breaks inside of it, because a date in two halves is hard to read. */
export function dayText(at: number): string {
  const date = new Date(at * 1_000);
  return `${date.getUTCDate()}\u00a0${MONTHS[date.getUTCMonth()] ?? ""}\u00a0${date.getUTCFullYear()}`;
}

const clockText = (at: number) => isoText(at).slice(11, 16);

/** `23 Dec 2026, 14:00 UTC` */
export function dateText(at: number): string {
  return `${dayText(at)}, ${clockText(at)} UTC`;
}

/** `16 Dec 2026 to 23 Dec 2026`. Less than a day also needs the time: `23 Dec 2026, 14:00 to 15:00 UTC`. */
export function periodText(start: number, end: number): string {
  if (end - start >= DAY) return `${dayText(start)} to ${dayText(end)}`;
  const isSameDay = dayText(start) === dayText(end);
  return `${dayText(start)}, ${clockText(start)} to ${isSameDay ? `${clockText(end)} UTC` : dateText(end)}`;
}

/** For the `dateTime` attribute of a `<time>` element. */
export function isoText(at: number): string {
  return new Date(at * 1_000).toISOString();
}

/** The two largest parts of a duration: `7 days`, `1 day 12 hours`, `90 seconds` is `1 minute 30 seconds`. */
export function durationText(seconds: number): string {
  const first = LENGTHS.findIndex((length) => seconds >= length.seconds);
  if (first === -1) return "0 seconds";
  let rest = seconds;
  const parts: string[] = [];
  for (const { name, seconds: length } of LENGTHS.slice(first, first + 2)) {
    const count = Math.floor(rest / length);
    rest -= count * length;
    if (count > 0) parts.push(countOf(count, name));
  }
  return parts.join(" ");
}

/** How often something happens: `every day`, `every week`, `every 30 days`. */
export function everyText(seconds: number): string {
  if (seconds === WEEK) return "every week";
  const whole = LENGTHS.find((length) => length.seconds === seconds);
  return `every ${whole?.name ?? durationText(seconds)}`;
}

/** What is left on a clock: `2d 4h 12m`, `4h 12m 8s`, `12m 8s`, `8s`. */
export function countdownText(seconds: number): string {
  const left = Math.max(0, Math.floor(seconds));
  const parts = [
    { count: Math.floor(left / DAY), unit: "d" },
    { count: Math.floor((left % DAY) / HOUR), unit: "h" },
    { count: Math.floor((left % HOUR) / MINUTE), unit: "m" },
    { count: left % MINUTE, unit: "s" },
  ];
  const first = parts.findIndex(({ count }) => count > 0);
  if (first === -1) return "0s";
  return parts.slice(first, first + 3).map(({ count, unit }) => `${count}${unit}`).join(" ");
}

/** `just now`, `42 seconds ago`, `3 hours ago` */
export function agoText(at: number, now: number): string {
  const passed = Math.max(0, Math.floor(now - at));
  const length = LENGTHS.find(({ seconds }) => passed >= seconds);
  if (length === undefined || passed < 5) return "just now";
  return `${countOf(Math.floor(passed / length.seconds), length.name)} ago`;
}

// --------------------------------------------------------------- hashes

/** The first four and the last four digits: `0x52fa…91c4`. An address needs `shortAddress()` of `address.ts`. */
export function shortHex(hex: string): string {
  return `${hex.slice(0, 6)}…${hex.slice(-4)}`;
}
