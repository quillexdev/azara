"use client";

import qrcode from "qrcode-generator";
import { cx } from "@/lib/classes.ts";

/** The empty border that scanners need, counted in squares. */
const MARGIN = 4;

type Props = {
  text: string;
  /** What a camera finds in it, for assistive technology: `Funding address as a QR code`. */
  label: string;
  /** Sets the size. */
  className?: string;
};

/** Dark on light in both themes, because not every scanner reads the opposite. */
export function QrCode({ text, label, className }: Props) {
  const code = qrcode(0, "M");
  code.addData(text);
  code.make();
  const size = code.getModuleCount();
  const squares = Array.from({ length: size * size }, (_, index) => [index % size, Math.floor(index / size)] as const);
  const dark = squares.filter(([x, y]) => code.isDark(y, x)).map(([x, y]) => `M${x} ${y}h1v1h-1z`).join("");
  const edge = size + 2 * MARGIN;
  return (
    <svg
      aria-label={label}
      className={cx("rounded-control", className)}
      role="img"
      shapeRendering="crispEdges"
      viewBox={`${-MARGIN} ${-MARGIN} ${edge} ${edge}`}
    >
      <rect fill="#fff" height={edge} width={edge} x={-MARGIN} y={-MARGIN} />
      <path d={dark} fill="#000" />
    </svg>
  );
}
