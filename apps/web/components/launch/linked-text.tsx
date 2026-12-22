import { ExternalLink } from "@/components/ui/external-link.tsx";
import { piecesOf } from "./pieces.ts";

/** A text of the API whose addresses can be followed. */
export function LinkedText({ text }: { text: string }) {
  return piecesOf(text).map(({ text: piece, href }, index) =>
    href === null ? (
      piece
    ) : (
      <ExternalLink href={href} key={`${index} ${href}`}>
        {piece}
      </ExternalLink>
    ),
  );
}
