import "@/test/settings.ts";
import type { StatusResponse } from "@azara/protocol/api";
import { expect, test } from "vitest";
import { blockText, headlineOf, lookOf, noEpochText, reportedText, SERVICES, shareText } from "./summary.ts";

type State = StatusResponse["services"][number]["state"];

const NOW = 1_800_000_000;
function statusWith(states: Partial<Record<"indexer" | "publisher" | "attester", State>>, lastSeen = NOW - 12): Pick<StatusResponse, "services"> {
  return {
    services: SERVICES.map(({ name }) => ({
      name, state: name === "api" ? "ok" : (states[name] ?? "ok"), lastSeen: name === "api" ? NOW : lastSeen, version: "908063c",
    })),
  };
}

test("says in one sentence how the system is", () => {
  const textOf = (states: Parameters<typeof statusWith>[0]) => headlineOf(statusWith(states), "ok").text;
  expect(textOf({})).toBe("Everything is working.");
  expect(textOf({ indexer: "waiting", publisher: "waiting", attester: "waiting" })).toBe("Waiting for contracts.");
  expect(textOf({ publisher: "delayed" })).toBe("The publisher is behind.");
  expect(textOf({ indexer: "delayed", publisher: "delayed" })).toBe("The indexer and the publisher are behind.");
  expect(textOf({ attester: "down" })).toBe("The attester is down.");
  expect(textOf({ indexer: "down", publisher: "down", attester: "down" })).toBe("The indexer, the publisher and the attester are down.");
});

test("speaks about the worst state first", () => {
  expect(headlineOf(statusWith({ indexer: "delayed", publisher: "waiting", attester: "down" }), "ok").text).toBe("The attester is down.");
  expect(headlineOf(statusWith({ indexer: "waiting", publisher: "delayed" }), "ok").text).toBe("The publisher is behind.");
});

test("warns of old data only when the indexer has trouble", () => {
  expect(headlineOf(statusWith({ indexer: "delayed" }), "ok").note).toContain("older data");
  expect(headlineOf(statusWith({ attester: "down" }), "ok").note).not.toContain("older data");
});

test("one silence changes nothing, but after two minutes nobody knows how the services are", () => {
  const status = statusWith({ publisher: "delayed" });
  expect(headlineOf(status, "late")).toEqual(headlineOf(status, "ok"));
  expect(lookOf("publisher", status, "late").text).toBe("Behind");
  expect(headlineOf(status, "lost").text).toBe("Azara's server isn't answering.");
  expect(lookOf("api", status, "lost").text).toBe("No answer");
  expect(lookOf("publisher", status, "lost").text).toBe("Unknown");
});

test("a service that the answer doesn't name is unknown, and never down", () => {
  expect(lookOf("attester", { services: [] }, "ok").text).toBe("Unknown");
});

test("names no epoch that nobody knows of, and says whether there ever was one", () => {
  expect(noEpochText({ epochsOpened: 0 }, "ok")).toBe("None yet");
  expect(noEpochText({ epochsOpened: 7 }, "ok")).toBe("None right now");
  // The API can know the state of its services and still fail to count epochs.
  expect(noEpochText(undefined, "none")).toBe("Unknown");
  for (const contact of ["loading", "offline"] as const) expect(noEpochText(undefined, contact)).toBeNull();
});

test("counts from the clock of the server", () => {
  const at = (lastSeen: number) => reportedText("indexer", statusWith({}, lastSeen), "ok");
  expect(at(NOW - 12)).toBe("Less than a minute ago");
  expect(at(NOW + 3)).toBe("Less than a minute ago");
  expect(at(NOW - 240)).toBe("4 minutes ago");
  expect(at(NOW - 7_300)).toBe("2 hours ago");
  expect(at(0)).toBe("Never");
  expect(reportedText("indexer", { services: [] }, "ok")).toBe("Never");
  // An old "less than a minute ago" would be wrong by now.
  expect(reportedText("indexer", statusWith({}), "lost")).toBe("Unknown");
});

test("writes blocks and shares, also before there are any", () => {
  expect(blockText("20123456")).toBe("20,123,456");
  expect(blockText("0")).toBe("None yet");
  expect(shareText(52, 53)).toBe("52 of 53");
  expect(shareText(1_204, 1_204)).toBe("1,204 of 1,204");
  expect(shareText(0, 0)).toBe("None yet");
});
