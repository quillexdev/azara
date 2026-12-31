// How the title of a link image is set. Strangers choose names, and the library that draws the image
// finds good lines only in part: with a limit of lines it narrows a title down to half of its place,
// and where it may break words, it does so to even out the lines.

export type TitleSizes = {
  /** In px, like the three sizes of the font. */
  width: number;
  short: number;
  medium: number;
  long: number;
};

/** The width of a small letter in the bold font, as a part of its size, and how much more a capital has. */
const LETTER = 0.5;
const CAPITAL = 0.4;

export function titleStyle(title: string, { width, short, medium, long }: TitleSizes) {
  const room = roomOf(title);
  const fontSize = room > 40 ? long : room > 24 ? medium : short;
  const hasEndlessWord = title.split(" ").some((word) => roomOf(word) * LETTER * fontSize > width);
  return hasEndlessWord
    ? ({ fontSize, wordBreak: "break-word", lineClamp: 3 } as const)
    : ({ fontSize, textWrap: "balance" } as const);
}

/** The address that stands in for a missing name, for example in `Epoch 7 of 0x52Fa…91C4`. */
export function addressAtEnd(title: string): string | null {
  return /0x[0-9a-fA-F]{4}\u2026[0-9a-fA-F]{4}$/.exec(title)?.[0] ?? null;
}

/** In widths of a small letter. */
function roomOf(text: string): number {
  return text.length + CAPITAL * text.replace(/[^A-Z]/g, "").length;
}
