import { describe, expect, test, vi } from "vitest";
import { createGate, opensWhileClosed } from "./gate.ts";

test.each([
  ["/docs", true],
  ["/docs/api", true],
  ["/security", true],
  ["/terms", true],
  ["/privacy", true],
  ["/.well-known/ard.json", true],
  ["/", false],
  ["/opening", false],
  ["/explore", false],
  ["/claim", false],
  ["/docsx", false],
  ["/d/0x52fa8a7bd1c4e0f1a2b3c4d5e6f708192a3b91c4", false],
])("%s opens while the site is closed: %s", (path, expected) => {
  expect(opensWhileClosed(path)).toBe(expected);
});

describe("the gate", () => {
  const production = (siteOpen: boolean) => ({ env: "production" as const, siteOpen });
  const nobody = () => Promise.reject(new Error("down"));

  test("closes production until the server opens it", async () => {
    let time = 0;
    const load = vi.fn().mockResolvedValue(production(false));
    const isSiteClosed = createGate({ load, guess: nobody, now: () => time });
    expect(await isSiteClosed()).toBe(true);
    load.mockResolvedValue(production(true));
    time = 14_999;
    expect(await isSiteClosed()).toBe(true);
    time = 15_000;
    expect(await isSiteClosed()).toBe(false);
  });

  test("never closes another environment", async () => {
    const isSiteClosed = createGate({ load: () => Promise.resolve({ env: "staging", siteOpen: false }), guess: nobody });
    expect(await isSiteClosed()).toBe(false);
  });

  test("asks once, however many visitors arrive together", async () => {
    const load = vi.fn().mockResolvedValue(production(false));
    const isSiteClosed = createGate({ load, guess: nobody, now: () => 0 });
    expect(await Promise.all([isSiteClosed(), isSiteClosed(), isSiteClosed()])).toEqual([true, true, true]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  test("keeps the last answer while the API is down, and doesn't ask again at once", async () => {
    let time = 0;
    const load = vi.fn().mockResolvedValueOnce(production(false)).mockRejectedValue(new Error("down"));
    const isSiteClosed = createGate({ load, guess: () => Promise.resolve(false), now: () => time });
    await isSiteClosed();
    time = 20_000;
    expect(await isSiteClosed()).toBe(true);
    time = 21_000;
    expect(await isSiteClosed()).toBe(true);
    expect(load).toHaveBeenCalledTimes(2);
  });

  test("stays closed when the API has never answered, but the contracts are missing", async () => {
    let time = 0;
    const load = vi.fn().mockRejectedValue(new Error("down"));
    const guess = vi.fn().mockResolvedValue(true);
    const isSiteClosed = createGate({ load, guess, now: () => time });
    expect(await isSiteClosed()).toBe(true);
    time = 20_000;
    expect(await isSiteClosed()).toBe(true);
    expect(guess).toHaveBeenCalledTimes(1);
    load.mockResolvedValue(production(true));
    time = 40_000;
    expect(await isSiteClosed()).toBe(false);
  });

  test("doesn't claim that the site is closed while nobody has answered, and asks again", async () => {
    let time = 0;
    const guess = vi.fn().mockRejectedValue(new Error("down"));
    const isSiteClosed = createGate({ load: nobody, guess, now: () => time });
    expect(await isSiteClosed()).toBe(false);
    guess.mockResolvedValue(true);
    time = 20_000;
    expect(await isSiteClosed()).toBe(true);
  });
});
