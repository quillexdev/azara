import { readAddress } from "@/lib/address.ts";
import { distributorPicture, NOTHING } from "@/lib/og/load.ts";
import { drawOgImage, OG_SIZE } from "@/lib/og.tsx";

export const alt = "A distributor on Azara, drawn as the branch of its latest open epoch. Every leaf is one payout.";
export const size = OG_SIZE;
export const contentType = "image/png";

export default async function Image({ params }: { params: Promise<{ address: string }> }) {
  const { address } = readAddress((await params).address);
  return drawOgImage(address === null ? NOTHING : await distributorPicture(address));
}
