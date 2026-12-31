import type { Metadata } from "next";
import { ManageList } from "@/components/manage/manage-list.tsx";
import { PAGES } from "@/lib/pages.ts";

export const metadata: Metadata = {
  title: "Manage",
  description: "The distributors of your wallet: stop an epoch, schedule new rules, name a distributor, or hand it over to another owner.",
  alternates: { canonical: PAGES.manage },
};

/** The page fills the window from the start, because the footer would jump when the list arrives. */
export default function Manage() {
  return (
    <div className="page-width grid min-h-dvh grid-cols-1 content-start gap-12 pt-12 pb-18">
      <div className="grid gap-3">
        <h1 className="text-38">Manage</h1>
        <p className="max-w-measure text-muted">
          Here you can stop an epoch, schedule new rules, name a distributor, or hand it over to another owner.
        </p>
      </div>
      <ManageList />
    </div>
  );
}
