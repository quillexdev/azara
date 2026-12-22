import { readAddress } from "@/lib/address.ts";
import { epochPicture, NOTHING } from "@/lib/og/load.ts";
import { drawOgImage, OG_SIZE } from "@/lib/og.tsx";

export const alt = "An epoch of a distributor on Azara, drawn as a branch. Every leaf is one payout, and claimed ones are filled.";
export const size = OG_SIZE;
export const contentType = "image/png";

export default async function Image({ params }: { params: Promise<{ address: string; id: string }> }) {
  const { address: text, id } = await params;
  const { address } = readAddress(text);
  return drawOgImage(address === null || !/^[1-9]\d{0,8}$/.test(id) ? NOTHING : await epochPicture(address, Number(id)));
}
