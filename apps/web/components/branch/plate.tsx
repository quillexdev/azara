import type { ReactNode } from "react";

type Props = {
  children: ReactNode;
  /** Says what the drawing shows. */
  label: ReactNode;
};

/** A sheet of a herbarium: a drawing with its label below. */
export function Plate({ children, label }: Props) {
  return (
    <div className="rounded-panel border border-line bg-surface p-4 sm:p-6">
      {children}
      <div className="mt-4 border-t border-line pt-4">{label}</div>
    </div>
  );
}
