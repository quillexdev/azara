// The work computer has none of this repository's packages. What makes the wallets there comes from
// a folder of its own, and has to be exactly what this repository has locked.

/** Every package that a lockfile of pnpm names, with the checksum of its files. */
function readPackages(lockfile: string): Map<string, string> {
  const entries = lockfile.matchAll(/^ {2}(\S+):\r?\n {4}resolution: (\{.+\})\r?$/gm);
  return new Map([...entries].map(([, name = "", resolution = ""]) => [name.replaceAll("'", ""), resolution]));
}

/** Whether this lockfile names a package, such as `ws@8.23.1`. One in a form that nobody here can read names none. */
export const hasPackage = (lockfile: string, name: string): boolean => readPackages(lockfile).has(name);

/** The packages in `own` that `repository` doesn't have in this version, or not with this checksum. */
export function findStrangers(own: string, repository: string): string[] {
  const [packages, known] = [readPackages(own), readPackages(repository)];
  return [...packages].filter(([name, resolution]) => known.get(name) !== resolution).map(([name]) => name);
}

/** What `root` needs, directly or not, in the versions that this lockfile has for it. */
function readTree(lockfile: string, root: string): Set<string> {
  const withoutPeers = (name: string) => name.replace(/\(.*$/, "");
  const entries = lockfile.slice(lockfile.search(/^snapshots:/m)).matchAll(/^ {2}(\S+):\r?\n((?: {4}.*(?:\r?\n|$))+)/gm);
  const needs = new Map([...entries].map(([, name = "", lines = ""]) => [
    name.replaceAll("'", ""),
    [...lines.matchAll(/^ {6}(\S+): (\S+)\r?$/gm)].map(([, needed = "", version = ""]) => `${needed.replaceAll("'", "")}@${version}`),
  ]));
  const found = new Set([...needs.keys()].filter((name) => withoutPeers(name) === root));
  // A set also hands out what is added to it on the way.
  for (const name of found) for (const needed of needs.get(name) ?? []) found.add(needed);
  return new Set([...found].map(withoutPeers));
}

/** What to install instead of these packages, so that `root` gets what the repository has for it. */
export function lockedInstead(strangers: readonly string[], repository: string, root: string): string[] {
  const nameOf = (entry: string) => entry.slice(0, entry.lastIndexOf("@"));
  const names = new Set(strangers.map(nameOf));
  return [...readTree(repository, root)].filter((entry) => names.has(nameOf(entry)));
}
