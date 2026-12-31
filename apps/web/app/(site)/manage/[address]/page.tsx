import type { Address } from "@azara/protocol";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { TitleAddress } from "@/components/domain/addresses.tsx";
import { ManageDistributor } from "@/components/manage/manage-distributor.tsx";
import { ChainClock } from "@/components/ui/chain-clock.tsx";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { ServerClock } from "@/components/ui/server-clock.tsx";
import { readAddress, shortAddress } from "@/lib/address.ts";
import { api } from "@/lib/api.ts";
import { chainTime } from "@/lib/chain-time.ts";
import { ApiError } from "@/lib/errors.ts";
import { loadPart } from "@/lib/page-data.ts";
import { managePage } from "@/lib/pages.ts";
import { serverTime } from "@/lib/server-time.ts";

type Props = { params: Promise<{ address: string }> };

async function addressIn(params: Props["params"]) {
  return readAddress((await params).address).address ?? notFound();
}

/** The title needs it as well as the page. */
const load = cache((address: Address) =>
  loadPart(`distributor ${address}`, () =>
    api.distributor(address).catch((error: unknown) => {
      if (error instanceof ApiError && error.code === "DISTRIBUTOR_NOT_FOUND") notFound();
      throw error;
    }),
  ),
);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const address = await addressIn(params);
  const { data } = await load(address);
  return {
    title: `Manage ${data?.profile?.name ?? "distributor"} ${shortAddress(address)}`,
    description: "What the issuer of this distributor can change: its rules, its operators, its profile and its owner.",
    ...(data === null ? {} : { alternates: { canonical: managePage(data.address) } }),
  };
}

export default async function ManageOne({ params }: Props) {
  const address = await addressIn(params);
  const { data, explanation } = await load(address);
  return (
    <div className="page-width grid grid-cols-1 gap-8 pt-12 pb-18">
      {data === null ? (
        <>
          <h1 className="text-38">Manage <TitleAddress address={address} /></h1>
          <ErrorState explanation={explanation} />
        </>
      ) : (
        <>
          <ChainClock at={chainTime(data.asOfTime)} />
          <ServerClock at={serverTime()} />
          <ManageDistributor initial={data} />
        </>
      )}
    </div>
  );
}
