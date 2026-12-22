import { ButtonLink } from "@/components/ui/button-link.tsx";
import { NOT_FOUND } from "@/lib/errors.ts";
import { PAGES } from "@/lib/pages.ts";
import { isClosed } from "@/lib/site.ts";

type Props = {
  title?: string;
  /** What may have gone wrong, where the page knows more than its address. */
  text?: string;
};

/** Until the site opens, Explore would only lead back to the opening page. */
export async function NotFound({ title = NOT_FOUND, text }: Props) {
  const [href, label] = (await isClosed()) ? [PAGES.docs, "Docs"] : [PAGES.explore, "Explore"];
  return (
    <div className="page-width grid justify-items-start gap-6 py-18 sm:py-28">
      <h1 className="text-38">{title}</h1>
      {text !== undefined && <p className="max-w-measure text-muted">{text}</p>}
      <ButtonLink href={href} variant="secondary">
        {label}
      </ButtonLink>
    </div>
  );
}
