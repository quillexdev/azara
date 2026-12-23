import { Fragment } from "react";
import type { ReactNode } from "react";
import { LeafGlyph } from "@/components/ui/leaf-glyph.tsx";
import type { GlyphKind } from "@/components/ui/leaf-glyph.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import type { Tone } from "@/components/ui/status-tag.tsx";
import { cx } from "@/lib/classes.ts";
import { dateText } from "@/lib/format.ts";
import type { Contact } from "./contact.ts";

/** How a state looks. Yellow stays for money that can be claimed. */
export type Look = { text: string; tone: Exclude<Tone, "blossom">; glyph: GlyphKind };

export const SILENT: Look = { text: "Azara's server isn't answering.", tone: "danger", glyph: "cross" };

const COLOURS: Record<Look["tone"], string> = {
  neutral: "text-line-strong", leaf: "text-leaf", warn: "text-warn", danger: "text-danger",
};

type Props = {
  /** Names the page, in small letters above the sentence. */
  title: string;
  /** Its text is one large sentence that says how things are. Null keeps the place free. */
  look: Look | null;
  children: ReactNode;
};

/** The top of a page that reports a state. Assistive technology hears the sentence again when it changes. */
export function Headline({ title, look, children }: Props) {
  return (
    <header className="grid gap-6">
      <h1 className="text-21 text-muted">{title}</h1>
      <div className="grid gap-x-6 gap-y-4 sm:grid-cols-[auto_1fr]">
        <LeafGlyph className={cx("size-10 sm:mt-1 sm:size-14", COLOURS[look?.tone ?? "neutral"])} kind={look?.glyph ?? "dashed"} />
        <div className="grid gap-4">
          <div aria-live="polite" className="text-38 leading-[1.1] font-bold text-balance wrap-anywhere sm:text-56">
            {look === null ? <Skeleton className="h-[2.2em] max-w-dialog sm:h-[1.1em]" /> : <Sentences text={look.text} />}
          </div>
          {children}
        </div>
      </div>
    </header>
  );
}

/** Each sentence begins on a line of its own where it doesn't fit behind the one before. */
function Sentences({ text }: { text: string }) {
  return text.split(/(?<=\.) /).map((sentence, index) => (
    <Fragment key={sentence}>
      {index > 0 && " "}
      <span className="inline-block">{sentence}</span>
    </Fragment>
  ));
}

/** Says how old the page is as soon as answers stay away. `answeredAt` is in Unix seconds. */
export function Freshness({ contact, answeredAt }: { contact: Contact; answeredAt: number }) {
  const texts: Record<Contact, string> = {
    loading: "Loading.",
    none: "This page keeps asking.",
    ok: "This page refreshes by itself.",
    late: `No answer just now. This is from ${dateText(answeredAt)}.`,
    lost: `The last answer came on ${dateText(answeredAt)}. This page keeps asking.`,
    offline: answeredAt === 0 ? "Your device is offline." : `Your device is offline. This is from ${dateText(answeredAt)}.`,
  };
  // On a phone the longest of them has two lines, and the page may not jump when one round gets no answer.
  return <p className="min-h-12 text-15 text-muted sm:min-h-6">{texts[contact]}</p>;
}
