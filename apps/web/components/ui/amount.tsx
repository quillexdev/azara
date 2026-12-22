import type { Asset } from "@azara/protocol/api";
import { cx } from "@/lib/classes.ts";
import { amountText } from "@/lib/format.ts";

type Props = {
  /** In the smallest unit, as a bigint or as the text the API sends. */
  value: bigint | string;
  asset: Pick<Asset, "symbol" | "decimals">;
  /** In tables: a tap still shows every digit, but the amount adds no stop for the Tab key. */
  isCompact?: boolean;
  className?: string;
};

/** The longest symbol that fits on one line with its number, even on a phone. A stranger's can have 40 letters. */
const LONGEST_ON_ONE_LINE = 12;

/**
 * At most six significant digits and always with its asset. A shortened amount shows every digit
 * when it is pointed at, tapped or reached with the keyboard.
 */
export function Amount({ value, asset: { symbol, decimals }, isCompact = false, className }: Props) {
  const { short, exact } = amountText(value, decimals);
  const wrap = symbol.length > LONGEST_ON_ONE_LINE ? "wrap-anywhere whitespace-normal" : "whitespace-nowrap";
  if (short === exact) return <span className={cx(wrap, className)}>{`${exact} ${symbol}`}</span>;
  return (
    <span className={cx("group/amount rounded-control", wrap, className)} tabIndex={isCompact ? -1 : 0} title={`${exact} ${symbol}`}>
      <span className="group-focus/amount:hidden">{short}</span>
      <span className="hidden break-all whitespace-normal group-focus/amount:inline">{exact}</span>
      {` ${symbol}`}
    </span>
  );
}
