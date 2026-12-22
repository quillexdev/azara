import type { Metadata } from "next";
import { SystemStatus } from "@/components/status/system-status.tsx";
import { api } from "@/lib/api.ts";
import { firstAnswer } from "@/lib/first-answer.ts";

export const metadata: Metadata = {
  title: "Status",
  description: "Whether Azara's services are working, how far they have read the chain, and which engine checks the payouts.",
  alternates: { canonical: "/status" },
};

const FRESH_SECONDS = 10;

export default async function StatusPage() {
  return <SystemStatus first={await firstAnswer(api.status, { revalidate: FRESH_SECONDS })} />;
}
