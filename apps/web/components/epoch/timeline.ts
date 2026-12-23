// What has happened to an epoch, and what comes next. See docs/08 section 6.
import type { EpochResponse, EpochState } from "@azara/protocol/api";
import type { TimelineItem } from "@/components/ui/timeline.tsx";
import { dateText } from "@/lib/format.ts";

/** From the distributor. Null when it couldn't be loaded. */
export type Times = { reviewPeriod: number; staleAfter: number } | null;

export function timelineOf(epoch: EpochResponse, times: Times): TimelineItem[] {
  const { status, periodEnd, proposedAt, claimableAt, expiresAt, tx } = epoch;
  const deadline = times === null ? null : proposedAt + times.staleAfter;
  const before: TimelineItem[] = [
    { label: "Period closed", at: periodEnd, state: "done" },
    { label: "Proposed", at: proposedAt, state: "done", transaction: tx.propose },
  ];
  // The contract keeps no time for this. Claims open one review period after it.
  const attestedAt = claimableAt === null || times === null ? null : claimableAt - times.reviewPeriod;
  const attested: TimelineItem = { label: "Attested", at: attestedAt, state: "done", transaction: tx.attest };
  const opens = (state: TimelineItem["state"]): TimelineItem => ({ label: "Claims open", at: claimableAt, state });
  const ends = (state: TimelineItem["state"]): TimelineItem => ({ label: "Claims end", at: expiresAt, state });

  switch (status) {
    case "proposed": {
      const note = deadline === null ? {} : { note: `The attester has until ${dateText(deadline)}.` };
      return [...before, { label: "Attested", at: null, state: "current", ...note }, opens("upcoming"), ends("upcoming")];
    }
    case "stale":
      return [...before, { label: "Proposal expired", at: deadline, state: "stopped" }];
    case "review":
      return [...before, attested, opens("current"), ends("upcoming")];
    case "open":
      return [...before, attested, opens("done"), ends("current")];
    case "ended":
      return [...before, attested, opens("done"), ends("done")];
    case "closed":
      return [...before, attested, opens("done"), ends("done"), { label: "Closed", at: null, state: "done", transaction: tx.close }];
    case "cancelled": {
      const stop: TimelineItem = { label: cancelledText(epoch), at: epoch.cancelledAt, state: "stopped", transaction: tx.cancel };
      return [...before, ...(claimableAt === null ? [] : [attested]), stop];
    }
  }
}

/** What stands where the claims would be. Null once they have been open. */
export function unopenedText(status: EpochState): "Not open yet" | "Never opened" | null {
  switch (status) {
    case "proposed":
    case "review":
      return "Not open yet";
    // Nobody can confirm a proposal that has expired.
    case "stale":
    case "cancelled":
      return "Never opened";
    case "open":
    case "ended":
    case "closed":
      return null;
  }
}

export function cancelledText({ cancelledBy, review }: Pick<EpochResponse, "cancelledBy" | "review">): string {
  switch (cancelledBy) {
    case "issuer":
      return "Cancelled by the issuer";
    case "publisher":
      return "Cancelled by the publisher";
    case "attester":
      // Azara's attester never cancels for another reason. Nobody knows the reasons of somebody else's.
      return review === null ? "Cancelled by the attester" : "Cancelled by the attester: results didn't match";
    case "anyone":
      return "Cancelled after it had expired";
    case null:
      return "Cancelled";
  }
}
