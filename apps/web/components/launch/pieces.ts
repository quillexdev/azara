/** A part of a text. With an address it is a link, named after the file that it leads to. */
export type Piece = { text: string; href: string | null };

/**
 * The results of the launch name their evidence as plain addresses, and all of it is in the repository.
 * Any other address stays a text: it comes with an error, so it may be cut short or belong to a stranger.
 */
export function piecesOf(text: string, repoUrl: string): Piece[] {
  return text
    // The full stop after an address ends the sentence, not the address.
    .split(/(https:\/\/[^\s"<>]*[^\s"<>.,;:!?)])/)
    .filter((part) => part !== "")
    .map((part) => (part.startsWith(`${repoUrl}/`) ? { text: nameOf(part), href: part } : { text: part, href: null }));
}

function nameOf(url: string): string {
  return new URL(url).pathname.split("/").findLast((name) => name !== "") ?? url;
}
