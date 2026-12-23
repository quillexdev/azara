import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { findStrangers, hasPackage, lockedInstead } from "./lockfile.ts";

const repository = readFileSync(new URL("../../../pnpm-lock.yaml", import.meta.url), "utf8");
const lock = (...packages: [name: string, resolution: string][]) =>
  `lockfileVersion: '9.0'\n\npackages:\n\n${packages.map(([name, resolution]) => `  ${name}:\n    resolution: {${resolution}}\n    engines: {node: '>=16'}\n`).join("\n")}
snapshots:\n\n${packages.map(([name]) => `  ${name}: {}\n`).join("\n")}`;
const [sum, other] = ["integrity: sha512-AAAA==", "integrity: sha512-BBBB=="];

describe("the packages that make the wallets", () => {
  const known = lock(["'@noble/hashes@1.8.0'", sum], ["ws@8.23.1", sum]);

  it("may be fewer than the repository has", () => {
    expect(findStrangers(lock(["'@noble/hashes@1.8.0'", sum]), known)).toEqual([]);
    expect(findStrangers(known.replaceAll("\n", "\r\n"), known)).toEqual([]);
  });

  it.each([
    ["another version", ["ws@8.24.0", sum]],
    ["other files under the same version", ["ws@8.23.1", other]],
    ["a package from somewhere else", ["ws@8.23.1", `${sum}, tarball: https://example.org/ws.tgz`]],
    ["a package that the repository doesn't have", ["left-pad@1.3.0", sum]],
  ] as const)("may not be %s", (_, [name, resolution]) => {
    expect(findStrangers(lock(["'@noble/hashes@1.8.0'", sum], [name, resolution]), known)).toEqual([name]);
  });

  it("can be repaired with the versions that viem has here, not with those that something else has", () => {
    const newer = ["@noble/hashes@1.8.9", "ws@9.0.0", "left-pad@1.3.0"];
    expect(lockedInstead(newer, `${known}
  other@1.0.0:
    dependencies:
      '@noble/hashes': 2.5.1

  ox@0.16.7(typescript@5.9.3):
    dependencies:
      '@noble/hashes': 1.8.0
    transitivePeerDependencies:
      - ws

  viem@2.58.14(typescript@5.9.3):
    dependencies:
      ox: 0.16.7(typescript@5.9.3)
      ws: 8.23.1
    optionalDependencies:
      typescript: 5.9.3
`, "viem@2.58.14").sort()).toEqual(["@noble/hashes@1.8.0", "ws@8.23.1"]);
  });

  it("are not known when the lockfile has another form", () => {
    expect(hasPackage(known, "ws@8.23.1")).toBe(true);
    for (const text of ["", known.replaceAll(/resolution: \{(.+)\}/g, "resolution:\n      $1"), lock(["ws@8.24.0", sum])]) {
      expect(hasPackage(text, "ws@8.23.1")).toBe(false);
    }
  });

  it("are found in the lockfile of this repository", () => {
    const viem = /^ {2}(viem@\S+):\n {4}resolution: \{(.+)\}$/m.exec(repository.replaceAll("\r\n", "\n"));
    expect(findStrangers(lock([viem?.[1] ?? "", viem?.[2] ?? ""]), repository)).toEqual([]);
    expect(findStrangers(lock([viem?.[1] ?? "", other]), repository)).toEqual([viem?.[1]]);
    const needed = lockedInstead(["ox@0.0.1", "@noble/hashes@0.0.1", "ws@0.0.1"], repository, viem?.[1] ?? "");
    expect(needed.map((name) => name.slice(0, name.lastIndexOf("@"))).sort()).toEqual(["@noble/hashes", "ox", "ws"]);
    for (const name of needed) expect(hasPackage(repository, name), name).toBe(true);
  });
});
