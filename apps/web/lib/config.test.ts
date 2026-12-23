import { TEST_SETTINGS } from "@/test/settings.ts";
import { describe, expect, test } from "vitest";
import { explorer, readSettings, settings } from "./config.ts";

const read = (changes: Record<string, string | undefined>) => () => readSettings({ ...TEST_SETTINGS, ...changes });

describe("the settings of a build", () => {
  test("are read once and tidied up", () => {
    expect(settings.apiUrl).toBe("http://localhost:4010");
    const tidy = read({
      NEXT_PUBLIC_API_URL: " https://api.example/ ",
      NEXT_PUBLIC_FACTORY_ADDRESS: "0xFAC70000000000000000000000000000000000A1",
    })();
    expect(tidy.apiUrl).toBe("https://api.example");
    expect(tidy.factory).toBe("0xfac70000000000000000000000000000000000a1");
  });

  test("need no explorer, because the private chain has none", () => {
    expect(read({ NEXT_PUBLIC_EXPLORER_URL: "" })().explorerUrl).toBeNull();
    expect(read({ NEXT_PUBLIC_EXPLORER_URL: undefined })().explorerUrl).toBeNull();
  });

  test("name older factories only where there are any", () => {
    expect(settings.olderFactories).toEqual([]);
    const [one, two] = [`0x${"Ab".repeat(20)}`, `0x${"cd".repeat(20)}`];
    expect(read({ NEXT_PUBLIC_OLDER_FACTORIES: `${one}, ${two}` })().olderFactories).toEqual([one.toLowerCase(), two]);
  });

  test.each([
    ["NEXT_PUBLIC_APP_ENV", "live"],
    ["NEXT_PUBLIC_CHAIN_ID", "4663"],
    ["NEXT_PUBLIC_CHAIN_ID", undefined],
    ["NEXT_PUBLIC_CHAIN_ID", "0xb626"],
    ["NEXT_PUBLIC_API_URL", "http://api.example"],
    ["NEXT_PUBLIC_API_URL", "api.example"],
    ["NEXT_PUBLIC_RPC_URL", "javascript:alert(1)"],
    ["NEXT_PUBLIC_EXPLORER_URL", "ftp://explorer.example"],
    ["NEXT_PUBLIC_FACTORY_ADDRESS", "0xfac7"],
    ["NEXT_PUBLIC_OLDER_FACTORIES", "0xfac70000000000000000000000000000000000a1,0xfac7"],
    ["NEXT_PUBLIC_REPO_URL", undefined],
  ])("%s refuses %s without repeating it", (name, value) => {
    const attempt = read({ [name]: value });
    expect(attempt).toThrow(name);
    if (value !== undefined) expect(attempt).not.toThrow(value);
  });

  test("name every problem at once", () => {
    expect(() => readSettings({})).toThrow(/APP_ENV.*FACTORY_ADDRESS.*API_URL.*RPC_URL.*SITE_URL.*REPO_URL/);
  });

  test("don't let production run on the chain of another environment", () => {
    expect(read({ NEXT_PUBLIC_APP_ENV: "production" })).toThrow("NEXT_PUBLIC_CHAIN_ID");
    expect(read({ NEXT_PUBLIC_APP_ENV: "production", NEXT_PUBLIC_CHAIN_ID: "4663" })().chainId).toBe(4663);
  });
});

test("explorer links lead to addresses, transactions and holders", () => {
  expect(explorer.address("0xfac70000000000000000000000000000000000a1")).toBe(
    "https://explorer.example/address/0xfac70000000000000000000000000000000000a1",
  );
  expect(explorer.transaction("0x12")).toBe("https://explorer.example/tx/0x12");
  expect(explorer.holders("0xfac70000000000000000000000000000000000a1")).toBe(
    "https://explorer.example/token/0xfac70000000000000000000000000000000000a1?tab=holders",
  );
});
