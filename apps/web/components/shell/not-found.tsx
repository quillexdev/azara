import { ButtonLink } from "@/components/ui/button-link.tsx";
import { NOT_FOUND } from "@/lib/errors.ts";
import { PAGES } from "@/lib/pages.ts";
import { isClosed } from "@/lib/site.ts";

/** Until the site opens, Explore would only lead back to the opening page. */
export async function NotFound() {
  const [href, label] = (await isClosed()) ? [PAGES.docs, "Docs"] : [PAGES.explore, "Explore"];
  return (
    <div className="page-width grid justify-items-start gap-6 py-18 sm:py-28">
      <h1 className="text-38">{NOT_FOUND}</h1>
      <ButtonLink href={href} variant="secondary">
        {label}
      </ButtonLink>
    </div>
  );
}
