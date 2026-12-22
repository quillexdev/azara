import { cx } from "@/lib/classes.ts";

export type ButtonVariant = "primary" | "secondary" | "quiet" | "danger";

const BASE =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-control border px-4 py-2 text-center font-medium transition-colors";

const VARIANTS: Record<ButtonVariant, string> = {
  primary: "border-leaf bg-leaf text-on-leaf hover:border-ink hover:bg-ink hover:text-bg",
  secondary: "border-line-strong bg-surface text-ink hover:border-leaf hover:text-leaf",
  quiet: "border-transparent text-leaf hover:bg-leaf/10",
  danger: "border-danger bg-surface text-danger hover:bg-danger hover:text-bg",
};

/** Whatever the variant, a button that can't be used looks the same. */
const DISABLED = "cursor-not-allowed border-line-strong border-dashed text-muted";

export function buttonStyle(variant: ButtonVariant, className?: string, isDisabled = false): string {
  return cx(BASE, isDisabled ? DISABLED : VARIANTS[variant], className);
}
