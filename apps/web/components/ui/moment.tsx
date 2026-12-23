import { dateText, isoText } from "@/lib/format.ts";

/** A day with its time, for tables. On two lines when one is too short, and never broken anywhere else. */
export function Moment({ at }: { at: number }) {
  const [day = "", time = ""] = dateText(at).split(", ");
  return (
    <time dateTime={isoText(at)}>
      <span className="whitespace-nowrap">{day},</span> <span className="whitespace-nowrap">{time}</span>
    </time>
  );
}
