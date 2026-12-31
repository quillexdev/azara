import { ZERO_ADDRESS } from "@azara/protocol";
import { describe, expect, test } from "vitest";
import { directoryAnswer } from "./directory-answer.ts";
import { readDirectoryQuery } from "./directory-query.ts";

const ROSE = "0x52fa8a7bd1c4e0f1a2b3c4d5e6f708192a3b91c4";
const ASSETS = [{ address: ZERO_ADDRESS, symbol: "ETH", name: "Ether", decimals: 18 }];
const ETH = { asset: ZERO_ADDRESS };

const found = (count: number, nextCursor: string | null = null) => ({
  data: { items: Array.from({ length: count }), nextCursor }, unlisted: null,
});
const answer = (link: Parameters<typeof readDirectoryQuery>[0], result: Parameters<typeof directoryAnswer>[1]) =>
  directoryAnswer(readDirectoryQuery(link), result, ASSETS);

describe("what a search in the directory has found", () => {
  test.each([
    [{}, 24, "24 distributors."],
    [{}, 1, "1 distributor."],
    [{}, 0, "No distributors yet."],
    [{ q: "rose" }, 3, "3 distributors match “rose”."],
    [{ q: "rose" }, 1, "1 distributor matches “rose”."],
    [{ q: "rose" }, 0, "Nothing matches “rose”."],
    [{ q: ROSE.toUpperCase().replace("X", "x") }, 1, "1 distributor matches 0x52Fa…91C4."],
    [ETH, 3, "3 distributors pay out ETH."],
    [ETH, 1, "1 distributor pays out ETH."],
    [ETH, 0, "No distributor pays out ETH."],
    [{ asset: ROSE }, 0, "No distributor pays out this asset."],
    [{ q: "rose", ...ETH }, 3, "3 distributors that pay out ETH match “rose”."],
    [{ q: "rose", ...ETH }, 1, "1 distributor that pays out ETH matches “rose”."],
    [{ q: "rose", ...ETH }, 0, "No distributor that pays out ETH matches “rose”."],
  ])("%j with %i results", (link, count, sentence) => {
    expect(answer(link, found(count))).toBe(sentence);
  });

  test("a page that shows only the first ones says that there are more", () => {
    expect(answer({}, found(25, "next"))).toBe("More than 25 distributors.");
    expect(answer({ q: "meadow", ...ETH }, found(25, "next"))).toBe("More than 25 distributors that pay out ETH match “meadow”.");
  });

  test("another order sounds different, as long as there is one", () => {
    expect(answer({ sort: "claimed" }, found(24))).toBe("24 distributors, the most claimed first.");
    expect(answer({ q: "rose", sort: "claimed" }, found(1))).toBe("1 distributor matches “rose”.");
  });

  test("a distributor that the list leaves out isn't missing", () => {
    expect(answer({ q: ROSE }, { ...found(0), unlisted: { address: ROSE } })).toBe("The distributor 0x52Fa…91C4 isn't listed.");
  });

  test("an error and a later page say it themselves", () => {
    expect(answer({ q: "rose" }, { data: null, unlisted: null })).toBeNull();
    expect(answer({ q: "rose", cursor: "next" }, found(3))).toBeNull();
  });
});
