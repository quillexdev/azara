import { createHmac } from "node:crypto";
import { describe, expect, test } from "vitest";
import { isPreview, signPreview } from "./preview.ts";

const SECRET = "a-secret-of-the-test-with-32-chars!!";
const NOW = 1_767_225_600;

describe("the preview cookie", () => {
  test("has the documented format", () => {
    const expiry = NOW + 3_600;
    const code = createHmac("sha256", SECRET).update(`azara-preview:${expiry}`).digest("hex");
    expect(signPreview(SECRET, NOW)).toBe(`${expiry}.${code}`);
  });

  test("opens the site for one hour", () => {
    const cookie = signPreview(SECRET, NOW);
    expect(isPreview(SECRET, cookie, NOW)).toBe(true);
    expect(isPreview(SECRET, cookie, NOW + 3_599)).toBe(true);
    expect(isPreview(SECRET, cookie, NOW + 3_600)).toBe(false);
  });

  test("made with a clock far ahead is refused", () => {
    expect(isPreview(SECRET, signPreview(SECRET, NOW + 60), NOW)).toBe(false);
  });

  test.each([
    ["nothing", undefined],
    ["an empty text", ""],
    ["only an expiry", String(NOW + 60)],
    ["a short code", `${NOW + 60}.abcd`],
    ["a wrong code", `${NOW + 60}.${"0".repeat(64)}`],
    ["something after the code", `${signPreview(SECRET, NOW)}0`],
    ["an expiry that isn't a number", `soon.${"0".repeat(64)}`],
  ])("is refused when it holds %s", (_name, cookie) => {
    expect(isPreview(SECRET, cookie, NOW)).toBe(false);
  });

  test("can't be given a later expiry", () => {
    const [expiry = "", code = ""] = signPreview(SECRET, NOW).split(".");
    expect(isPreview(SECRET, `${Number(expiry) - 1}.${code}`, NOW)).toBe(false);
  });

  test("needs the same secret on both sides", () => {
    expect(isPreview(`${SECRET}x`, signPreview(SECRET, NOW), NOW)).toBe(false);
  });

  test("never works without a proper secret", () => {
    expect(isPreview(undefined, signPreview(SECRET, NOW), NOW)).toBe(false);
    expect(isPreview("", `${NOW + 60}.${"0".repeat(64)}`, NOW)).toBe(false);
    expect(isPreview("short", signPreview(SECRET, NOW), NOW)).toBe(false);
    expect(() => signPreview("short", NOW)).toThrow("SITE_PREVIEW_SECRET");
  });
});
