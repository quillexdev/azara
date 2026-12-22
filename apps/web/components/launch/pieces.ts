/** A part of a text. With an address it is a link, named after the file or the server that it leads to. */
export type Piece = { text: string; href: string | null };

/** The results of the launch name their evidence as plain addresses. This finds them. */
export function piecesOf(text: string): Piece[] {
  // The full stop after an address ends the sentence, not the address.
  return text.split(/(https:\/\/[^\s"<>]*[^\s"<>.,;:!?)])/).flatMap((part, index): Piece[] => {
    if (index % 2 === 0) return part === "" ? [] : [{ text: part, href: null }];
    return [{ text: nameOf(part), href: part }];
  });
}

function nameOf(url: string): string {
  if (!URL.canParse(url)) return url;
  const { host, pathname } = new URL(url);
  return pathname.split("/").findLast((name) => name !== "") ?? host;
}
