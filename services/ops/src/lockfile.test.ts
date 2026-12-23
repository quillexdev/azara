import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { findStrangers } from "./lockfile.ts";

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

  it("are found in the lockfile of this repository", () => {
    const viem = /^ {2}(viem@\S+):\n {4}resolution: \{(.+)\}$/m.exec(repository.replaceAll("\r\n", "\n"));
    expect(findStrangers(lock([viem?.[1] ?? "", viem?.[2] ?? ""]), repository)).toEqual([]);
    expect(findStrangers(lock([viem?.[1] ?? "", other]), repository)).toEqual([viem?.[1]]);
  });
});
