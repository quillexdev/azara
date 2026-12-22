import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { profileRequest, verdictSchema } from "./api.ts";
import { keccak256Hex } from "./keccak.ts";
import { createHash } from "node:crypto";

const file = (name: string) => readFileSync(new URL(`../../../engine/${name}`, import.meta.url));

describe("the published engine", () => {
  test("comes with the verdict that its release pins", () => {
    const release = JSON.parse(file("release.json").toString("utf8")) as { engineSha256: string; verdictSha256: string };
    expect(createHash("sha256").update(file("verdict.json")).digest("hex")).toBe(release.verdictSha256);
    const verdict = verdictSchema.parse(JSON.parse(file("verdict.json").toString("utf8")));
    expect(verdict.engineSha256).toBe(release.engineSha256);
    expect(verdict.properties.map(({ id }) => id)).toEqual(["P1", "P2", "P3", "P4", "P5", "P6"]);
  });

  test("may not claim a proof that its build did not make", () => {
    const verdict = verdictSchema.parse(JSON.parse(file("verdict.json").toString("utf8")));
    if (verdict.level === "rust") {
      expect(verdict.provedAt).toBeNull();
      expect(verdict.properties.every(({ status }) => status === "tested")).toBe(true);
    }
  });
});

describe("a profile", () => {
  const valid = {
    name: "Name", description: "", website: "", nonce: "1", deadline: 1_800_000_000, signature: keccak256Hex(new Uint8Array()),
  };

  test.each([
    ["a complete one", {}, true],
    ["a website", { website: "https://example.org/page" }, true],
    ["a website without encryption", { website: "http://example.org" }, false],
    ["a script instead of a website", { website: "javascript:alert(1)" }, false],
    ["an empty name", { name: "" }, false],
    ["a long name", { name: "n".repeat(41) }, false],
    ["a long description", { description: "d".repeat(281) }, false],
    ["a field nobody asked for", { owner: "0x" }, false],
  ])("%s", (_, change, isValid) => {
    expect(profileRequest.safeParse({ ...valid, ...change }).success).toBe(isValid);
  });
});
