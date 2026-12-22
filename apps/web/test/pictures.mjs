// Only for checks on the workbench. Builds the site against the fixture, starts both, and takes
// pictures of the given pages with services/ops/scripts/shots.mjs.
//
//   pnpm --filter @azara/web run pictures --out /tmp/home [--scenarios live,empty] [--wallet] / /explore
//   pnpm --filter @azara/web run pictures --out /tmp/gallery --gallery
//   pnpm --filter @azara/web run pictures --then "node --input-type=module - < /tmp/flow.mjs"
//
// `--wallet` puts a test wallet into the browser. `--gallery` adds a page with every component in
// all of its states. `--then` runs a command in services/ops, where Playwright is, instead of taking
// pictures. It gets SITE_URL, SCENARIO and WALLET_SCRIPT, the file that puts the wallet into a page.
// `--skip-build` takes the last build of this commit. Every other option goes to shots.mjs.
// The build writes to .next, so never run this twice at the same time on the same commit.
import { spawn } from "node:child_process";
import { cp, mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { startFixture } from "./fixture-api.mjs";

const WEB = resolve(import.meta.dirname, "..");
const OPS = resolve(WEB, "../../services/ops");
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
/** Inside of this checkout, because other checkouts may do the same at the same time. */
const out = resolve(take(args, "--out") ?? join(WEB, ".next/pictures"));
const scenarios = (take(args, "--scenarios") ?? "live").split(",");
const then = take(args, "--then");
const [hasWallet, hasGallery, isBuilt] = ["--wallet", "--gallery", "--skip-build"].map((name) => {
  const at = args.indexOf(name);
  return at !== -1 && args.splice(at, 1).length === 1;
});
if (hasGallery) args.push("/gallery");

// The build contains its own addresses, so its ports belong to it.
const portsFile = join(WEB, ".next/ports.json");
const [apiPort, webPort] = isBuilt ? JSON.parse(await readFile(portsFile, "utf8")) : [await freePort(), await freePort()];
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

if (!isBuilt) {
  const gallery = join(WEB, "app/(site)/gallery");
  if (hasGallery) await cp(join(import.meta.dirname, "gallery"), gallery, { recursive: true });
  await rm(join(WEB, ".next"), { recursive: true, force: true });
  const code = await run(next, ["build"], { env });
  await rm(gallery, { recursive: true, force: true });
  if (code !== 0) process.exit(1);
  await writeFile(portsFile, JSON.stringify([apiPort, webPort]));
}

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
    const wallet = join(folder, "wallet.js");
    await writeFile(wallet, `window.FIXTURE_PORT = ${apiPort};\n${await readFile(join(import.meta.dirname, "fixture-wallet.js"), "utf8")}`);
    const code = then === undefined
      ? await run("node", ["scripts/shots.mjs", site, "--out", folder, ...(hasWallet ? ["--init", wallet] : []), ...args], { cwd: OPS })
      : await run(then, [], {
          cwd: OPS, shell: true, env: { ...process.env, SITE_URL: site, SCENARIO: scenario, WALLET_SCRIPT: wallet },
        });
    failed ||= code !== 0;
  } finally {
    server.kill();
    await new Promise((done) => server.on("exit", done));
    await log.close();
    await fixture.close();
  }
}
process.exit(failed ? 1 : 0);
