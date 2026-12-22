import type { Metadata } from "next";
import { TextPage } from "@/components/content/text-page.tsx";
import render from "@/content/legal/privacy.mdx";

export const metadata: Metadata = {
  title: "Privacy",
  description: "Which data comes up when you use Azara, where it goes, and what nobody can delete.",
  alternates: { canonical: "/privacy" },
};

export default function PrivacyPage() {
  return <TextPage text={render({})} title="Privacy" />;
}
