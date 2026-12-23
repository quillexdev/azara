import type { MDXContent } from "mdx/types";
import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { findGuide, guidePage } from "@/components/content/guides.ts";
import { TextPage } from "@/components/content/text-page.tsx";
import { PAGES } from "@/lib/pages.ts";

type Props = { params: Promise<{ slug?: string[] }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug = [] } = await params;
  const guide = findGuide(slug);
  if (guide === undefined) notFound();
  return { title: `${guide.title} · Docs`, description: guide.description, alternates: { canonical: guidePage(guide) } };
}

export default async function DocsPage({ params }: Props) {
  const { slug = [] } = await params;
  const guide = findGuide(slug);
  if (guide === undefined) notFound();
  if (slug.length > 0 && guidePage(guide) === PAGES.docs) permanentRedirect(PAGES.docs);
  const { default: content } = (await import(`@/content/docs/${guide.slug}.mdx`)) as { default: MDXContent };
  return <TextPage content={content} guide={guide} title={guide.title} />;
}
