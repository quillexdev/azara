import { epochStatusSchema } from "@azara/protocol/api";
import type { EpochResponse } from "@azara/protocol/api";
import { describe, expect, test } from "vitest";
import { withSolidDates } from "@/test/dates.ts";
import { cancelledText, timelineOf, unopenedText, verdictText } from "./timeline.ts";

const TX = { propose: "0x01", attest: "0x02", cancel: "0x03", close: "0x04" } as const;
const TIMES = { reviewPeriod: 100, staleAfter: 1_000 };

type Story = Pick<EpochResponse, "status" | "claimableAt" | "expiresAt" | "cancelledBy" | "cancelledAt" | "review" | "tx">;

/** Only what the timeline reads. Everything else of an epoch doesn't matter here. */
function epoch(story: Partial<Story>): EpochResponse {
  const base = { periodEnd: 5_000, proposedAt: 6_000, claimableAt: null, expiresAt: null, cancelledBy: null, cancelledAt: null, review: null, tx: TX };
  return { ...base, ...story } as unknown as EpochResponse;
}

const confirmed = { claimableAt: 6_600, expiresAt: 9_000 };
const lines = (story: Partial<Story>, times: typeof TIMES | null = TIMES) =>
  timelineOf(epoch(story), times).map(({ label, at, state, transaction }) => [label, at, state, transaction ?? null]);

const START = [["Period closed", 5_000, "done", null], ["Proposed", 6_000, "done", "0x01"]];
const ATTESTED = ["Attested", 6_500, "done", "0x02"];

describe("the story of an epoch", () => {
  test.each([
    ["proposed", {}, [["Attested", null, "current", null], ["Claims open", null, "upcoming", null], ["Claims end", null, "upcoming", null]]],
    ["stale", {}, [["Proposal expired", 7_000, "stopped", null]]],
    ["review", confirmed, [ATTESTED, ["Claims open", 6_600, "current", null], ["Claims end", 9_000, "upcoming", null]]],
    ["open", confirmed, [ATTESTED, ["Claims open", 6_600, "done", null], ["Claims end", 9_000, "current", null]]],
    ["ended", confirmed, [ATTESTED, ["Claims open", 6_600, "done", null], ["Claims end", 9_000, "done", null]]],
    ["closed", confirmed, [ATTESTED, ["Claims open", 6_600, "done", null], ["Claims end", 9_000, "done", null], ["Closed", null, "done", "0x04"]]],
  ] as const)("that is %s", (status, story, rest) => {
    expect(lines({ ...story, status })).toEqual([...START, ...rest]);
  });

  test("that was cancelled ends there, with the confirmation only if there was one", () => {
    const stop = ["Cancelled by the issuer", 6_550, "stopped", "0x03"];
    const cancelled = { status: "cancelled", cancelledBy: "issuer", cancelledAt: 6_550 } as const;
    expect(lines(cancelled)).toEqual([...START, stop]);
    expect(lines({ ...cancelled, ...confirmed })).toEqual([...START, ATTESTED, stop]);
  });

  test("says how long the attester has", () => {
    expect(timelineOf(epoch({ status: "proposed" }), TIMES)[2]?.note).toBe(withSolidDates("The attester has until 1 Jan 1970, 01:56 UTC."));
  });

  test("leaves times out that only the distributor knows", () => {
    expect(lines({ ...confirmed, status: "open" }, null)[2]).toEqual(["Attested", null, "done", "0x02"]);
    expect(lines({ status: "stale" }, null)[2]).toEqual(["Proposal expired", null, "stopped", null]);
    expect(timelineOf(epoch({ status: "proposed" }), null)[2]?.note).toBeUndefined();
  });
});

test("promises claims only for an epoch that can still open", () => {
  const saying = (text: string | null) => epochStatusSchema.options.filter((status) => unopenedText(status) === text);
  expect(saying("Not open yet")).toEqual(["proposed", "review"]);
  expect(saying("Never opened")).toEqual(["stale", "cancelled"]);
  expect(saying(null)).toEqual(["open", "ended", "closed"]);
});

test("says what came of the checks, also when the attester was too late to decide", () => {
  expect(verdictText("review", "attested")).toBe("Every check passed.");
  expect(verdictText("cancelled", "cancelled")).toBe("The attester has refused this epoch.");
  expect(verdictText("proposed", "rechecking")).toBe("Something didn't match. The attester reads everything again before it decides.");
  expect(verdictText("stale", "rechecking")).toBe("Something didn't match, and the attester never decided.");
  expect(verdictText("cancelled", "rechecking")).toBe("Something didn't match, and the attester never decided.");
});

test("says who cancelled an epoch, and why only when that is known", () => {
  const review = { checks: [], checkedAt: 6_100 };
  expect(cancelledText({ cancelledBy: "attester", review: { ...review, verdict: "cancelled" } })).toBe("Cancelled by the attester: results didn't match");
  expect(cancelledText({ cancelledBy: "attester", review: { ...review, verdict: "attested" } })).toBe("Cancelled by the attester");
  expect(cancelledText({ cancelledBy: "attester", review: null })).toBe("Cancelled by the attester");
  expect(cancelledText({ cancelledBy: "publisher", review: null })).toBe("Cancelled by the publisher");
  expect(cancelledText({ cancelledBy: "anyone", review: null })).toBe("Cancelled after it had expired");
  expect(cancelledText({ cancelledBy: null, review: null })).toBe("Cancelled");
});
