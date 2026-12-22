// Only for checks on the workbench. Builds the site against the fixture, starts both, and takes
// pictures of the given pages with services/ops/scripts/shots.mjs.
//
//   pnpm --filter @azara/web run pictures --out /tmp/home [--scenarios live,empty] [--wallet] / /explore
//   pnpm --filter @azara/web run pictures --out /tmp/gallery --gallery
//
// `--wallet` puts a test wallet into the browser. `--gallery` adds a page with every component in
// all of its states. Every other option goes to shots.mjs. The build writes to .next, so never run
// this twice at the same time on the same commit.
import { spawn } from "node:child_process";
import { cp, mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { startFixture } from "./fixture-api.mjs";

const WEB = resolve(import.meta.dirname, "..");
const SHOTS = resolve(WEB, "../../services/ops/scripts/shots.mjs");
const START_MS = 30_000;

function take(args, name) {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args.splice(at, 2)[1];
}

async function freePort() {
  const server = createServer();
  await new Promise((done) => server.listen(0, done));
  const { port } = server.address();
  await new Promise((done) => server.close(done));
  return port;
}

function run(command, args, options) {
  return new Promise((done, fail) => {
    spawn(command, args, { cwd: WEB, stdio: "inherit", ...options }).on("error", fail).on("exit", done);
  });
}

async function waitFor(url) {
  const deadline = Date.now() + START_MS;
  while (Date.now() < deadline) {
    if (await fetch(url).then(() => true, () => false)) return;
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error(`${url} did not start`);
}

const args = process.argv.slice(2);
const out = resolve(take(args, "--out") ?? "/tmp/pictures");
const scenarios = (take(args, "--scenarios") ?? "live").split(",");
const hasWallet = args.includes("--wallet");
const hasGallery = args.includes("--gallery");
const shotArgs = [...args.filter((argument) => !["--wallet", "--gallery"].includes(argument)), ...(hasGallery ? ["/gallery"] : [])];

const [apiPort, webPort] = [await freePort(), await freePort()];
const site = `http://localhost:${webPort}`;
const env = {
  ...process.env,
  NEXT_PUBLIC_APP_ENV: "staging", NEXT_PUBLIC_CHAIN_ID: "46630",
  NEXT_PUBLIC_API_URL: `http://localhost:${apiPort}`, NEXT_PUBLIC_RPC_URL: `http://localhost:${apiPort}/rpc`,
  NEXT_PUBLIC_EXPLORER_URL: "https://explorer.testnet.chain.robinhood.com",
  NEXT_PUBLIC_FACTORY_ADDRESS: "0xfac70000000000000000000000000000000000a1",
  NEXT_PUBLIC_SITE_URL: site, NEXT_PUBLIC_REPO_URL: "https://github.com/quillexdev/azara",
};
const next = join(WEB, "node_modules/.bin/next");

const gallery = join(WEB, "app/(site)/gallery");
if (hasGallery) await cp(join(import.meta.dirname, "gallery"), gallery, { recursive: true });
await rm(join(WEB, ".next"), { recursive: true, force: true });
const isBuilt = (await run(next, ["build"], { env })) === 0;
await rm(gallery, { recursive: true, force: true });
if (!isBuilt) process.exit(1);

let failed = false;
for (const scenario of scenarios) {
  const folder = join(out, scenario);
  await mkdir(folder, { recursive: true });
  // Next keeps answers of the API on disk. They would leak from one scenario into the next.
  await rm(join(WEB, ".next/cache/fetch-cache"), { recursive: true, force: true });
  const fixture = await startFixture({ port: apiPort, scenario });
  const log = await open(join(folder, "server.log"), "w");
  const server = spawn(next, ["start", "--port", String(webPort)], { cwd: WEB, env, stdio: ["ignore", log.fd, log.fd] });
  try {
    await waitFor(site);
    const init = join(folder, "init.js");
    if (hasWallet) {
      await writeFile(init, `window.FIXTURE_PORT = ${apiPort};\n${await readFile(join(import.meta.dirname, "fixture-wallet.js"), "utf8")}`);
    }
    const code = await run("node", [SHOTS, site, "--out", folder, ...(hasWallet ? ["--init", init] : []), ...shotArgs]);
    failed ||= code !== 0;
  } finally {
    server.kill();
    await new Promise((done) => server.on("exit", done));
    await log.close();
    await fixture.close();
  }
}
process.exit(failed ? 1 : 0);
