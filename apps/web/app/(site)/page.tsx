import type { Metadata } from "next";
import { cache, Suspense } from "react";
import type { ReactNode } from "react";
import { branchOf, DRAWN_PAYOUTS } from "@/components/branch/branch.ts";
import { EpochPlate } from "@/components/branch/epoch-plate.tsx";
import { HowItWorks } from "@/components/branch/how-it-works.tsx";
import { VALUES } from "@/components/content/values.ts";
import { Amount } from "@/components/ui/amount.tsx";
import { ButtonLink } from "@/components/ui/button-link.tsx";
import { CheckIcon, CrossIcon } from "@/components/ui/icons.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { api } from "@/lib/api.ts";
import { cx } from "@/lib/classes.ts";
import { countText, durationText } from "@/lib/format.ts";
import { PAGES, to } from "@/lib/pages.ts";
import { getSite } from "@/lib/site.ts";

export const metadata: Metadata = { alternates: { canonical: "/" } };

const CACHED = { revalidate: 60 };

/** Only what needs the API waits for it, and stays away when there is nothing to show. */
export default function HomePage() {
  return (
    <>
      <section className="page-width grid items-start gap-12 pt-12 pb-6 lg:grid-cols-2 lg:pb-12">
        <div className="grid justify-items-start gap-6 lg:pt-18">
          <h1 className="text-38 sm:text-56">Revenue payouts anyone can recompute.</h1>
          <p className="max-w-measure text-21 text-muted">
            Azara splits a project&apos;s revenue among its holders on Robinhood Chain. Two separate engines must agree on
            every payout before a claim can open.
          </p>
          <div className="mt-2 flex flex-wrap gap-3">
            <ButtonLink href={PAGES.create}>Create a distributor</ButtonLink>
            <ButtonLink href={PAGES.claim} variant="secondary">
              Check my payouts
            </ButtonLink>
          </div>
        </div>
        <Suspense fallback={<Skeleton className="aspect-4/5 w-full rounded-panel" />}>
          <LatestEpoch />
        </Suspense>
      </section>
      <Steps />
      <section className="border-y border-line bg-surface">
        <div className="page-width grid items-end gap-8 py-18 lg:grid-cols-[2fr_1fr]">
          <div className="grid gap-4">
            <h2 className="text-17 text-leaf">Check it yourself</h2>
            <p className="max-w-measure text-28 leading-[1.3] text-pretty">
              Every epoch publishes the exact file it was computed from. Your browser can download it, match its hash to the
              chain, and rebuild the result.
            </p>
          </div>
          <ButtonLink className="justify-self-start lg:justify-self-end" href={PAGES.verify} variant="secondary">
            Open the verifier
          </ButtonLink>
        </div>
      </section>
      <Suspense>
        <LiveNumbers />
      </Suspense>
      <Powers />
    </>
  );
}

// --------------------------------------------------------------- data

const getStats = cache(async () => {
  try {
    return await api.stats(CACHED);
  } catch (error) {
    console.error("the statistics could not be loaded:", error);
    return null;
  }
});

async function getLatestEpoch() {
  const latest = (await getStats())?.latestOpenEpoch ?? null;
  if (latest === null) return null;
  const { distributor, epochId } = latest;
  try {
    const [epoch, payouts] = await Promise.all([
      api.epoch(distributor, epochId, CACHED),
      api.payouts(distributor, epochId, { limit: DRAWN_PAYOUTS }, CACHED),
    ]);
    return { epoch, branch: branchOf(epoch, payouts.items) };
  } catch (error) {
    console.error("the latest epoch could not be loaded:", error);
    return null;
  }
}

/** The branch of the latest open epoch. Until there is one, the drawing explains how it works. */
async function LatestEpoch() {
  const latest = await getLatestEpoch();
  return latest === null ? <HowItWorks /> : <EpochPlate {...latest} />;
}

async function LiveNumbers() {
  const stats = await getStats();
  if (stats === null || stats.epochsOpened === 0) return null;
  return (
    <section aria-labelledby="numbers" className="page-width pt-18">
      <h2 className="sr-only" id="numbers">
        Live numbers
      </h2>
      <dl className="grid gap-x-18 gap-y-8 sm:grid-cols-[auto_1fr] lg:grid-cols-[auto_auto_1fr] lg:gap-0 lg:divide-x lg:divide-line">
        <Figure label="Distributors">{countText(stats.distributors)}</Figure>
        <Figure label="Epochs opened">{countText(stats.epochsOpened)}</Figure>
        <Figure className="sm:max-lg:col-span-2" label="Claimed">
          {/* Each asset has a line of its own. Side by side, two would fit and the third would be left over. */}
          <span className="grid">
            {stats.claimed.map(({ asset, amount }) => (
              <Amount asset={asset} key={asset.address} value={amount} />
            ))}
          </span>
        </Figure>
      </dl>
      <ButtonLink className="mt-4 -ml-4" href={PAGES.explore} variant="quiet">See all distributors</ButtonLink>
    </section>
  );
}

function Figure({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div className={cx("flex flex-col-reverse justify-end gap-1 lg:px-12 lg:first:pl-0 lg:last:pr-0", className)}>
      <dt className="text-15 text-muted">{label}</dt>
      <dd className="text-28 font-bold sm:text-38">{children}</dd>
    </div>
  );
}

// -------------------------------------------------------------- texts

const stepsFor = (assets: string) => [
  {
    title: "Revenue arrives",
    text: `Send ${assets} to the distributor's address. Any wallet or contract can fund it.`,
  },
  {
    title: "The period closes",
    text: "Each holder's share is based on their average balance across the whole period, so buying just before the count doesn't help.",
  },
  {
    title: "Two engines compute it",
    text: "The publisher proposes a result. The attester rebuilds the inputs from its own data source and must reach the same one.",
  },
  {
    title: "The issuer reviews",
    text: "The project has a fixed time to stop a wrong payout. It can't change who gets paid in that epoch.",
  },
  {
    title: "Recipients claim",
    text: "Claim every payout in one transaction, or let someone else pay the gas for you.",
  },
];

async function Steps() {
  const { config } = await getSite();
  return (
    <section className="page-width grid gap-8 py-18 lg:grid-cols-[1fr_2fr]">
      <div className="grid content-start justify-items-start gap-4">
        <h2 className="text-28 sm:text-38">How a payout happens</h2>
        <p className="max-w-measure text-muted">
          A distributor is the contract that holds a project&apos;s payout funds. Each payout round is called an epoch.
        </p>
        <ButtonLink className="-ml-4" href={to(`${PAGES.docs}#the-words-used-here`)} variant="quiet">The words used here</ButtonLink>
      </div>
      <ol>
        {stepsFor(VALUES.assets(config)).map(({ title, text }, index) => (
          <li className="grid gap-x-6 gap-y-2 border-t border-line py-6 last:border-b sm:grid-cols-[1.5rem_13rem_1fr]" key={title}>
            <span aria-hidden="true" className="text-21 text-muted">
              {index + 1}
            </span>
            <h3 className="text-21 leading-[1.4]">{title}</h3>
            <p className="max-w-measure">{text}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

async function Powers() {
  const { config } = await getSite();
  const delay = config === null ? "a fixed time" : durationText(config.limits.roleDelay);
  const rows = [
    ["Stop an epoch during its review period", "Withdraw the payout asset"],
    [`Schedule new rules, announced to everyone ${delay} ahead`, "Change rules without that delay"],
    ["Schedule new operators, with the same delay", "Pause or block claims that are open"],
  ];
  return (
    <section className="page-width grid gap-8 pt-18">
      <h2 className="text-28 sm:text-38">What the issuer can and can&apos;t do</h2>
      <table className="w-full table-fixed border-collapse text-left align-top [&_td]:py-4 [&_td]:align-top [&_td:first-child]:pr-6 [&_td:last-child]:pl-6 [&_th]:pb-3 [&_th:last-child]:pl-6">
        <thead>
          <tr className="border-b border-line-strong">
            <th scope="col">
              <CheckIcon className="mr-2 inline align-[-0.25em] text-leaf" />
              Can
            </th>
            <th className="border-l border-line" scope="col">
              <CrossIcon className="mr-2 inline align-[-0.25em] text-danger" />
              Can&apos;t
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([can, cannot]) => (
            <tr className="border-b border-line" key={can}>
              <td>{can}</td>
              <td className="border-l border-line">{cannot}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="max-w-measure text-muted">
        New rules can name other recipients, even the issuer itself. If an issuer replaces both operators, they control future
        payouts after the delay. Pending changes appear at the top of the distributor&apos;s page.
      </p>
    </section>
  );
}
