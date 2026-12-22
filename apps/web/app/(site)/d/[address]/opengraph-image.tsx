import { readAddress } from "@/lib/address.ts";
import { distributorPicture, NOTHING } from "@/lib/og/load.ts";
import { drawOgImage, OG_SIZE } from "@/lib/og.tsx";

export const alt = "Name, address and figures of a distributor on Azara.";
export const size = OG_SIZE;
export const contentType = "image/png";

export default async function Image({ params }: { params: Promise<{ address: string }> }) {
  const { address } = readAddress((await params).address);
  return drawOgImage(address === null ? NOTHING : await distributorPicture(address));
}
