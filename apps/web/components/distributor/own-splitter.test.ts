import type { DistributorResponse } from "@azara/protocol/api";
import { describe, expect, test } from "vitest";
import { groupSplitters, splitterForFunds } from "./own-splitter.ts";

type Splitter = DistributorResponse["splitters"][number];

const [CREATED, LATER] = [`0x${"aa".repeat(32)}`, `0x${"bb".repeat(32)}`] as const;

const splitter = (digit: string, createdTx: Splitter["createdTx"], shareBps = 3_000): Splitter => ({
  address: `0x${digit.repeat(40)}`, beneficiary: `0x${"f".repeat(40)}`, shareBps, totalReceived: "0", totalShared: "0", createdTx,
});
const [own, foreign] = [splitter("1", CREATED), splitter("2", LATER, 1)];

describe("the splitter of the issuer", () => {
  test("is told apart from those that anybody can have made later", () => {
    expect(groupSplitters({ createdTx: CREATED, splitters: [foreign, own] })).toEqual({ own: [own], others: [foreign] });
  });

  test("is offered to whoever wants to share only a part", () => {
    expect(splitterForFunds({ createdTx: CREATED, splitters: [foreign, own] })).toBe(own);
  });

  test.each<[string, Splitter[]]>([
    ["there is none", []],
    ["somebody made it later", [foreign]],
    ["nobody can tell which one is the issuer's", [own, splitter("3", CREATED, 1)]],
    ["it shares everything anyway", [splitter("1", CREATED, 10_000)]],
  ])("is offered to nobody when %s", (_, splitters) => {
    expect(splitterForFunds({ createdTx: CREATED, splitters })).toBeNull();
  });
});
