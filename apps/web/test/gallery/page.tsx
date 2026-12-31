// Only for checks on the workbench: every component in all of its states, with the made-up data of
// the fixture. `pictures.mjs --gallery` adds it to the app for one build. It is never deployed.
import type { EpochResponse } from "@azara/protocol/api";
import { notFound } from "next/navigation";
import { Fragment } from "react";
import type { ReactNode } from "react";
import { branchOf, DRAWN_PAYOUTS } from "@/components/branch/branch.ts";
import { BranchView } from "@/components/branch/branch-view.tsx";
import { EpochPlate } from "@/components/branch/epoch-plate.tsx";
import { HowItWorks } from "@/components/branch/how-it-works.tsx";
import { PolicyDiff } from "@/components/domain/policy-diff.tsx";
import { PolicySentence } from "@/components/domain/policy-sentence.tsx";
import { recipientsText } from "@/components/domain/policy-text.ts";
import { EpochStatus } from "@/components/domain/statuses.tsx";
import { TransactionStatus } from "@/components/domain/transaction-status.tsx";
import { elements } from "@/components/mdx/elements.tsx";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { Amount } from "@/components/ui/amount.tsx";
import { ButtonLink } from "@/components/ui/button-link.tsx";
import { Button } from "@/components/ui/button.tsx";
import { CodeBlock } from "@/components/ui/code-block.tsx";
import { Countdown } from "@/components/ui/countdown.tsx";
import { DataTable } from "@/components/ui/data-table.tsx";
import { EmptyState } from "@/components/ui/empty-state.tsx";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { HashCompare } from "@/components/ui/hash-compare.tsx";
import { QrCode } from "@/components/ui/qr-code.tsx";
import { Skeleton, SkeletonLines } from "@/components/ui/skeleton.tsx";
import { Timeline } from "@/components/ui/timeline.tsx";
import { api } from "@/lib/api.ts";
import { WALLET_TEXT } from "@/lib/errors.ts";
import { bpsText, dayText, percentText } from "@/lib/format.ts";
import { PAGES } from "@/lib/pages.ts";
import { VISITOR } from "@/test/fixture-api.mjs";
import { ClaimDemo, FormDemo, OverlayDemo, RecomputeDemo, WizardDemo } from "./demos.tsx";

const HASH = `0x${"5a7b".repeat(16)}` as const;
/** As remark-gfm writes it for a column that is aligned to the right. */
const RIGHT = { style: { textAlign: "right" } } as const;

function Show({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-6 border-t border-line pt-6">
      <h2 className="text-21">{title}</h2>
      {children}
    </section>
  );
}

async function branchFor({ distributor, id }: EpochResponse) {
  const [epoch, payouts] = await Promise.all([
    api.epoch(distributor, id), api.payouts(distributor, id, { limit: DRAWN_PAYOUTS }),
  ]);
  return branchOf(epoch, payouts.items);
}

async function load() {
  const [{ items }, { items: own }] = await Promise.all([api.distributors({ limit: 100 }), api.distributors({ owner: VISITOR })]);
  const named = async (start: string) => {
    const found = [...items, ...own].find((item) => item.name?.startsWith(start));
    if (found === undefined) throw new Error(`the fixture has no ${start}`);
    return await api.distributor(found.address);
  };
  const [rose, fern, sage, solo, giant, larkspur, primrose, juniper] = await Promise.all([
    named("Rose Garden"), named("The Fern"), named("Sage Collective"), named("Solo"), named("Giantsequoia"),
    named("Larkspur"), named("Primrose"), named("Juniper"),
  ]);
  const epochs = await Promise.all([
    api.epoch(rose.address, 6), api.epoch(rose.address, 7), api.epoch(fern.address, 1), api.epoch(sage.address, 38), api.epoch(solo.address, 1),
    api.epoch(giant.address, 1),
  ]);
  const open = (await api.accountPayouts(VISITOR, { limit: 100 })).items.filter(({ expiresAt }) => (expiresAt ?? 0) > Date.now() / 1_000);
  return {
    rows: [...items.slice(0, 12), ...own.filter(({ name }) => name?.length === 40)], rose, fern, sage, changing: [fern, larkspur, juniper, primrose], epochs, branches: await Promise.all(epochs.map(branchFor)),
    claimable: open.find(({ status }) => status === "claimable"), claimed: open.find(({ status }) => status === "claimed"),
  };
}

export default async function Gallery({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const { show } = await searchParams;
  if (show === "missing") notFound();
  if (show === "broken") throw new Error("a page that breaks");
  const { rows, rose, fern, sage, changing, epochs, branches, claimable, claimed } = await load();
  const [roseEpoch, , fernEpoch, , , giantEpoch] = epochs;
  const [full, review, medium, small, single, giant] = branches;
  if (full === undefined || review === undefined || medium === undefined || small === undefined || single === undefined || giant === undefined) return null;
  const { H2, H3, P, Ul, A, Table, Thead, Tr, Th, Td, Code } = {
    H2: elements.h2, H3: elements.h3, P: elements.p, Ul: elements.ul, A: elements.a, Table: elements.table,
    Thead: elements.thead, Tr: elements.tr, Th: elements.th, Td: elements.td, Code: elements.code,
  };
  const at = roseEpoch.periodEnd;
  return (
    <div className="page-width grid gap-18 py-12">
      <h1 className="text-38">Every component</h1>

      <Show title="Button">
        <div className="flex flex-wrap items-start gap-4">
          <Button>Claim 3 payouts</Button>
          <Button variant="secondary">Copy funding address</Button>
          <Button variant="quiet">Disconnect</Button>
          <Button variant="danger">Stop this epoch</Button>
          <Button isLoading>Claim 3 payouts</Button>
          <ButtonLink href={PAGES.create}>Create a distributor</ButtonLink>
          <Button disabledReason="Contracts aren't live on this network yet.">Create distributor</Button>
        </div>
      </Show>

      <Show title="Amount, address, dates and tags">
        <ul className="grid gap-2">
          {["1", "1000000000000", "1234567890123456789", "98765432109876543210987", "0", "123456789012345678901234567890"].map((value) => (
            <li key={value}>
              <Amount asset={rose.asset} value={value} />
            </li>
          ))}
        </ul>
        <div>
          <AddressChip address={rose.address} label="Distributor address" />
          <br />
          <AddressChip address={rose.address} isFull label="Funding address" />
        </div>
        <p>
          The epoch closes in <Countdown className="font-medium" doneText="now" to={at + 40 * 86_400} />. See{" "}
          <ExternalLink href="https://example.com">the transaction</ExternalLink>.
        </p>
        <QrCode className="size-44" label="Funding address as a QR code" text={`ethereum:${rose.address}@46630`} />
        <div className="flex flex-wrap gap-x-6 gap-y-3">
          {(["proposed", "stale", "review", "open", "ended", "cancelled", "closed"] as const).map((status) => (
            <EpochStatus key={status} status={status} />
          ))}
        </div>
      </Show>

      <Show title="BranchView">
        <div className="grid gap-12 md:grid-cols-2">
          <EpochPlate branch={full} epoch={roseEpoch} />
          <HowItWorks />
          <EpochPlate branch={giant} epoch={giantEpoch} />
          <BranchView branch={full} visitor={VISITOR} />
          <BranchView branch={full} recompute={{ leaves: 0.4, tree: 0, isMatch: null }} />
          <BranchView branch={full} recompute={{ leaves: 1, tree: 1, isMatch: true }} />
          <BranchView branch={full} recompute={{ leaves: 1, tree: 1, isMatch: false }} />
          <BranchView branch={review} visitor={VISITOR} />
          <BranchView branch={medium} visitor={VISITOR} />
          <BranchView branch={small} />
          <BranchView branch={single} />
          <RecomputeDemo branch={medium} dataHash={fernEpoch.dataHash} />
        </div>
      </Show>

      <Show title="Timeline">
        <Timeline
          items={[
            { label: "Period closed", at, state: "done" },
            { label: "Proposed", at: at + 95, state: "done", transaction: HASH },
            { label: "Attested", at: at + 235, state: "done", transaction: HASH },
            { label: "Claims open", at: at + 86_635, state: "current" },
            { label: "Claims end", at: at + 30 * 86_400, state: "upcoming" },
          ]}
          label="Epoch 6"
        />
        <Timeline
          items={[
            { label: "Period closed", at, state: "done" },
            { label: "Proposed", at: at + 95, state: "done", transaction: HASH },
            { label: "Cancelled by the attester: results didn't match", at: at + 235, state: "stopped", transaction: HASH },
          ]}
          label="Epoch 5"
        />
      </Show>

      <Show title="DataTable">
        <DataTable
          caption="Distributors"
          columns={[
            { header: "Distributor", isTitle: true, cell: ({ name, address }) => (name === null ? <AddressChip address={address} /> : <span className="font-medium">{name}</span>) },
            { header: "Recipients", cell: ({ recipients }) => recipientsText(recipients) },
            { header: "Claimed", isNumber: true, cell: ({ asset, claimed }) => <Amount asset={asset} isCompact value={claimed} /> },
            { header: "Last epoch", cell: ({ lastEpoch }) => (lastEpoch === null ? "None yet" : <EpochStatus status={lastEpoch.status} />) },
            { header: "Next epoch", isNumber: true, cell: ({ nextPeriodEnd }) => (nextPeriodEnd === null ? "Unknown" : dayText(nextPeriodEnd)) },
          ]}
          rowKey={({ address }) => address}
          rows={rows}
        />
      </Show>

      <Show title="PolicySentence and PolicyDiff">
        {[rose, sage, fern].map(({ address, policy, recipients, asset }) => (
          <PolicySentence asset={asset} key={address} policy={policy} recipients={recipients} />
        ))}
        <PolicySentence asset={rose.asset} isFull policy={rose.policy} recipients={rose.recipients} />
        <PolicySentence asset={rose.asset} policy={null} recipients={{ kind: "unknown" }} />
        {changing.map(({ address, asset, policy, recipients, pendingPolicy: next }) => (
          policy !== null && next !== null && next.policy !== null && (
            <PolicyDiff after={{ policy: next.policy, recipients: next.recipients }} asset={asset} before={{ policy, recipients }} key={address} />
          )
        ))}
        {/* Back from a fixed list to the holders. */}
        {changing.slice(2, 3).map(({ address, asset, policy, recipients, pendingPolicy: next }) => (
          policy !== null && next !== null && next.policy !== null && (
            <PolicyDiff after={{ policy, recipients }} asset={asset} before={{ policy: next.policy, recipients: next.recipients }} isDone key={address} />
          )
        ))}
      </Show>

      <Show title="HashCompare">
        <div className="grid gap-12 md:grid-cols-2">
          <HashCompare first={{ label: "On chain", hash: HASH }} second={{ label: "Computed in this browser", hash: HASH }} />
          <HashCompare
            first={{ label: "On chain", hash: HASH }}
            second={{ label: "Computed in this browser", hash: `0x${"5a7b".repeat(3)}${"c3d1".repeat(13)}` }}
          />
        </div>
      </Show>

      <Show title="TransactionStatus">
        <div className="grid gap-6">
          <TransactionStatus state={{ step: "checking" }} />
          <TransactionStatus state={{ step: "confirming" }} />
          <TransactionStatus state={{ step: "sending", hash: HASH }} />
          <TransactionStatus state={{ step: "confirmed", hash: HASH }} />
          <TransactionStatus state={{ step: "failed", hash: null, explanation: { text: WALLET_TEXT.declined } }} />
          <TransactionStatus state={{ step: "failed", hash: HASH, explanation: { text: WALLET_TEXT.failedOnChain } }} />
          <TransactionStatus state={{ step: "failed", hash: null, explanation: { text: WALLET_TEXT.wrongNetwork, action: "switch-network" } }} />
        </div>
      </Show>

      <Show title="useTransaction">
        <div className="flex flex-wrap gap-12">
          {claimable !== undefined && <ClaimDemo account={VISITOR} label="Claim 1 payout" payout={claimable} />}
          {claimed !== undefined && <ClaimDemo account={VISITOR} label="Claim it again" payout={claimed} />}
        </div>
      </Show>

      <Show title="EmptyState, ErrorState and Skeleton">
        <EmptyState
          action={<ButtonLink href={PAGES.create}>Create a distributor</ButtonLink>}
          text="The first one will appear here as soon as it's created."
          title="No distributors yet."
        />
        <ErrorState />
        <SkeletonLines count={4} />
        <Skeleton className="h-24 w-full" />
      </Show>

      <Show title="CodeBlock and texts">
        <CodeBlock code={JSON.stringify(sage.policy, null, 2)} label="Policy" />
        <article className="max-w-reading">
          <H2>What an epoch is</H2>
          <P>
            An epoch pays out one period. Its <Code>root</Code> stands on chain, see <A href="/docs/faq">the questions</A> or{" "}
            <A href="https://example.com">another site</A>.
          </P>
          <Ul>
            <li>It has one ledger, and everybody can download it.</li>
            <li>It has one root.</li>
          </Ul>
          <H3>What it costs</H3>
          <Table>
            <Thead>
              <Tr>
                <Th>Share</Th>
                <Th {...RIGHT}>Part</Th>
              </Tr>
            </Thead>
            <tbody>
              {fern.splitters.map(({ address, shareBps }) => (
                <Tr key={address}>
                  <Td>Splitter</Td>
                  <Td {...RIGHT}>{bpsText(shareBps)}</Td>
                </Tr>
              ))}
              <Tr>
                <Td>Claimed so far</Td>
                <Td {...RIGHT}>{percentText(BigInt(roseEpoch.claimed), BigInt(roseEpoch.total))}</Td>
              </Tr>
            </tbody>
          </Table>
        </article>
      </Show>

      {[
        { title: "Field, Checkbox and RadioGroup", demo: <FormDemo /> },
        { title: "StepWizard", demo: <WizardDemo /> },
        { title: "Dialog and Toast", demo: <OverlayDemo /> },
      ].map(({ title, demo }) => (
        <Fragment key={title}>
          <Show title={title}>{demo}</Show>
        </Fragment>
      ))}
    </div>
  );
}
