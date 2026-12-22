// Puts the published second engine next to its vectors, after checking it against the
// hash in engine/release.json. Runs while the image is built, and before the live tests.
import { createHash } from "node:crypto";
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const directory = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "../../engine"));
const { tag, engineSha256 } = JSON.parse(readFileSync(path.join(directory, "release.json"), "utf8"));
const target = path.join(directory, "azara_engine");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

if (!existsSync(target) || sha256(readFileSync(target)) !== engineSha256) {
  const url = `https://github.com/quillexdev/azara/releases/download/${tag}/azara_engine`;
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${url} answered with status ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha256(bytes) !== engineSha256) throw new Error(`the engine from ${url} has the hash ${sha256(bytes)}, not ${engineSha256}`);
  writeFileSync(`${target}.part`, bytes);
  chmodSync(`${target}.part`, 0o755);
  renameSync(`${target}.part`, target);
}
console.log(`${target} is the engine of ${tag}`);
