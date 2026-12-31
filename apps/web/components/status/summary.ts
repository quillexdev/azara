// What the status page says about an answer of GET /v1/status. docs/07 section 3 has the limits behind
// each state.
import type { StatsResponse, StatusResponse } from "@azara/protocol/api";
import { listText } from "@/components/content/values.ts";
import { CANNOT_LOAD, CONTRACTS_NOT_LIVE } from "@/lib/errors.ts";
import { agoText, amountText, countText } from "@/lib/format.ts";
import type { Contact } from "./contact.ts";
import { SILENT } from "./headline.tsx";
import type { Look } from "./headline.tsx";

type Service = StatusResponse["services"][number];
type State = Service["state"];

export const SERVICES: readonly { name: Service["name"]; label: string; purpose: string }[] = [
  { name: "api", label: "API", purpose: "Answers this website and other programs" },
  { name: "indexer", label: "Indexer", purpose: "Reads the chain" },
  { name: "publisher", label: "Publisher", purpose: "Computes every epoch and proposes it" },
  { name: "attester", label: "Attester", purpose: "Computes every epoch again and confirms it" },
];

const LOOKS: Record<State, Look> = {
  ok: { text: "Working", tone: "leaf", glyph: "full" },
  waiting: { text: "Waiting for contracts", tone: "neutral", glyph: "dashed" },
  delayed: { text: "Behind", tone: "warn", glyph: "half" },
  down: { text: "Down", tone: "danger", glyph: "cross" },
};
const NO_ANSWER: Look = { text: "No answer", tone: "danger", glyph: "cross" };
const UNKNOWN: Look = { text: "Unknown", tone: "neutral", glyph: "outline" };

/** Without contact, the old states of the services say nothing any more. */
export function lookOf(name: Service["name"], status: Pick<StatusResponse, "services">, contact: Contact): Look {
  if (contact === "lost") return name === "api" ? NO_ANSWER : UNKNOWN;
  const service = status.services.find((candidate) => candidate.name === name);
  return service === undefined ? UNKNOWN : LOOKS[service.state];
}

export type Headline = Look & { note: string };

const CLAIMS_GO_ON = "Open epochs can still be claimed. New ones may open later than planned.";

/** One sentence for the whole system, and one or two about what it means. */
export function headlineOf({ services }: Pick<StatusResponse, "services">, contact: Contact): Headline {
  if (contact === "lost") return { ...SILENT, note: CANNOT_LOAD };
  const labelsOf = (state: State) =>
    SERVICES.filter(({ name }) => services.some((service) => service.name === name && service.state === state)).map(
      ({ label }) => `the ${label === "API" ? label : label.toLowerCase()}`,
    );
  for (const state of ["down", "delayed"] as const) {
    const labels = labelsOf(state);
    if (labels.length === 0) continue;
    const who = listText(labels, "and");
    const text = `${who.slice(0, 1).toUpperCase()}${who.slice(1)} ${labels.length === 1 ? "is" : "are"} ${LOOKS[state].text.toLowerCase()}.`;
    const readsLate = services.some((service) => service.name === "indexer" && service.state !== "ok");
    return { ...LOOKS[state], text, note: readsLate ? `This website may show older data. ${CLAIMS_GO_ON}` : CLAIMS_GO_ON };
  }
  if (labelsOf("waiting").length > 0) {
    return { ...LOOKS.waiting, text: "Waiting for contracts.", note: `${CONTRACTS_NOT_LIVE} The services begin as soon as they are.` };
  }
  return { ...LOOKS.ok, text: "Everything is working.", note: "Every service has reported within the last three minutes." };
}

/** By the clock of the server, whose own report is part of the same answer. */
export function reportedText(name: Service["name"], { services }: Pick<StatusResponse, "services">, contact: Contact): string {
  if (contact === "lost") return UNKNOWN.text;
  const service = services.find((candidate) => candidate.name === name);
  if (service === undefined || service.lastSeen === 0) return "Never";
  const now = services.find((candidate) => candidate.name === "api")?.lastSeen ?? service.lastSeen;
  return now - service.lastSeen < 60 ? "Less than a minute ago" : agoText(service.lastSeen, now);
}

export function blockText(block: string): string {
  return block === "0" ? "None yet" : amountText(block, 0).exact;
}

/** What stands in the place of the latest epoch while no epoch is open. Null as long as the answer is on its way. */
export function noEpochText(stats: Pick<StatsResponse, "epochsOpened"> | undefined, contact: Contact): string | null {
  if (stats === undefined) return contact === "none" ? UNKNOWN.text : null;
  return stats.epochsOpened === 0 ? "None yet" : "None right now";
}

/** `52 of 53` */
export function shareText(part: number, all: number): string {
  return all === 0 ? "None yet" : `${countText(part)} of ${countText(all)}`;
}
