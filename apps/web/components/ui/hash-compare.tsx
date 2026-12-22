import type { Hex } from "@azara/protocol";
import { cx } from "@/lib/classes.ts";

type Props = {
  /** The two hashes with their names, for example `On chain` and `Computed here`. */
  first: { label: string; hash: Hex };
  second: { label: string; hash: Hex };
};

const BYTES_PER_GROUP = 4;

/** The position of the first byte that differs, or null when the hashes are the same. */
export function firstDifference(a: Hex, b: Hex): number | null {
  const bytesA = bytesOf(a);
  const bytesB = bytesOf(b);
  const at = bytesA.findIndex((byte, index) => byte !== bytesB[index]);
  if (at !== -1) return at;
  return bytesA.length === bytesB.length ? null : bytesA.length;
}

function bytesOf(hash: Hex): string[] {
  return hash.slice(2).match(/../g) ?? [];
}

/** Two hashes, one above the other in the same groups, with the first differing byte marked. */
export function HashCompare({ first, second }: Props) {
  const difference = firstDifference(first.hash, second.hash);
  return (
    <div className="grid gap-3">
      {[first, second].map(({ label, hash }) => (
        <div key={label}>
          <p className="text-15 text-muted">{label}</p>
          <HashLine difference={difference} hash={hash} />
        </div>
      ))}
      <p className={cx("text-15 font-medium", difference === null ? "text-leaf" : "text-danger")}>
        {difference === null ? "Both are the same." : `They differ from byte ${difference + 1} on.`}
      </p>
    </div>
  );
}

function HashLine({ hash, difference }: { hash: Hex; difference: number | null }) {
  const bytes = bytesOf(hash);
  const groups = Array.from({ length: Math.ceil(bytes.length / BYTES_PER_GROUP) }, (_, group) =>
    bytes.slice(group * BYTES_PER_GROUP, (group + 1) * BYTES_PER_GROUP),
  );
  return (
    <p className="flex flex-wrap gap-x-2 font-mono text-15">
      <span className="sr-only">{hash}</span>
      {groups.map((group, groupIndex) => (
        <span aria-hidden="true" key={groupIndex}>
          {groupIndex === 0 && "0x"}
          {group.map((byte, index) => (
            <span
              className={cx(groupIndex * BYTES_PER_GROUP + index === difference && "bg-danger text-bg")}
              key={index}
            >
              {byte}
            </span>
          ))}
        </span>
      ))}
    </p>
  );
}
