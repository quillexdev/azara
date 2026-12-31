import { TextWithAddresses } from "@/components/domain/addresses.tsx";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { settings } from "@/lib/config.ts";
import { piecesOf } from "./pieces.ts";

/** A text of the API whose links to the repository can be followed. */
export function LinkedText({ text }: { text: string }) {
  return piecesOf(text, settings.repoUrl).map(({ text: piece, href }, index) =>
    href === null ? (
      <TextWithAddresses key={`${index} text`} text={piece} />
    ) : (
      <ExternalLink href={href} key={`${index} ${href}`}>
        {piece}
      </ExternalLink>
    ),
  );
}
