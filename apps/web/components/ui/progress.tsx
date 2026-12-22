type Props = {
  /** What is moving on, for assistive technology. */
  label: string;
  /** From 0 to 1. */
  part: number;
};

/** The browser's own element, because it needs neither a script nor a style attribute. */
export function Progress({ label, part }: Props) {
  return (
    <progress
      aria-label={label}
      className="block h-1 w-full appearance-none overflow-hidden rounded-control bg-line [&::-moz-progress-bar]:bg-leaf [&::-webkit-progress-bar]:bg-line [&::-webkit-progress-value]:bg-leaf"
      max={1}
      value={part}
    />
  );
}
