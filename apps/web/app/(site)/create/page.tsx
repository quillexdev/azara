import type { Metadata } from "next";
import { CreatePage } from "@/components/create/create-page.tsx";
import { ChainClock } from "@/components/ui/chain-clock.tsx";
import { ServerClock } from "@/components/ui/server-clock.tsx";
import { chainTime } from "@/lib/chain-time.ts";
import { PAGES } from "@/lib/pages.ts";
import { serverTime } from "@/lib/server-time.ts";

export const metadata: Metadata = {
  title: "Create a distributor",
  description: "Choose the payout asset, who gets paid and how often. Five steps lead to a contract that splits your project's revenue by public rules.",
  alternates: { canonical: PAGES.create },
};

export default function Create() {
  const now = chainTime(0);
  return (
    <div className="page-width grid gap-8 pt-12 pb-18">
      <ChainClock at={now} />
      <ServerClock at={serverTime()} />
      <CreatePage at={now} />
    </div>
  );
}
