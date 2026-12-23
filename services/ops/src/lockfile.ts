// The work computer has none of this repository's packages. What makes the wallets there comes from
// a folder of its own, and has to be exactly what this repository has locked.

/** Every package that a lockfile of pnpm names, with the checksum of its files. */
function readPackages(lockfile: string): Map<string, string> {
  const entries = lockfile.matchAll(/^ {2}(\S+):\r?\n {4}resolution: (\{.+\})\r?$/gm);
  return new Map([...entries].map(([, name = "", resolution = ""]) => [name.replaceAll("'", ""), resolution]));
}

/** The packages in `own` that `repository` doesn't have in this version, or not with this checksum. */
export function findStrangers(own: string, repository: string): string[] {
  const [packages, known] = [readPackages(own), readPackages(repository)];
  return [...packages].filter(([name, resolution]) => known.get(name) !== resolution).map(([name]) => name);
}
