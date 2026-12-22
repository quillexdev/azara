import { readEnv } from "@azara/shared";
import { describe, expect, it } from "vitest";
import { canaryWallets, minterOf, peerAccess, siteAccess, testWallets, treasuryAccess } from "./context.ts";

/** Foundry's public test phrase. */
const PHRASE = "test test test test test test test test test test test junk";
const SECRET = "s".repeat(32);

describe("the variables of a command", () => {
  it("turn a phrase into the wallets of its environment", () => {
    const { TEST_MNEMONIC } = readEnv(testWallets, { TEST_MNEMONIC: PHRASE });
    expect(TEST_MNEMONIC).toHaveLength(25);
    expect(minterOf({ APP_ENV: "staging", TEST_MNEMONIC })).toBe("0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266");
    expect(readEnv(canaryWallets, { CANARY_MNEMONIC: PHRASE }).CANARY_MNEMONIC).toHaveLength(3);
  });

  it("say who may mint the test tokens, which is nobody in production", () => {
    expect(minterOf({ APP_ENV: "production" })).toBeNull();
    expect(() => minterOf({ APP_ENV: "staging" })).toThrow("TEST_MNEMONIC is missing");
  });

  it("hold URLs that a path can follow", () => {
    const site = { PUBLIC_API_URL: "https://api.example", WEB_URL: "https://azara.example", SITE_PREVIEW_SECRET: SECRET };
    expect(readEnv(siteAccess, { ...site, PUBLIC_API_URL: "https://api.example/" })).toEqual(site);
    const peer = { INTERNAL_HMAC_SECRET: SECRET };
    expect(readEnv(peerAccess, { ...peer, PEER_API_URL: "https://peer.example/" }).PEER_API_URL).toBe("https://peer.example");
    expect(readEnv(peerAccess, { ...peer, PEER_API_URL: "" }).PEER_API_URL).toBeNull();
    expect(readEnv(peerAccess, peer).PEER_API_URL).toBeNull();
  });

  it("are all named when they are wrong, but never repeated", () => {
    const wrong = {
      DEPLOYER_PRIVATE_KEY: `0x${"0".repeat(64)}`, TEST_MNEMONIC: "twelve words that are no phrase",
      WEB_URL: "azara.example", SITE_PREVIEW_SECRET: "too short to be one",
    };
    let message = "";
    try {
      readEnv({ ...testWallets, ...siteAccess, DEPLOYER_PRIVATE_KEY: treasuryAccess.DEPLOYER_PRIVATE_KEY }, wrong);
    } catch (error) {
      message = String(error);
    }
    for (const name of Object.keys(wrong)) expect(message).toContain(`${name} is not valid`);
    expect(message).toContain("PUBLIC_API_URL is missing");
    for (const value of Object.values(wrong)) expect(message).not.toContain(value);
  });
});
