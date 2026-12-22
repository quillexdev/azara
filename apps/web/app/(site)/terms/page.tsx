import type { Metadata } from "next";
import { TextPage } from "@/components/content/text-page.tsx";
import content from "@/content/legal/terms.mdx";

export const metadata: Metadata = {
  title: "Terms",
  description: "What Azara does and doesn't do, what issuers are responsible for, and which risks you take.",
  alternates: { canonical: "/terms" },
};

export default function TermsPage() {
  return <TextPage content={content} title="Terms" />;
}
