import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { ManageDistributor } from "@/components/manage/manage-distributor.tsx";
import { ChainClock } from "@/components/ui/chain-clock.tsx";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { readAddress } from "@/lib/address.ts";
import { api } from "@/lib/api.ts";
import { chainTime } from "@/lib/chain-time.ts";
import { ApiError } from "@/lib/errors.ts";
import { shortHex } from "@/lib/format.ts";
import { loadPart } from "@/lib/page-data.ts";
import { managePage } from "@/lib/pages.ts";

type Props = { params: Promise<{ address: string }> };

/** The title needs it as well as the page. */
const load = cache((text: string) => {
  const address = readAddress(text).address ?? notFound();
  return loadPart(`distributor ${address}`, () =>
    api.distributor(address).catch((error: unknown) => {
      if (error instanceof ApiError && error.code === "DISTRIBUTOR_NOT_FOUND") notFound();
      throw error;
    }),
  );
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { address } = await params;
  const { data } = await load(address);
  return {
    title: `Manage ${data?.profile?.name ?? "distributor"} ${shortHex(address)}`,
    description: "What the issuer of this distributor can change: its rules, its operators, its profile and its owner.",
    ...(data === null ? {} : { alternates: { canonical: managePage(data.address) } }),
  };
}

export default async function ManageOne({ params }: Props) {
  const { address } = await params;
  const { data, explanation } = await load(address);
  return (
    <div className="page-width grid grid-cols-1 gap-8 pt-12 pb-18">
      {data === null ? (
        <>
          <h1 className="text-38">Manage {shortHex(address)}</h1>
          <ErrorState explanation={explanation} />
        </>
      ) : (
        <>
          <ChainClock at={chainTime(data.asOfTime)} />
          <ManageDistributor initial={data} />
        </>
      )}
    </div>
  );
}
