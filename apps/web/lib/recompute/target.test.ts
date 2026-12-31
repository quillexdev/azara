import { describe, expect, test } from "vitest";
import { readEpochId, readTarget } from "./target.ts";

const SMALL = "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed";
/** From EIP-55. */
const CHECKSUMMED = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";

test.each([["1", 1], ["42", 42], ["999999999", 999_999_999], ["0", null], ["01", null], ["1000000000", null], ["-1", null], ["1.5", null], ["1e3", null], ["", null]])(
  "%j as the number of an epoch is %j",
  (text, id) => {
    expect(readEpochId(text)).toBe(id);
  },
);

describe("an epoch is found in", () => {
  test.each([
    `https://azara.example/d/${SMALL}/epochs/6`,
    `https://azara.example/d/${SMALL}/epochs/6/`,
    `https://azara.example/d/${CHECKSUMMED}/epochs/6?account=${CHECKSUMMED}&cursor=9#payouts`,
    `https://site-3.example:8443/d/${SMALL}/epochs/6`,
    `/d/${SMALL}/epochs/6`,
    `${SMALL} 6`,
    `  ${CHECKSUMMED}  6\n`,
    `${SMALL}/6`,
    `${SMALL}, 6`,
    `${SMALL} #6`,
    `${SMALL}\nepoch 6`,
    `Distributor: ${SMALL} Epoch #6`,
  ])("%s", (text) => {
    expect(readTarget(text)).toEqual({ epoch: { distributor: SMALL, id: 6 }, problem: null });
  });
});

describe("the reader learns what is missing in", () => {
  test.each([
    ["", /^Paste the link of an epoch, or choose a ledger file\.$/],
    [" \n", /^Paste the link/],
    ["epoch 6", /^There is no address in this\. Paste the link of an epoch, or an address and the number of the epoch\.$/],
    ["https://azara.example/explore", /There is no address/],
    // A transaction or a root, not an address.
    [`0x${"ab".repeat(32)} 6`, /There is no address/],
    [SMALL, /Add the number/],
    [`https://azara.example/d/${SMALL}`, /Add the number/],
    [`https://azara.example/d/${SMALL}?epochs=25`, /Add the number/],
    [`${SMALL} 0`, /Add the number/],
    [`${SMALL} 6000000000`, /Add the number/],
    [`${SMALL} 0x6`, /Add the number/],
    [`${SMALL} of 6 people`, /Add the number/],
    [`${CHECKSUMMED.replace("5", "6")} 6`, /has a typo/],
  ])("%s", (text, problem) => {
    expect(readTarget(text).epoch).toBeNull();
    expect(readTarget(text).problem).toMatch(problem);
  });
});
