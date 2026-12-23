/** Gives the dates in a sentence the spaces that the site writes, at which no line breaks. */
export function withSolidDates(sentence: string): string {
  return sentence.replace(/(\d{1,2}) ([A-Z][a-z]{2}) (\d{4})/g, "$1\u00a0$2\u00a0$3");
}
