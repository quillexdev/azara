// Everything the API says and accepts, as Zod schemas. The API builds its OpenAPI
// document from them, the website parses what it receives with them, and the acceptance
// suites check live answers against them. See docs/07.
//
// Token amounts, weights and block numbers are decimal strings. Times are Unix seconds.
// Addresses are lowercase.
import { z } from "zod";
import { API_CODES, HOLD_CODES } from "./errors.ts";
import { address, amount, count, hash, seconds } from "./fields.ts";
import { policySchema } from "./policy.ts";
import type { Address, Hex } from "./types.ts";

/** The block an answer describes. */
const asOf = { asOfBlock: amount, asOfTime: seconds };

function pageOf<T extends z.ZodType>(item: T) {
  return z.object({ items: z.array(item), nextCursor: z.string().nullable(), ...asOf });
}

export const errorResponse = z.object({
  error: z.object({
    code: z.enum(API_CODES),
    message: z.string(),
    /** For TOKEN_NOT_ELIGIBLE: which rule the token breaks. */
    reason: z.string().optional(),
    requestId: z.string(),
  }),
});

// --------------------------------------------------------------- site

export const assetSchema = z.object({
  /** The zero address stands for ETH. */
  address,
  symbol: z.string(),
  name: z.string(),
  decimals: z.number().int().min(0).max(255),
});

/** Plain text, so that nobody who gets at it can bring a link or a script into the website. */
export const noticeSchema = z.object({ text: z.string().min(1).max(600), since: seconds });

export const configResponse = z.object({
  env: z.enum(["rehearsal", "staging", "production"]),
  chainId: z.number().int(),
  factory: address,
  /** False until the newest factory has code. Until then, only distributors of older ones are listed. */
  contractsReady: z.boolean(),
  siteOpen: z.boolean(),
  /** What everybody has to know at the moment, for example during an incident. */
  notice: noticeSchema.nullable(),
  explorerUrl: z.url().nullable(),
  /** The operators that a new distributor gets. Null until they are known. */
  operators: z.object({ publisher: address, attester: address }).nullable(),
  /** `maxPool` is the most that one epoch pays out. */
  assets: z.array(assetSchema.extend({ maxPool: amount })),
  /** Allowed values of `periodSeconds`. */
  periods: z.array(seconds),
  limits: z.object({
    roleDelay: seconds,
    staleAfter: seconds,
    minReviewPeriod: seconds,
    maxReviewPeriod: seconds,
    minClaimWindow: seconds,
    maxClaimWindow: seconds,
    /** How far `startAt` may lie in the past or the future. */
    startRange: seconds,
    maxShares: count,
    maxExcluded: count,
    maxTransfers: count,
    maxRecipients: count,
  }),
  version: z.string(),
  commit: z.string(),
});

export const statsResponse = z.object({
  distributors: count,
  epochsOpened: count,
  claimed: z.array(z.object({ asset: assetSchema, amount })),
  /** The open epoch that opened last. The home page draws it, and /status names it. */
  latestOpenEpoch: z.object({ distributor: address, epochId: count, claimableAt: seconds }).nullable(),
  ...asOf,
});

// ------------------------------------------------------- distributors

export const epochStatusSchema = z.enum(["proposed", "stale", "review", "open", "ended", "cancelled", "closed"]);

/** Who gets paid. Unknown while nobody has published the policy behind the hash. */
export const recipientsSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("holders"), token: assetSchema }),
  z.object({ kind: z.literal("fixed"), count }),
  z.object({ kind: z.literal("unknown") }),
]);

export const distributorSummarySchema = z.object({
  address,
  /** Set by the issuer. */
  name: z.string().nullable(),
  asset: assetSchema,
  recipients: recipientsSchema,
  claimed: amount,
  lastEpoch: z.object({ id: count, status: epochStatusSchema, periodEnd: seconds }).nullable(),
  /** When the current period closes. Null while the policy is unknown. */
  nextPeriodEnd: seconds.nullable(),
  createdAt: seconds,
});

export const distributorsResponse = pageOf(distributorSummarySchema);

export const distributorResponse = z.object({
  address,
  factory: address,
  owner: address,
  pendingOwner: address.nullable(),
  asset: assetSchema,
  profile: z
    .object({ name: z.string(), description: z.string(), website: z.url().nullable(), updatedAt: seconds })
    .nullable(),
  /** The nonce the next signed profile has to carry. */
  profileNonce: amount,
  operators: z.object({
    publisher: address,
    attester: address,
    /** Both are Azara's operators of today. Its engines serve no others. */
    azara: z.boolean(),
    /** At least one of them was Azara's, and Azara has replaced it. The issuer should do the same. */
    retired: z.boolean(),
  }),
  reviewPeriod: seconds,
  claimWindow: seconds,
  roleDelay: seconds,
  staleAfter: seconds,
  startAt: seconds,
  policyHash: hash,
  policy: policySchema.nullable(),
  recipients: recipientsSchema,
  pendingPolicy: z
    .object({ policyHash: hash, effectiveAt: seconds, policy: policySchema.nullable(), recipients: recipientsSchema })
    .nullable(),
  pendingOperators: z.object({ publisher: address, attester: address, effectiveAt: seconds }).nullable(),
  totals: z.object({
    received: amount,
    claimed: amount,
    /** Promised to recipients who haven't claimed yet. */
    waiting: amount,
    available: amount,
  }),
  /** The period that is running or waiting to be computed. Null while the policy is unknown. */
  nextEpoch: z
    .object({
      periodStart: seconds,
      periodEnd: seconds,
      periodsCovered: count,
      pool: amount,
      minPool: amount,
      belowMinimum: z.boolean(),
      /** Why the periods named here join the one after them. Null while they can still get an epoch of their own. */
      rolledOver: z.enum(["TOO_LITTLE", "NO_RECIPIENTS"]).nullable(),
    })
    .nullable(),
  hold: z.object({ code: z.enum(HOLD_CODES), periodStart: seconds, epochId: count.nullable() }).nullable(),
  /** Progress of reading the token's history. Null once it is complete. */
  indexing: z.object({ token: address, percent: z.number().min(0).max(100) }).nullable(),
  splitters: z.array(
    z.object({
      address,
      beneficiary: address,
      shareBps: count,
      totalReceived: amount,
      totalShared: amount,
      createdTx: hash,
    }),
  ),
  epochCount: count,
  maxPool: amount,
  sourceVerified: z.boolean(),
  createdAt: seconds,
  createdTx: hash,
  ...asOf,
});

export const fundingsResponse = pageOf(
  z.object({
    txHash: hash,
    logIndex: count,
    from: address,
    amount,
    /** Set when the funds came through a splitter. */
    splitter: z.object({ address, shareBps: count }).nullable(),
    blockNumber: amount,
    at: seconds,
  }),
);

// ------------------------------------------------------------- epochs

const epochCommon = {
  id: count,
  status: epochStatusSchema,
  periodStart: seconds,
  periodEnd: seconds,
  /** More than one after a period with too little to pay out. */
  periodsCovered: count,
  pool: amount,
  total: amount,
  claimed: amount,
  recipients: count,
  claimedCount: count,
  proposedAt: seconds,
  claimableAt: seconds.nullable(),
  expiresAt: seconds.nullable(),
  /** Set on the first epoch by new rules: the last epoch before it, which went by other ones. Cancelled epochs don't count as that one. */
  rulesChangedAfter: count.nullable(),
};

export const epochsResponse = pageOf(z.object(epochCommon));

/** `unknown` when an operator has installed an engine whose build nobody has described. */
export const engineLevelSchema = z.enum(["rust", "rattle-safe", "rattle-proved", "unknown"]);

export const epochResponse = z.object({
  distributor: address,
  distributorName: z.string().nullable(),
  asset: assetSchema,
  ...epochCommon,
  root: hash,
  dataHash: hash,
  policyHash: hash,
  policy: policySchema.nullable(),
  /** Who gets paid by `policy`. The distributor can have other rules by now. */
  payees: recipientsSchema,
  dust: amount,
  startBlock: amount,
  endBlock: amount,
  dataUri: z.string(),
  /** Size of the ledger, or null when Azara doesn't have the file. */
  ledgerBytes: count.nullable(),
  tx: z.object({
    propose: hash,
    attest: hash.nullable(),
    cancel: hash.nullable(),
    close: hash.nullable(),
  }),
  cancelledBy: z.enum(["issuer", "publisher", "attester", "anyone"]).nullable(),
  cancelledAt: seconds.nullable(),
  /** What the attester checked. Null until it has looked, and for other operators. */
  review: z
    .object({
      verdict: z.enum(["attested", "rechecking", "cancelled"]),
      checks: z.array(z.object({ id: z.string(), passed: z.boolean(), detail: z.string() })),
      checkedAt: seconds,
    })
    .nullable(),
  engines: z.object({ publisher: z.string().nullable(), attester: z.string().nullable(), attesterLevel: engineLevelSchema }),
  ...asOf,
});

const claimSchema = z.object({ txHash: hash, sentTo: address, at: seconds });

/** Largest payout first. */
export const payoutsResponse = pageOf(
  z.object({ account: address, weight: amount, amount, treeIndex: count, claim: claimSchema.nullable() }),
);

export const proofResponse = z.object({ account: address, amount, proof: z.array(hash) });

export const payoutStatusSchema = z.enum(["claimable", "upcoming", "claimed", "expired"]);

export const accountPayoutsResponse = pageOf(
  z.object({
    distributor: address,
    distributorName: z.string().nullable(),
    asset: assetSchema,
    epochId: count,
    status: payoutStatusSchema,
    amount,
    claimableAt: seconds.nullable(),
    expiresAt: seconds.nullable(),
    /** Only for payouts that can be claimed now. */
    proof: z.array(hash).nullable(),
    claim: claimSchema.nullable(),
  }),
);

// ------------------------------------------------------------- tokens

export const preflightReasonSchema = z.enum(["NOT_ERC20", "CAPACITY", "BALANCES_DONT_RECONCILE"]);

export const preflightResponse = z.object({
  /** Null when the address isn't an ERC-20 token. */
  token: assetSchema.nullable(),
  /** True when at least one period in `projections` fits. */
  eligible: z.boolean(),
  reasons: z.array(preflightReasonSchema),
  totalSupply: amount.nullable(),
  transfers24h: count.nullable(),
  projections: z.array(z.object({ periodSeconds: seconds, transfers: count, fits: z.boolean() })),
  /** Contracts that hold the token. The issuer decides which ones to exclude. */
  contracts: z.array(
    z.object({ address, name: z.string().nullable(), balance: amount, shareOfSupplyBps: count, isBurn: z.boolean() }),
  ),
  /**
   * Where `contracts` were looked for. `active-accounts` when nobody could name the largest
   * holders. Then a contract that hasn't moved the token in the last 24 hours is missing.
   */
  contractsAmong: z.enum(["largest-holders", "active-accounts"]),
  ...asOf,
});

// ------------------------------------------------------------- status

/** What a build proves about the attester's engine. See docs/05 section 7. */
export const verdictSchema = z.object({
  level: engineLevelSchema,
  engineSha256: z.string(),
  sourceCommit: z.string(),
  rattleCommit: z.string().nullable(),
  axioms: z.array(z.string()),
  provedAt: z.string().nullable(),
  properties: z.array(z.object({ id: z.string(), statement: z.string(), status: z.enum(["proved", "tested"]) })),
});

export const statusResponse = z.object({
  overall: z.enum(["operational", "delayed", "down"]),
  contractsReady: z.boolean(),
  chainId: z.number().int(),
  latestBlock: amount,
  safeBlock: amount,
  services: z.array(
    z.object({
      name: z.enum(["api", "indexer", "publisher", "attester"]),
      /** `waiting` until the contracts exist. */
      state: z.enum(["ok", "waiting", "delayed", "down"]),
      lastSeen: seconds,
      version: z.string(),
    }),
  ),
  indexerLagSeconds: count,
  heldEpochs: count,
  attesterRpcIndependent: z.boolean(),
  engine: verdictSchema,
  metrics: z.object({ recomputeMatches: count, recomputeChecks: count, onTimeEpochs: count, totalEpochs: count }),
});

// ------------------------------------------------------------- launch

export { costsSchema, gateSchema, launchResponse, launchStepSchema, peerLaunchResponse } from "./launch.ts";
export type { Costs, Gate, LaunchResponse, LaunchStep, PeerLaunchResponse } from "./launch.ts";

// ----------------------------------------------------------- requests

export const policyCreatedResponse = z.object({ policyHash: hash });

const signed = {
  nonce: amount,
  /** At most ten minutes ahead. */
  deadline: seconds,
  signature: z.string().regex(/^0x([0-9a-f]{2})+$/, "must be hex") as unknown as z.ZodType<Hex, Hex>,
};

export const profileRequest = z.strictObject({
  name: z.string().min(1).max(40),
  description: z.string().max(280),
  /** Empty, or an https address. */
  website: z.union([z.literal(""), z.url({ protocol: /^https$/ })]),
  ...signed,
});

export const retryRequest = z.strictObject({
  /** The start of the period to propose again. The nonce is the ID of the epoch the issuer stopped. */
  periodStart: seconds,
  ...signed,
});

export const acceptedResponse = z.object({ ok: z.literal(true) });

/** What an issuer signs, as EIP-712 typed data. Every number is a uint256. */
export const SIGNATURE_TYPES = {
  Profile: [
    { name: "name", type: "string" },
    { name: "description", type: "string" },
    { name: "website", type: "string" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
  Retry: [
    { name: "periodStart", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
} as const;

export function signatureDomain(chainId: number, distributor: Address) {
  return { name: "Azara", version: "1", chainId, verifyingContract: distributor } as const;
}

// -------------------------------------------------------------- types

export type Asset = z.infer<typeof assetSchema>;
export type Notice = z.infer<typeof noticeSchema>;
export type ConfigResponse = z.infer<typeof configResponse>;
export type StatsResponse = z.infer<typeof statsResponse>;
export type EpochState = z.infer<typeof epochStatusSchema>;
export type Recipients = z.infer<typeof recipientsSchema>;
export type DistributorSummary = z.infer<typeof distributorSummarySchema>;
export type DistributorsResponse = z.infer<typeof distributorsResponse>;
export type DistributorResponse = z.infer<typeof distributorResponse>;
export type FundingsResponse = z.infer<typeof fundingsResponse>;
export type EpochsResponse = z.infer<typeof epochsResponse>;
export type EpochResponse = z.infer<typeof epochResponse>;
export type EngineLevel = z.infer<typeof engineLevelSchema>;
export type PayoutsResponse = z.infer<typeof payoutsResponse>;
export type ProofResponse = z.infer<typeof proofResponse>;
export type PayoutStatus = z.infer<typeof payoutStatusSchema>;
export type AccountPayoutsResponse = z.infer<typeof accountPayoutsResponse>;
export type PreflightResponse = z.infer<typeof preflightResponse>;
export type PreflightReason = z.infer<typeof preflightReasonSchema>;
export type Verdict = z.infer<typeof verdictSchema>;
export type StatusResponse = z.infer<typeof statusResponse>;
export type ProfileRequest = z.infer<typeof profileRequest>;
export type RetryRequest = z.infer<typeof retryRequest>;
export type ErrorResponse = z.infer<typeof errorResponse>;
