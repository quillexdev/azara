// What must never stand on a page or in a file of the website. See docs/12 section 6 and docs/13.

export type Passage = { page: string; text: string };

/** What others have written into our pages. Azara can't answer for these words, or for where these links lead. */
export type Strangers = { texts: ReadonlySet<string>; links: ReadonlySet<string> };

/** Words that claim more than anybody can keep, and words that only an unfinished page has. */
const FORBIDDEN = new RegExp(
  `\\b(?:${[
    "audit\\w*", "unaudited", "trustless\\w*", "guarantee\\w*", "risk-free", "apy", "dividends?", "profit[ -]shar\\w*",
    "lorem", "dummy", "todo", "beta",
  ].join("|")})\\b`, "gi",
);
/** Words that can be right. Whoever reads the result looks at each of them. */
const DOUBTFUL = /\b(?:demo|sample|yields?|investments?|investors?|secured?|securely)\b|\b100%/gi;

/** Common words of the language that the specification was written in. None of them is an English word. */
const INDONESIAN = /\b(?:yang|dan|untuk|tidak|dengan|adalah|dari|atau|belum|sudah|akan|klaim|dompet|jaringan|kontrak|pemilik|halaman|alamat|periode|silakan|anda|kami|gagal|berhasil)\b/gi;
/** Letters that don't belong to the Latin alphabet. */
const FOREIGN_LETTERS = /(?!\p{Script=Latin})\p{L}+/gu;

const SHORTEST_SECRET = 16;
const KEY_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{36}\b/,
  /\bpostgres(?:ql)?:\/\/[^\s"'`/]+:[^\s"'`/]+@/,
  // An RPC or an API that takes its key as a part of the address. Hashes and addresses of the chain are none.
  /\bhttps?:\/\/[^\s"'`<>\\]*?(?:[?&](?:api[-_]?key|key|token|dkey)=|\/)(?!0x)(?=[A-Za-z_-]*[0-9])(?=[0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}(?=["'`\s\\?&]|$)/i,
];

const find = (passages: readonly Passage[], pattern: RegExp): string[] => [
  ...new Set(passages.flatMap(({ page, text }) => (text.match(pattern) ?? []).map((word) => `"${word}" on ${page}: ${text.slice(0, 200)}`))),
];

export const findForbidden = (passages: readonly Passage[]): string[] => find(passages, FORBIDDEN);
export const findDoubtful = (passages: readonly Passage[]): string[] => find(passages, DOUBTFUL);
export const findOtherLanguages = (passages: readonly Passage[]): string[] => [...find(passages, INDONESIAN), ...find(passages, FOREIGN_LETTERS)];

/** Which of these values a file gives away. Says only the names, because the findings are public. */
export function findSecrets(file: string, variables: Readonly<Record<string, string | undefined>>): string[] {
  const text = file.toLowerCase();
  const known = Object.entries(variables).filter(([name, value = ""]) => {
    const isSecret = /KEY|SECRET|PASSWORD|MNEMONIC|TOKEN|DATABASE/.test(name) && value.length >= SHORTEST_SECRET;
    return isSecret && text.includes(value.toLowerCase().replace(/^0x/, ""));
  });
  return [...known.map(([name]) => `the value of ${name}`), ...KEY_PATTERNS.filter((pattern) => pattern.test(file)).map((pattern) => `something like ${pattern.source}`)];
}

/** For example `/d/[address]/epochs/[id]`, so that a few pages can stand for thousands. */
export const kindOf = (path: string): string => path.replace(/\/0x[0-9a-fA-F]{40}(?=\/|$)/g, "/[address]").replace(/\/\d+(?=\/|$)/g, "/[id]");

/** The same page has the same address, wherever a link jumps to in it. */
export function withoutHash(href: string): string {
  const url = new URL(href);
  url.hash = "";
  return url.href;
}

/** What is left of a file without these texts. The longest go first, because one can be a part of another. */
export const withoutTexts = (file: string, texts: ReadonlySet<string>): string =>
  [...texts].filter((text) => text !== "").sort((a, b) => b.length - a.length).reduce((rest, text) => rest.replaceAll(text, ""), file);

/** An address can stand on a page as it is, and without its beginning and its last slash. */
export function listStrangers(names: readonly string[], addresses: readonly string[]): Strangers {
  const shown = addresses.map((address) => address.replace(/^https?:\/\//i, "").replace(/\/$/, ""));
  return {
    texts: new Set([...names, ...addresses, ...shown].map((text) => text.replace(/\s+/g, " ").trim())),
    links: new Set(addresses.filter((address) => URL.canParse(address)).map(withoutHash)),
  };
}
