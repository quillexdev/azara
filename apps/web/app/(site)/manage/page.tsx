import type { Metadata } from "next";
import { ManageList } from "@/components/manage/manage-list.tsx";
import { PAGES } from "@/lib/pages.ts";

export const metadata: Metadata = {
  title: "Manage",
  description: "The distributors of your wallet: stop an epoch, schedule new rules, name a distributor, or hand it over to another owner.",
  alternates: { canonical: PAGES.manage },
};

export default function Manage() {
  return (
    <div className="page-width grid grid-cols-1 gap-12 pt-12 pb-18">
      <h1 className="text-38">Manage</h1>
      <ManageList />
    </div>
  );
}
