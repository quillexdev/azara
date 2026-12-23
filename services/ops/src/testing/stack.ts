// A complete Azara on one machine, for the workbench: Postgres, the private chain, and
// every service with the settings of the rehearsal or of staging. The suites can be tried
// on it before anything is deployed.
import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { freePort } from "@azara/chain/testing/ports";
import { startPostgres } from "@azara/db/testing";
import pg from "pg";
import { buildContracts } from "../contracts/build.ts";
import { openRehearsalChain } from "../rehearsal-chain.ts";
import { createWallets } from "../wallets.ts";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const SERVICES = ["api", "indexer", "publisher", "attester"] as const;
const READY_WITHIN_MS = 60_000;
const START_AGAIN_MS = 1_000;
const STOP_WITHIN_MS = 3_000;
const HUNDRED_ETHER = 100n * 10n ** 18n;
const OFFICIAL_WETH = "0x7943e237c7f95da44e0301572d358911207852fa";

/** The clocks of both test networks. The safe block of the public one is about this far behind. */
const CLOCKS = {
  rehearsal: { ALLOWED_PERIODS: "60,600", SAFE_MODE: "age", SAFE_LAG_SECONDS: "5", RPC_REQUESTS_PER_SECOND: "200" },
  staging: { ALLOWED_PERIODS: "600,86400,604800,2592000", SAFE_MODE: "age", SAFE_LAG_SECONDS: "900", RPC_REQUESTS_PER_SECOND: "5" },
};

type Env = Record<string, string>;
type Program = { stop: () => Promise<void>; signal: () => void };

export type StackOptions = {
  /** Staging is just as patient here as on the public network, but it runs on the private chain, too. */
  appEnv?: keyof typeof CLOCKS;
  /** Leaves everything as it is after `rehearsal-reset`: no contracts, and a Treasury without a balance. */
  isEmpty?: boolean;
  /** Also builds and serves the website. The build writes into `apps/web`, so only one at a time for each checkout. */
  hasWebsite?: boolean;
  /** Keeps what the programs write in this folder. Otherwise it goes when the stack stops. */
  logs?: string | undefined;
};

export type Stack = {
  /** Everything that a command of `ops` needs, the same as in the real environment. */
  env: Env;
  /** The same variables, for a shell. Only the owner can read the file. */
  envFile: string;
  /** Runs a command of `ops` and returns its exit code with everything it wrote. */
  ops: (...command: string[]) => Promise<{ code: number; output: string }>;
  stop: () => Promise<void>;
};

const secret = () => randomBytes(32).toString("hex");

/** Starts a program, and starts it again whatever ended it, as Railway does. */
function keepRunning(args: string[], env: Env, logFile: string, cwd: string): Program {
  let child: ChildProcess;
  let isWanted = true;
  const start = () => {
    const log = openSync(logFile, "a");
    child = spawn(process.execPath, args, { cwd, env, stdio: ["ignore", log, log] });
    closeSync(log); // the program has its own copy
    child.once("exit", () => {
      setTimeout(() => {
        if (isWanted) start();
      }, START_AGAIN_MS);
    });
  };
  start();
  const signal = () => {
    isWanted = false;
    child.kill("SIGTERM");
  };
  return {
    signal,
    stop: async () => {
      const ended = new Promise((resolve) => child.once("exit", resolve));
      signal();
      if (child.exitCode !== null || child.signalCode !== null) return;
      await Promise.race([ended, sleep(STOP_WITHIN_MS)]);
      child.kill("SIGKILL");
    },
  };
}

export async function startStack({ appEnv = "rehearsal", isEmpty = false, hasWebsite = false, logs }: StackOptions = {}): Promise<Stack> {
  const isRehearsal = appEnv === "rehearsal";
  const folder = mkdtempSync(path.join(tmpdir(), "azara-stack-"));
  const programs: Program[] = [];
  /** What has to be undone, also when this process ends in the middle. */
  const undo = [() => { rmSync(folder, { recursive: true, force: true }); }];
  const undoAll = () => {
    for (const step of undo.splice(0).reverse()) step();
  };
  process.once("exit", undoAll);
  const stop = async () => {
    await Promise.all(programs.map((program) => program.stop()));
    process.off("exit", undoAll);
    undoAll();
  };

  const logFolder = logs ?? path.join(folder, "logs");
  mkdirSync(logFolder, { recursive: true });
  // Programs get only their own variables, so that a missing one shows here and not on Railway.
  const own = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", NODE_ENV: "production" };
  const run = async (file: string, args: string[], env: Env = {}, cwd = ROOT) => {
    const running = promisify(execFile)(file, args, { cwd, env: { ...own, ...env }, encoding: "utf8", maxBuffer: 1 << 26 });
    undo.push(() => { running.child.kill(); });
    return await running.then(
      ({ stdout, stderr }) => ({ code: 0, output: `${stdout}${stderr}` }),
      (error: unknown) => {
        const { code, stdout = "", stderr = "" } = error as { code?: number | string; stdout?: string; stderr?: string };
        return { code: typeof code === "number" ? code : 1, output: `${stdout}${stderr}` };
      },
    );
  };
  const succeed = async (what: string, result: ReturnType<typeof run>) => {
    const { code, output } = await result;
    if (code !== 0) throw new Error(`${what} ended with ${code}:\n${output.slice(-4_000)}`);
  };
  /** Starts a program that serves this port, and waits until `readyPath` answers there. */
  const start = async (name: string, args: string[], env: Env, port: string, readyPath: string, cwd = ROOT): Promise<void> => {
    const url = `http://127.0.0.1:${port}`;
    const logFile = path.join(logFolder, `${name}.log`);
    const program = keepRunning(args, { ...own, ...env, PORT: port }, logFile, cwd);
    programs.push(program);
    undo.push(program.signal);
    const deadline = Date.now() + READY_WITHIN_MS;
    while (!(await fetch(`${url}${readyPath}`, { signal: AbortSignal.timeout(5_000) }).then(({ ok }) => ok, () => false))) {
      if (Date.now() > deadline) throw new Error(`${name} is not ready. The end of its log:\n${readFileSync(logFile, "utf8").slice(-4_000)}`);
      await sleep(200);
    }
  };
  const somePort = async () => String(await freePort());

  try {
    const postgres = await startPostgres();
    undo.push(postgres.stop);
    const { output: commit } = await run("git", ["rev-parse", "HEAD"]);
    const { contracts } = buildContracts();
    await Promise.all([
      succeed("building the services", run("pnpm", [...SERVICES.map((name) => `--filter=@azara/${name}`), "run", "build"])),
      succeed("fetching the engine", run(process.execPath, ["services/attester/fetch-engine.mjs"])),
    ]);

    const chainPort = await somePort();
    const chainUrl = `http://127.0.0.1:${chainPort}`;
    const chainSecret = secret();
    await start("chain", ["services/chain/serve.mjs"], {
      CHAIN_INNER_PORT: await somePort(), CHAIN_STATE_FILE: path.join(folder, "chain.json"), CHAIN_ADMIN_SECRET: chainSecret,
    }, chainPort, "/");
    const chain = openRehearsalChain(chainUrl, chainSecret);
    await chain.reset(AbortSignal.timeout(READY_WITHIN_MS));
    if (!isRehearsal) await chain.client.setCode({ address: OFFICIAL_WETH, bytecode: contracts.RehearsalWETH.runtimeCode });

    const databaseUrl = (user: string, password: string) => `postgres://${user}:${password}@127.0.0.1:${postgres.port}/azara`;
    const passwords = { APP_DB_PASSWORD: secret(), ATTESTER_DB_PASSWORD: secret(), MIGRATOR_DB_PASSWORD: secret() };
    const admin = new pg.Client({ connectionString: `postgres://postgres@127.0.0.1:${postgres.port}/postgres` });
    await admin.connect();
    await admin.query("create database azara").finally(() => admin.end());

    const { secrets, addresses } = createWallets(appEnv);
    const { Treasury, Publisher, Attester, AzaraFactory = "", StagingUSD = "", RehearsalWETH = "" } = addresses;
    const secretsOf = (service: string) => Object.fromEntries(secrets.filter((item) => item.service === service).map(({ name, value }) => [name, value]));
    // From here on, everything is as scripts/set-environment.mjs sets it.
    const shared = {
      APP_ENV: appEnv, APP_COMMIT: commit.trim(), CHAIN_ID: "46630", FACTORY_ADDRESS: AzaraFactory,
      SUPPORTED_ASSETS: `ETH,${isRehearsal ? `WETH:${RehearsalWETH}:18:Wrapped Ether` : "WETH"},StagingUSD:${StagingUSD}:6:Staging USD`,
      MAX_POOL: "ETH=2,WETH=2,StagingUSD=5000", EXPLORER_URL: "", EXPLORER_API_URL: "", ...CLOCKS[appEnv],
    };
    const apiPort = await somePort();
    const app = { ...shared, DATABASE_URL: databaseUrl("azara_app", passwords.APP_DB_PASSWORD) };
    const webPort = hasWebsite ? await somePort() : "3000";
    const site = { PUBLIC_API_URL: `http://127.0.0.1:${apiPort}`, WEB_ORIGIN: `http://127.0.0.1:${webPort}` };
    const previewSecret = secret();
    const siteKey = secret();
    const signer = { MAX_TX_FEE_WEI: "5000000000000000" };
    const rpcA = `${chainUrl}/a1,${chainUrl}/a2`;
    const rpcB = `${chainUrl}/b`;
    const peerSecret = secret();
    const env: Env = {
      ...app, ...site, ...passwords, ...secretsOf("ops"), PORT: await somePort(),
      RPC_URLS_A: `${chainUrl}/ops`, RPC_URLS_B: rpcB, DATABASE_ADMIN_URL: databaseUrl("postgres", ""),
      PUBLISHER_ADDRESS: Publisher, ATTESTER_ADDRESS: Attester, WEB_URL: site.WEB_ORIGIN,
      SITE_PREVIEW_SECRET: previewSecret, SITE_SERVER_KEY: siteKey, INTERNAL_HMAC_SECRET: peerSecret, ...(isRehearsal ? { CHAIN_ADMIN_SECRET: chainSecret } : {}),
    };
    const ops = (...command: string[]) => run(process.execPath, ["services/ops/src/main.ts", ...command], env);
    await succeed("database-setup", ops("database-setup"));
    if (!isEmpty) {
      await chain.client.setBalance({ address: Treasury, value: HUNDRED_ETHER });
      await succeed("contracts-deploy", ops("contracts-deploy"));
      await succeed("distribute-gas", ops("distribute-gas"));
    }

    const variables: Record<(typeof SERVICES)[number], Env> = {
      api: { ...app, ...site, RPC_URLS_A: rpcA, INTERNAL_HMAC_SECRET: peerSecret, SITE_SERVER_KEY: siteKey },
      indexer: { ...app, RPC_URLS_A: rpcA },
      publisher: { ...app, ...site, ...signer, RPC_URLS_A: rpcA, ...secretsOf("publisher") },
      attester: {
        ...shared, ...signer, DATABASE_URL: databaseUrl("azara_attester", passwords.ATTESTER_DB_PASSWORD), RPC_URLS_B: rpcB,
        ATTESTER_RPC_INDEPENDENT: "false", ENGINE_DIR: path.join(ROOT, "engine"), ...secretsOf("attester"),
      },
    };
    const startService = async (name: (typeof SERVICES)[number], program: string = name) => {
      const port = name === "api" ? apiPort : await somePort();
      await start(program, ["--enable-source-maps", `services/${name}/dist/main.js`], variables[name], port, "/readyz");
    };
    // The rehearsal has two publishers, of which only one works at a time. See D-48.
    await Promise.all([...SERVICES.map((name) => startService(name)), ...(isRehearsal ? [startService("publisher", "publisher-2")] : [])]);

    if (hasWebsite) {
      const folderOfWeb = path.join(ROOT, "apps/web"); // it reads its own files from the folder it is started in
      const next = path.join(folderOfWeb, "node_modules/next/dist/bin/next");
      const settings = {
        NEXT_PUBLIC_APP_ENV: appEnv, NEXT_PUBLIC_CHAIN_ID: shared.CHAIN_ID, NEXT_PUBLIC_API_URL: site.PUBLIC_API_URL,
        NEXT_PUBLIC_RPC_URL: `${chainUrl}/web`, NEXT_PUBLIC_EXPLORER_URL: "", NEXT_PUBLIC_FACTORY_ADDRESS: AzaraFactory,
        NEXT_PUBLIC_SITE_URL: site.WEB_ORIGIN, NEXT_PUBLIC_REPO_URL: "https://github.com/quillexdev/azara",
        SITE_PREVIEW_SECRET: previewSecret, SITE_SERVER_KEY: siteKey,
      };
      await succeed("building the website", run(process.execPath, [next, "build"], settings, folderOfWeb));
      await start("web", [next, "start", "--port", webPort], settings, webPort, "/", folderOfWeb);
    }

    const envFile = path.join(folder, "ops.env");
    writeFileSync(envFile, Object.entries(env).map(([name, value]) => `${name}='${value}'\n`).join(""), { mode: 0o600 });
    return { env, envFile, ops, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
