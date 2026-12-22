// Only for checks on the workbench, see page.tsx: the image of an epoch with a long name.
import { connection } from "next/server";
import { branchOf, DRAWN_PAYOUTS } from "@/components/branch/branch.ts";
import { api } from "@/lib/api.ts";
import { amountText, countText, dayText } from "@/lib/format.ts";
import { drawOgImage, OG_SIZE } from "@/lib/og.tsx";

export const alt = "An epoch";
export const size = OG_SIZE;
export const contentType = "image/png";

export default async function Image() {
  await connection(); // a route without parameters would be drawn during the build, without an API
  const { items } = await api.distributors({ q: "bracken", limit: 1 });
  const address = items[0]?.address;
  if (address === undefined) throw new Error("the fixture has no Fern and Bracken");
  const [epoch, payouts] = await Promise.all([api.epoch(address, 1), api.payouts(address, 1, { limit: DRAWN_PAYOUTS })]);
  return drawOgImage({
    title: `Epoch ${epoch.id} of ${epoch.distributorName ?? address}`,
    facts: [
      { label: "Pool", value: `${amountText(epoch.pool, epoch.asset.decimals).short} ${epoch.asset.symbol}` },
      { label: "Recipients", value: countText(epoch.recipients) },
      { label: "Period end", value: dayText(epoch.periodEnd) },
    ],
    branch: branchOf(epoch, payouts.items),
  });
}
