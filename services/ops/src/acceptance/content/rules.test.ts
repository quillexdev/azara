import { expect, it, test } from "vitest";
import { findDoubtful, findForbidden, findOtherLanguages, findSecrets, kindOf, listStrangers, withoutHash, withoutTexts } from "./rules.ts";

const on = (text: string) => [{ page: "/", text }];

test.each([
  "Azara was audited twice.", "This contract is not audited", "Payouts are guaranteed", "A trustless split", "Earn 5% APY", "TODO: write this", "Lorem ipsum",
  "Now in Beta", "A risk-free start", "Profit-sharing made simple",
])("doesn't accept %j", (text) => {
  expect(findForbidden(on(text))).toHaveLength(1);
});

it("accepts words that only look alike", () => {
  expect(findForbidden(on("The alphabet, a guard, a happy user, and methods to do it"))).toEqual([]);
  expect(findForbidden(on("Two engines must agree on every payout before a claim can open."))).toEqual([]);
});

it("names the words that somebody has to look at, once for each text", () => {
  expect(findDoubtful([...on("The shares add up to 100%, for a sample"), ...on("The shares add up to 100%, for a sample")])).toEqual([
    '"100%" on /: The shares add up to 100%, for a sample', '"sample" on /: The shares add up to 100%, for a sample',
  ]);
});

it("notices other languages, and leaves names and symbols alone", () => {
  expect(findOtherLanguages(on("Halaman tidak ditemukan"))).toHaveLength(2);
  expect(findOtherLanguages(on("Ошибка"))).toHaveLength(1);
  expect(findOtherLanguages(on("0xabc… · 1,234.5 ETH → Café “Zoë” × 2 ≤ 3"))).toEqual([]);
});

it("finds the secrets of this process in a file, and never repeats them", () => {
  const secrets = { DEPLOYER_PRIVATE_KEY: `0x${"ab".repeat(32)}`, TEST_MNEMONIC: "legal winner thank year wave sausage", APP_ENV: "rehearsal-and-more", OPS_SECRET: "short" };
  expect(findSecrets(`const key = "${"AB".repeat(32)}"`, secrets)).toEqual(["the value of DEPLOYER_PRIVATE_KEY"]);
  expect(findSecrets('"legal winner thank year wave sausage"', secrets)).toEqual(["the value of TEST_MNEMONIC"]);
  expect(findSecrets("rehearsal-and-more, and a short story", secrets)).toEqual([]);
});

test.each([
  ["https://rpc.example/v2/a1b2c3d4e5f6a7b8c9d0e1f2", 1],
  ["https://rpc.example/?apiKey=a1b2c3d4e5f6a7b8c9d0e1f2", 1],
  ["postgres://azara:hunter2@db.internal/azara", 1],
  ["-----BEGIN PRIVATE KEY-----", 1],
  ["https://rpc.mainnet.chain.robinhood.com", 0],
  ["https://github.com/quillexdev/azara/blob/main/docs/how-to-recompute-an-epoch-yourself.md", 0],
  [`https://explorer.example/tx/0x${"1f".repeat(32)}`, 0],
])("looks for a key in %s", (address, count) => {
  expect(findSecrets(`fetch("${address}")`, {})).toHaveLength(count);
});

it("puts pages of the same kind together", () => {
  const address = `0x${"1F".repeat(20)}`;
  expect(kindOf(`/d/${address}/epochs/12`)).toBe("/d/[address]/epochs/[id]");
  expect(kindOf(`/manage/${address}`)).toBe("/manage/[address]");
  expect(kindOf("/docs/faq")).toBe("/docs/faq");
});

it("knows the words and links that others have written", () => {
  const { texts, links } = listStrangers(["Beta  Labs"], ["https://Example.org/", "https://example.org/beta#team", "ipfs://ledger", "no address"]);
  expect([...texts]).toEqual(["Beta Labs", "https://Example.org/", "https://example.org/beta#team", "ipfs://ledger", "no address", "Example.org", "example.org/beta#team"]);
  expect([...links]).toEqual(["https://example.org/", "https://example.org/beta", "ipfs://ledger"]);
  expect(links.has(withoutHash("https://example.org/beta#jobs"))).toBe(true);
});

it("reads a page without what others have written into it", () => {
  const { texts } = listStrangers(["Testnet", "Testnet Friends", ""], ["https://testnet.example.org/"]);
  expect(withoutTexts("<b>Testnet Friends</b> of <i>Testnet</i> at testnet.example.org, on Robinhood Chain Testnet", texts)).toBe("<b></b> of <i></i> at , on Robinhood Chain ");
  expect(withoutTexts("on the testnet", texts)).toBe("on the testnet");
});
