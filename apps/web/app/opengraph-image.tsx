import { drawOgImage, OG_SIZE } from "@/lib/og.tsx";

export const alt = "Azara: revenue payouts anyone can recompute.";
export const size = OG_SIZE;
export const contentType = "image/png";

/** For every page that has no image of its own. */
export default function Image() {
  return drawOgImage({ title: "Revenue payouts anyone can recompute." });
}
