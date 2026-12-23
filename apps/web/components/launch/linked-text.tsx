import { ExternalLink } from "@/components/ui/external-link.tsx";
import { withChecksums } from "@/lib/address.ts";
import { settings } from "@/lib/config.ts";
import { piecesOf } from "./pieces.ts";

/** A text of the API whose links to the repository can be followed. */
export function LinkedText({ text }: { text: string }) {
  return piecesOf(text, settings.repoUrl).map(({ text: piece, href }, index) =>
    href === null ? (
      withChecksums(piece)
    ) : (
      <ExternalLink href={href} key={`${index} ${href}`}>
        {piece}
      </ExternalLink>
    ),
  );
}
