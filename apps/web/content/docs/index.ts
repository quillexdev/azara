// The guides in the order of the menu. Each slug is the name of an MDX file next to this one.

export type DocPage = {
  readonly slug: string;
  readonly title: string;
  readonly description: string;
};

export const DOC_PAGES = [
  {
    slug: "overview",
    title: "Overview",
    description: "What Azara does, how revenue becomes a payout, and what an issuer can and can't do.",
  },
  {
    slug: "how-shares-are-calculated",
    title: "How shares are calculated",
    description: "The formula behind every payout, with an example you can work out by hand.",
  },
  {
    slug: "lifecycle-of-an-epoch",
    title: "Lifecycle of an epoch",
    description: "Every status an epoch can have, what moves it on, and what happens when something stops it.",
  },
  {
    slug: "roles-and-limits",
    title: "Roles and limits",
    description: "Who can do what to a distributor, how long changes wait, and which limits apply.",
  },
  {
    slug: "fund-from-a-contract-or-launchpad",
    title: "Fund from a contract or launchpad",
    description: "How to send revenue to a distributor from a wallet, a contract or a launchpad.",
  },
  {
    slug: "recompute-from-the-command-line",
    title: "Recompute from the command line",
    description: "Check a payout on your own computer against the root that is stored on chain.",
  },
  {
    slug: "claim-without-this-website",
    title: "Claim without this website",
    description: "How to claim with nothing but the ledger file, the command line and a block explorer.",
  },
  {
    slug: "api",
    title: "API",
    description: "Read distributors, epochs, payouts, proofs and ledgers over HTTP.",
  },
  {
    slug: "contracts-and-addresses",
    title: "Contracts and addresses",
    description: "What each contract does, where it is, and how to check that a distributor is genuine.",
  },
  {
    slug: "faq",
    title: "FAQ",
    description: "Short answers about operators, shares, dust, failed claims and what happens if Azara stops.",
  },
] as const satisfies readonly DocPage[];

export type DocSlug = (typeof DOC_PAGES)[number]["slug"];
