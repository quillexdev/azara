// Reads every text of the website like a strict editor: words that promise too much, values that
// differ between networks, components nobody has built, links that lead nowhere, odd characters.
// It also computes the examples again. See docs/08 sections 11 to 13, docs/12 section 6 and
// docs/13 section 6.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { computeEpoch, proofFor } from "@azara/protocol";
import { distributorAbi, factoryAbi } from "@azara/protocol/abi";
import { API_CODES } from "@azara/protocol/errors";
import { toFunctionSignature } from "viem";
import type { AbiFunction } from "viem";
import { expect, test } from "vitest";
import { HOLD_TEXT } from "@/lib/hold-text.ts";
import { PAGES } from "@/lib/pages.ts";
import { DOC_PAGES } from "./docs/index.ts";

const CONTENT = new URL("./", import.meta.url);
const REPOSITORY = new URL("../../../", CONTENT);
const read = (path: string, folder = CONTENT) => readFileSync(new URL(path, folder), "utf8");
/** What the first group of a pattern catches, for every match. */
const captures = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((match) => match[1] ?? "");

/** Which file each page shows. */
const FILES = new Map<string, string>([
  ...DOC_PAGES.map(({ slug }, i) => [i === 0 ? "/docs" : `/docs/${slug}`, `docs/${slug}.mdx`] as const),
  ["/security", "security.mdx"],
  ["/terms", "legal/terms.mdx"],
  ["/privacy", "legal/privacy.mdx"],
]);
const ROUTES = new Set<string>([...FILES.keys(), ...Object.values(PAGES)]);
const ON_GITHUB = ["/issues", "/releases", "/security/advisories/new"];
const LANGUAGES = ["json", "sh", "solidity", "text", "ts"];

// README.md is the contract with the web app, so whatever it doesn't list doesn't exist.
const COMPONENTS = captures(read("README.md"), /^\| `<(\w+)/gm);
const PLACEHOLDERS = captures(read("README.md"), /^\| `\{\{(\w+)\}\}`/gm);

const PROMISES = [
  "audit\\w*", "unaudited", "trustless\\w*", "guarantee\\w*", "risk-free", "secured?", "securely", "100%",
  "dividends?", "yields?", "apy", "investments?", "investors?", "profit shar\\w*",
];
const UNFINISHED = ["lorem", "dummy", "todo", "demo", "sample", "beta", "experimental"];

type Rule = [what: string, pattern: RegExp];

const WORDING: readonly Rule[] = [
  ["a word that promises too much", new RegExp(`\\b(?:${PROMISES.join("|")})(?!\\w)`, "gi")],
  ["a word that looks unfinished", new RegExp(`\\b(?:${UNFINISHED.join("|")})\\b`, "gi")],
  ["a character outside normal English typography", /[^\n -~]/g],
];

const NETWORK_VALUES: readonly Rule[] = [
  ["a value that differs between networks", /\b(?:4663|46630|testnet|mainnet|rehearsal|staging)\b/gi],
  ["the name of the network", /(?<!(?:affiliated with|part of) )\brobinhood\b/gi],
  // An address that repeats one digit is an example, and no real one.
  ["an address", /0x(?!(.)\1{39})[0-9a-f]{40}(?![0-9a-f])/gi],
  ["a website", /https?:\/\/(?!(?:getfoundry\.sh|rustup\.rs)\))[^\s)]+/g],
];

/** For the text between the code. */
const PROSE: readonly Rule[] = [
  ["an exclamation mark", /!/g],
  ["a dash instead of a new sentence", / --? /g],
  ["HTML", /<\/?[a-z]/g],
  ["an expression", /\{[^}]*\}|[{}]/g],
  ["a title, front matter or a heading that is too deep", /^(?:# |####|---$)/gm],
];

const broken = (text: string, rules: readonly Rule[]) =>
  rules.flatMap(([what, pattern]) => [...text.matchAll(pattern)].map((match) => `${what}: ${match[0]}`));

const withoutFences = (text: string) => text.replace(/^```[^]*?^```$/gm, "");
const withoutTemplates = (text: string) => text.replace(/\{`[^]*?`\}/g, "");
const proseOf = (text: string) => withoutTemplates(withoutFences(text)).replace(/`[^`\n]*`/g, "");
const headingsOf = (text: string) => captures(withoutFences(text), /^#{2,3} (.+)$/gm);
/** The ID that rehype-slug gives a heading of plain words. */
const idOf = (heading: string) => heading.toLowerCase().replace(/[^\w -]/g, "").replaceAll(" ", "-");

function leadsSomewhere(link: string): boolean {
  if (link.startsWith("https://")) return true; // NETWORK_VALUES says which ones are allowed
  const [path = "", id] = link.split("#");
  const file = FILES.get(path);
  if (id === undefined || file === undefined) return ROUTES.has(link);
  return headingsOf(read(file)).some((heading) => idOf(heading) === id);
}

function isOnGitHub(path: string): boolean {
  const [file] = captures(path, /^\/(?:blob|tree|commits)\/main\/(.+)$/g);
  return file === undefined ? ON_GITHUB.includes(path) : existsSync(new URL(file, REPOSITORY));
}

function problemsIn(text: string): string[] {
  const prose = proseOf(text);
  const fences = captures(text, /^```(.*)$/gm);
  const headings = headingsOf(text);
  const unless = (what: string, found: string[], isFine: (item: string, i: number) => boolean) =>
    found.filter((item, i) => !isFine(item, i)).map((item) => `${what}: ${item}`);
  return [
    ...broken(text, [...WORDING, ...NETWORK_VALUES]),
    ...broken(prose, PROSE),
    ...unless("an unknown component", captures(prose, /<([A-Z]\w*)/g), (name) => COMPONENTS.includes(name)),
    ...unless("an unknown placeholder", captures(text, /\{\{(\w*)\}\}/g), (name) => PLACEHOLDERS.includes(name)),
    ...broken(withoutTemplates(text), [["a placeholder outside of CodeBlock", /\{\{/g]]),
    ...unless("a code block in the wrong form", captures(text, /<CodeBlock\b(.*)$/gm), (rest) =>
      LANGUAGES.some((language) => new RegExp(`^ language="${language}" title="[^"]+">\\{\``).test(rest))),
    ...unless("a fence without a known language", fences, (language, i) =>
      i % 2 === 0 ? LANGUAGES.includes(language) : language === ""),
    ...unless("a dead link", captures(text, /\]\(([^)]*)\)/g), leadsSomewhere),
    ...unless("a dead link", captures(text, /<RepoLink\b(.*?)>/g), (rest) =>
      captures(rest, /^ path="([^"]+)"$/g).some(isOnGitHub)),
    ...unless("a heading with more than plain words", headings, (heading) => /^[\w ,.:'?-]+$/.test(heading)),
    ...unless("a heading that is there twice", headings, (heading, i) => headings.indexOf(heading) === i),
  ];
}

test("every page has a text, and every text has a page", () => {
  const files = readdirSync(CONTENT, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".mdx"));
  expect(files.sort()).toEqual([...FILES.values()].sort());
});

test.each([...FILES.values()])("%s follows every rule", (file) => {
  expect(problemsIn(read(file))).toEqual([]);
});

test("the list of guides follows every rule", () => {
  expect(problemsIn(DOC_PAGES.map(({ title, description }) => `${title}: ${description}`).join("\n"))).toEqual([]);
  for (const { slug, title, description } of DOC_PAGES) {
    expect(slug).toBe(idOf(title));
    expect(description).toMatch(/^[A-Z][^.]+\.$/);
  }
});

test.each([
  ["a promise", "Your payout is guaranteed."],
  ["an unfinished text", "TODO: write this."],
  ["a chain ID", "The chain ID is 4663."],
  ["the name of the network", "Azara runs on Robinhood Chain."],
  ["a real address", `Send it to 0x${"52fa8a7b".repeat(5)}.`],
  ["a long dash", "Payouts \u2014 for everyone"],
  ["a curly quote", "It\u2019s open."],
  ["an exclamation mark", "Claim now!"],
  ["a title", "# Overview"],
  ["front matter", "---\ntitle: Overview"],
  ["HTML", "It ends<br/>"],
  ["an expression", "It costs {price}."],
  ["an unknown component", "It costs <Price/>."],
  ["an unknown placeholder", '<CodeBlock language="sh" title="Try it">{`curl {{HOST}}`}</CodeBlock>'],
  ["a placeholder that nobody replaces", "Call `{{FACTORY}}`."],
  ["a code block without a title", '<CodeBlock language="sh">{`curl {{API_URL}}`}</CodeBlock>'],
  ["a fence without a language", "```\ncurl\n```"],
  ["a page that doesn't exist", "See [Prices](/prices)."],
  ["a heading that doesn't exist", "See [dust](/docs/faq#dust)."],
  ["a heading of a page that has none", "See [Claim](/claim#gas)."],
  ["a website that belongs in a component", "See [the source](https://github.com/)."],
  ["a file that doesn't exist", '<RepoLink path="/blob/main/LICENCE">License</RepoLink>'],
  ["a heading that is there twice", "## Limits\n\n## Limits"],
])("a text with %s breaks exactly one rule", (_, text) => {
  expect(problemsIn(text)).toHaveLength(1);
});

test.each(["README.md", "SECURITY.md"])("%s of the repository reads well and has no dead link", (file) => {
  const text = read(file, REPOSITORY);
  expect(broken(text, WORDING)).toEqual([]);
  const files = captures(text, /\]\((?!https:)([^)#]+)/g);
  expect(files.filter((path) => !existsSync(new URL(path, REPOSITORY)))).toEqual([]);
});

test("the examples show what the engine computes", () => {
  const { payouts, tree } = computeEpoch(new Uint8Array(readFileSync(new URL("engine/vectors/V2.ledger", REPOSITORY))));
  const guide = read("docs/how-shares-are-calculated.mdx");
  expect(guide).toContain(`{\`${read("engine/vectors/V2.result", REPOSITORY).trimEnd()}\`}`);
  for (const { account, weight, amount } of payouts) {
    const end = ` | ${[weight, amount].map((value) => value.toLocaleString("en-US")).join(" | ")} |`;
    const isRow = (line: string) => line.startsWith(`| \`${account.slice(0, 6)}\` |`) && line.endsWith(end);
    expect(guide.split("\n").filter(isRow)).toHaveLength(1);
  }
  const account = `0x${"1".repeat(40)}` as const;
  const amount = String(payouts.find((payout) => payout.account === account)?.amount);
  const proof = proofFor(tree, account);
  expect(read("docs/claim-without-this-website.mdx")).toContain(
    `{\`account ${account}\namount  ${amount}\nproof   ${JSON.stringify(proof)}\`}`,
  );
  expect(read("docs/api.mdx")).toContain(JSON.stringify({ account, amount, proof }, null, 2));
});

test("every call in the guides is one that the contracts have, and an issuer finds all of theirs", () => {
  const functions = [...distributorAbi, ...factoryAbi].filter((item): item is typeof item & AbiFunction => item.type === "function");
  const nameOf = (item: AbiFunction) => toFunctionSignature(item);
  const known = new Set(functions.flatMap((item) => {
    const answer = item.outputs.map(({ type }) => type).join(",");
    return item.stateMutability === "view" ? [`${nameOf(item)}(${answer})`] : [nameOf(item)];
  }));
  const calls = DOC_PAGES.flatMap(({ slug }) => captures(read(`docs/${slug}.mdx`), /\bcast (?:call|send) \S+[\s\\]*"([^"]+)"/g));
  expect(calls.length).toBeGreaterThan(5);
  expect(calls.filter((call) => !known.has(call))).toEqual([]);

  const guide = read("docs/roles-and-limits.mdx");
  const forIssuers = ["cancel(uint256)", "schedulePolicy(bytes32)", "scheduleRoles(address,address)"];
  expect(forIssuers.filter((call) => !guide.includes(`"${call}"`))).toEqual([]);
  const others = ["cancelScheduledPolicy()", "cancelScheduledRoles()", "applyRoles()", "transferOwnership(address)", "acceptOwnership()", "rescue(address,address,uint256)"];
  expect(others.filter((call) => !known.has(call) || !guide.includes(`\`${call}\``))).toEqual([]);
});

test("the guides explain every reason to hold a payout and every error code of the API", () => {
  const lifecycle = read("docs/lifecycle-of-an-epoch.mdx");
  expect(Object.values(HOLD_TEXT).filter((text) => !lifecycle.includes(`| ${text} |`))).toEqual([]);
  const guide = read("docs/api.mdx");
  expect(API_CODES.filter((code) => !guide.includes(`\`${code}\``))).toEqual([]);
});
