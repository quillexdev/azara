import type { Metadata } from "next";
import { TextPage } from "@/components/content/text-page.tsx";
import content from "@/content/security.mdx";

export const metadata: Metadata = {
  title: "Security",
  description: "Who can do what, what has to go wrong for a wrong payout, how each result is checked, and what Azara relies on.",
  alternates: { canonical: "/security" },
};

export default function SecurityPage() {
  return <TextPage content={content} title="Security" />;
}
