// A page to read: a title and a text of content/. On a wide screen its contents stay beside the text,
// on a phone they open with a tap.
import type { MDXContent } from "mdx/types";
import { elements } from "@/components/mdx/elements.tsx";
import { Disclosure } from "@/components/ui/disclosure.tsx";
import { AlertIcon, ArrowIcon } from "@/components/ui/icons.tsx";
import { Link } from "@/components/ui/link.tsx";
import { DOC_PAGES } from "@/content/docs/index.ts";
import type { DocPage } from "@/content/docs/index.ts";
import { cx } from "@/lib/classes.ts";
import { getSite } from "@/lib/site.ts";
import { guidePage } from "./guides.ts";
import { LIVE_VALUES } from "./index.ts";
import { headingsOf, treeOf, uses } from "./outline.ts";
import type { Heading } from "./outline.ts";

type Props = {
  title: string;
  /** What an MDX file exports. */
  content: MDXContent;
  /** If the text is one of the guides, the contents list all of them. */
  guide?: DocPage;
};

export async function TextPage({ title, content, guide }: Props) {
  const text = treeOf(content);
  const headings = headingsOf(text, elements.h2);
  const { config } = await getSite();
  return (
    <div className="page-width grid gap-x-12 py-12 lg:grid-cols-[15rem_minmax(0,45rem)] lg:justify-between lg:py-18">
      <div className="max-lg:hidden">
        <div className="sticky top-0 -mt-6 -ml-1 max-h-dvh overflow-y-auto py-6 pl-1">
          {guide === undefined ? <Headings headings={headings} /> : <Guides current={guide} headings={headings} />}
        </div>
      </div>
      {/* Without this, the longest line of code would decide how wide the text is. */}
      <article className="min-w-0">
        {guide !== undefined && (
          <div className="mb-3 lg:hidden">
            {/* The key closes it again once somebody has chosen a guide. */}
            <Disclosure key={guide.slug} summary="All guides">
              <Guides current={guide} />
            </Disclosure>
          </div>
        )}
        <h1 className="text-38">{title}</h1>
        <div className="mt-3 lg:hidden">
          <Disclosure key={title} summary="On this page">
            <Headings headings={headings} />
          </Disclosure>
        </div>
        {config === null && uses(text, LIVE_VALUES) && (
          <p className="mt-6 flex gap-3 border-y border-line py-4 text-15">
            <AlertIcon className="text-warn" />
            <span className="max-w-measure">Azara&apos;s server isn&apos;t answering, so this page can&apos;t show some exact values right now.</span>
          </p>
        )}
        <div className="mt-6">{text}</div>
        {guide !== undefined && <Neighbours guide={guide} />}
      </article>
    </div>
  );
}

/** Hangs on a thin line, which has the colour of a leaf where the reader is. */
const ENTRY =
  "-ml-px flex min-h-11 items-center border-l-2 border-transparent py-2 pl-4 text-muted transition-colors hover:text-ink aria-[current=page]:border-leaf aria-[current=page]:font-medium aria-[current=page]:text-ink";

function Guides({ current, headings = [] }: { current: DocPage; headings?: readonly Heading[] }) {
  return (
    <nav aria-label="Guides">
      <ol className="border-l border-line text-15">
        {DOC_PAGES.map((guide) => {
          const isHere = guide.slug === current.slug;
          return (
            <li key={guide.slug}>
              <Link aria-current={isHere ? "page" : undefined} className={ENTRY} href={guidePage(guide)}>
                {guide.title}
              </Link>
              {isHere && headings.length > 0 && <HeadingList className="pl-4" headings={headings} />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function Headings({ headings }: { headings: readonly Heading[] }) {
  return (
    <nav aria-label="On this page" className="text-15">
      <p className="mb-2 font-medium max-lg:hidden">On this page</p>
      <HeadingList className="border-l border-line" headings={headings} />
    </nav>
  );
}

function HeadingList({ headings, className }: { headings: readonly Heading[]; className: string }) {
  return (
    <ul className={className}>
      {headings.map(({ id, text }) => (
        <li key={id}>
          <a className={ENTRY} href={`#${id}`}>
            {text}
          </a>
        </li>
      ))}
    </ul>
  );
}

function Neighbours({ guide }: { guide: DocPage }) {
  const at = DOC_PAGES.findIndex(({ slug }) => slug === guide.slug);
  return (
    <nav aria-label="Previous and next guide" className="mt-18 grid border-y border-line max-sm:divide-y max-sm:divide-line sm:grid-cols-2">
      <Neighbour guide={DOC_PAGES[at - 1]} />
      <Neighbour guide={DOC_PAGES[at + 1]} isNext />
    </nav>
  );
}

function Neighbour({ guide, isNext = false }: { guide: DocPage | undefined; isNext?: boolean }) {
  if (guide === undefined) return null;
  return (
    <Link className={cx("group/guide grid content-start gap-1 py-6", isNext && "sm:col-start-2 sm:justify-items-end sm:text-right")} href={guidePage(guide)}>
      <span className="flex items-center gap-2 text-15 text-muted">
        {!isNext && <ArrowIcon className="size-4 rotate-180" />}
        {isNext ? "Next" : "Previous"}
        {isNext && <ArrowIcon className="size-4" />}
      </span>
      <span className="font-medium text-leaf group-hover/guide:underline">{guide.title}</span>
    </Link>
  );
}
