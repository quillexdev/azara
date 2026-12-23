import { cx } from "@/lib/classes.ts";

/** Holds the place of something that is still loading. Give it the size of what will come. */
export function Skeleton({ className }: { className: string }) {
  return <div aria-hidden="true" className={cx("animate-pulse rounded-control bg-line", className)} />;
}

const WIDTHS = ["w-full", "w-11/12", "w-4/5", "w-full", "w-2/3"];

/** Lines of a text or rows of a table, with one word for assistive technology. */
export function SkeletonLines({ count, label = "Loading" }: { count: number; label?: string }) {
  return (
    <div className="grid w-full gap-4 py-2" role="status">
      <span className="sr-only">{label}</span>
      {Array.from({ length: count }, (_, index) => (
        <Skeleton className={cx("h-5", WIDTHS[index % WIDTHS.length])} key={index} />
      ))}
    </div>
  );
}
