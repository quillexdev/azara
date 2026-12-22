import { ButtonLink } from "@/components/ui/button-link.tsx";
import { NOT_FOUND } from "@/lib/errors.ts";
import { PAGES } from "@/lib/pages.ts";

export function NotFound() {
  return (
    <div className="page-width grid justify-items-start gap-6 py-18 sm:py-28">
      <h1 className="text-38">{NOT_FOUND}</h1>
      <ButtonLink href={PAGES.explore} variant="secondary">
        Explore
      </ButtonLink>
    </div>
  );
}
