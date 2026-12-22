// A whole Azara around an autopilot that a test can kill at any moment: a private chain, a
// database, and the real services, all from their source. The autopilot reaches the chain through
// this process, which therefore knows of every transaction before the chain does.
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { startChain } from "@azara/chain/testing/anvil";
import { freePort } from "@azara/chain/testing/ports";
import { launchSteps, opsRuns, outboxTxs } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { Address, Hex } from "@azara/protocol";
import { factoryAbi } from "@azara/protocol/abi";
import type { LaunchStepId } from "@azara/protocol/launch";
import { and, asc, eq, isNotNull } from "drizzle-orm";
import pg from "pg";
import { keccak256, recoverTransactionAddress } from "viem";
import { lowercase } from "../context.ts";
import { createWallets } from "../wallets.ts";
import { COMMIT } from "./setup.ts";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
/** Both environments know it. */
export const SECRET = "a secret that both environments share, 32";
const START_AGAIN_MS = 100;
const TICK_MS = 300;

type Env = Record<string, string>;
export type Answer = { status?: number; body: unknown };
/** What the launch asks from outside, and what a test may answer instead. */
export type Stage = {
  /** Whether a suite passes. */
  suite: (command: string) => boolean;
  evidence: () => unknown;
  /** What the other environment answers to `GET /v1/internal/launch`. */
  peer: (request: IncomingMessage) => Answer;
  claim: (question: { account: Address; distributor: Address }) => Promise<Hex>;
  recompute: (question: { distributor: Address; epoch: string }) => void;
  isSiteOpen: () => Promise<boolean>;
};

export type Launch = Awaited<ReturnType<typeof startLaunch>>;

/** Nobody is left who could hear an answer. */
class Killed extends Error {}

/** Runs a program from its source, and starts it again whatever ended it, as Railway does. */
function keepRunning(file: string, env: Env, logFile: string) {
  let child: ChildProcess | null = null;
  let isWanted = true;
  let ended: Promise<number | null> = Promise.resolve(null);
  const start = () => {
    const log = openSync(logFile, "a");
    const started = spawn(process.execPath, [path.join(ROOT, file)], { cwd: ROOT, env, stdio: ["ignore", log, log] });
    closeSync(log); // the program has its own copy
    child = started;
    ended = new Promise((resolve) => {
      started.once("exit", (code) => {
        resolve(code);
        setTimeout(() => {
          if (isWanted && child === started) start();
        }, START_AGAIN_MS);
      });
    });
  };
  start();
  return {
    kill: () => child?.kill("SIGKILL"),
    /** Stops it as Railway does, and returns its exit code. */
    stop: async () => {
      isWanted = false;
      child?.kill("SIGTERM");
      return await ended;
    },
    /** Starts it again after `stop`. */
    resume: () => {
      isWanted = true;
      start();
    },
  };
}

export async function startLaunch(options: { appEnv: "rehearsal" | "production"; postgresPort: number; stage?: Partial<Stage> }) {
  const { appEnv, postgresPort } = options;
  const isProduction = appEnv === "production";
  const folder = mkdtempSync(path.join(tmpdir(), "azara-launch-"));
  const { secrets, addresses } = createWallets(appEnv);
  const treasury = addresses.Treasury;
  execFileSync(process.execPath, ["services/attester/fetch-engine.mjs"], { cwd: ROOT, stdio: "ignore" });
  const [chain, database] = await Promise.all([
    startChain(Math.floor(Date.now() / 1_000), isProduction ? 4_663 : 46_630), createTestDatabase(postgresPort),
  ]);
  const { db } = database.app;

  /** Everywhere the autopilot has been killed so far. */
  const deaths = new Set<string>();
  let isDeadly = false;
  /** Kills the autopilot the first time that it gets here. */
  const reach = (place: string): void => {
    if (!isDeadly || deaths.has(place)) return;
    deaths.add(place);
    autopilot.kill();
    throw new Killed(place);
  };

  let clock: NodeJS.Timeout | undefined;
  const suites: string[] = [];
  const stage: Stage = {
    suite: () => true, evidence: () => ({}), peer: () => ({ status: 404, body: {} }),
    claim: () => Promise.reject(new Error("nobody expected a claim")), recompute: () => undefined, isSiteOpen: () => Promise.resolve(true),
    ...options.stage,
  };
  const answer = async (request: IncomingMessage): Promise<Answer> => {
    const { url = "" } = request;
    const body = await readBody(request);
    if (url === "/rpc") return { body: await passOn(body) };
    if (url === "/v1/internal/launch") return stage.peer(request);
    if (url === "/explore") return { status: (await stage.isSiteOpen()) ? 200 : 307, body: {} };
    reach(`before ${url} ${body}`);
    const result = await play(url, JSON.parse(body));
    reach(`after ${url} ${body}`);
    return result;
  };
  const play = async (url: string, question: unknown): Promise<Answer> => {
    switch (url) {
      case "/tools/run": {
        const command = String(question);
        const passed = stage.suite(command);
        suites.push(command);
        const summary = { scenarios: [{ id: "C1", result: passed ? "passed" : "failed" }] };
        await db.insert(opsRuns).values({ command, commit: env.APP_COMMIT ?? "", passed, summary, startedAt: new Date(), finishedAt: new Date() });
        return { body: passed };
      }
      case "/tools/evidence":
        return { body: stage.evidence() };
      case "/tools/claim":
        return { body: await stage.claim(question as { account: Address; distributor: Address }) };
      case "/tools/recompute":
        stage.recompute(question as { distributor: Address; epoch: string });
        return { body: null };
      default:
        return { status: 404, body: null };
    }
  };
  /** Hands a request on to the chain. A transaction of the Treasury can kill the autopilot before and after that. */
  const passOn = async (body: string): Promise<unknown> => {
    const calls = [JSON.parse(body)].flat() as { method: string; params: [Hex] }[];
    const raw = calls.find(({ method }) => method === "eth_sendRawTransaction")?.params[0];
    const isOurs = raw !== undefined && lowercase(await recoverTransactionAddress({ serializedTransaction: raw as `0x02${string}` })) === treasury;
    if (isOurs) reach(`before sending ${keccak256(raw)}`);
    const response = await fetch(chain.url, { method: "POST", headers: { "content-type": "application/json" }, body });
    const result: unknown = await response.json();
    if (isOurs) reach(`after sending ${keccak256(raw)}`);
    return result;
  };
  const server = createServer((request, response) => {
    answer(request).then(({ status = 200, body }) => {
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    }, (error: unknown) => {
      if (error instanceof Killed) response.destroy();
      else response.writeHead(500).end(String(error));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const stageUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // Everything is as scripts/set-environment.mjs sets it, except for the clocks and the pace.
  const [apiPort, opsPort, ...otherPorts] = await Promise.all(Array.from({ length: 5 }, async () => String(await freePort())));
  const secretsOf = (service: string) => Object.fromEntries(secrets.filter((item) => item.service === service).map(({ name, value }) => [name, value]));
  const maxPool = isProduction ? "ETH=2,WETH=2,USDG=5000" : "ETH=2,WETH=2,StagingUSD=5000";
  const shared: Env = {
    PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", APP_ENV: appEnv, APP_COMMIT: COMMIT, MAX_POOL: maxPool,
    CHAIN_ID: isProduction ? "4663" : "46630", FACTORY_ADDRESS: addresses.AzaraFactory ?? "",
    SUPPORTED_ASSETS: isProduction ? "ETH,WETH,USDG" : `ETH,WETH:${addresses.RehearsalWETH ?? ""}:18:Wrapped Ether,StagingUSD:${addresses.StagingUSD ?? ""}:6:Staging USD`,
    ALLOWED_PERIODS: isProduction ? "86400,604800,2592000" : "60,600", SAFE_MODE: "age", SAFE_LAG_SECONDS: "1", RPC_REQUESTS_PER_SECOND: "500",
    EXPLORER_URL: "", EXPLORER_API_URL: "",
  };
  const app = { ...shared, DATABASE_URL: database.urls.app, RPC_URLS_A: chain.url };
  const site = { PUBLIC_API_URL: `http://127.0.0.1:${apiPort ?? ""}`, WEB_ORIGIN: "http://127.0.0.1:3000" };
  const signer = { MAX_TX_FEE_WEI: "50000000000000000" };
  const env: Env = {
    ...app, ...site, ...secretsOf("ops"), PORT: opsPort ?? "", RPC_URLS_A: `${stageUrl}/rpc`, RPC_URLS_B: chain.url,
    PUBLISHER_ADDRESS: addresses.Publisher, ATTESTER_ADDRESS: addresses.Attester, WEB_URL: stageUrl, STAGE_URL: stageUrl,
    SITE_PREVIEW_SECRET: SECRET, INTERNAL_HMAC_SECRET: SECRET, DATABASE_ADMIN_URL: database.urls.admin, BACKUP_DIR: path.join(folder, "backups"),
    ...(isProduction ? { PEER_API_URL: stageUrl } : { SOAK_SECONDS: "3" }),
  };
  const logOf = (name: string) => path.join(folder, `${name}.log`);
  const services = (
    [
      ["api", { ...app, ...site, PORT: apiPort, INTERNAL_HMAC_SECRET: SECRET }],
      ["indexer", { ...app, PORT: otherPorts[0] }],
      ["publisher", { ...app, ...site, ...signer, ...secretsOf("publisher"), PORT: otherPorts[1] }],
      ["attester", {
        ...shared, ...signer, ...secretsOf("attester"), PORT: otherPorts[2], DATABASE_URL: database.urls.attester, RPC_URLS_B: chain.url,
        ATTESTER_RPC_INDEPENDENT: String(isProduction),
      }],
    ] as [string, Env][]
  ).map(([name, variables]) => keepRunning(`services/${name}/src/main.ts`, variables, logOf(name)));
  const autopilot = keepRunning("services/ops/src/testing/launch-child.ts", env, logOf("autopilot"));

  // The moment a step begins, before it has done anything.
  const listener = new pg.Client({ connectionString: database.urls.admin });
  await listener.connect();
  await listener.query(`
    create function tell() returns trigger language plpgsql as $$ begin perform pg_notify('steps', new.id); return new; end $$;
    create trigger tell after update on launch_steps for each row when (new.state = 'running' and old.state <> 'running') execute function tell();
    listen steps;`);
  listener.on("notification", ({ payload }) => {
    try {
      reach(`step ${payload ?? ""}`);
    } catch {
      // It is dead now, which is all that was wanted.
    }
  });

  const readSteps = async () => new Map((await db.select().from(launchSteps)).map((step) => [step.id, step]));
  return {
    addresses, chain, database, db, deaths, env, autopilot, suites, stage, readSteps,
    /** From now on, the autopilot dies once at every place that it gets to. */
    haunt: () => { isDeadly = true; },
    /** Lets the chain run ahead, a little at a time, so that every service still keeps up. */
    hurry: (seconds: number) => {
      clearInterval(clock);
      clock = setInterval(() => void chain.wait(seconds).catch(() => undefined), TICK_MS);
    },
    /**
     * What each transaction of the Treasury was for, in the order of their nonces. Throws unless
     * all of them succeeded, the chain has not one more, and each new distributor was wanted.
     */
    spent: async (): Promise<string[]> => {
      // One that was never signed has no nonce, and nobody can send it any more.
      const isSigned = and(eq(outboxTxs.sender, treasury), isNotNull(outboxTxs.nonce));
      const rows = await db.select().from(outboxTxs).where(isSigned).orderBy(asc(outboxTxs.nonce));
      const purposes = rows.map(({ purpose }) => purpose);
      const wrong = rows.find(({ status, nonce }, i) => status !== "confirmed" || nonce !== i);
      if (wrong !== undefined) throw new Error(`${wrong.purpose} is ${wrong.status} with nonce ${String(wrong.nonce)}: ${wrong.error ?? ""}`);
      const count = await chain.client.getTransactionCount({ address: treasury });
      if (count !== rows.length) throw new Error(`the Treasury has sent ${count} transactions, not ${rows.length}`);
      const created = count === 0 ? [] : await chain.client.getContractEvents({
        abi: factoryAbi, address: shared.FACTORY_ADDRESS as Address, eventName: "DistributorCreated", args: { owner: treasury }, fromBlock: 0n,
      });
      const wanted = purposes.filter((purpose) => purpose.endsWith(":create"));
      if (created.length !== wanted.length) throw new Error(`there are ${created.length} distributors, and only ${wanted.length} were wanted`);
      return purposes;
    },
    /** What a program wrote, for the message of a test that fails. */
    logOf: (name: string) => readFileSync(logOf(name), "utf8"),
    /** The services look for the factory only once a minute. A new process looks at once. */
    restartServices: () => { for (const service of services) service.kill(); },
    untilStep: async (id: LaunchStepId, state: string, seconds: number, detail = "") => {
      const deadline = Date.now() + 1_000 * seconds;
      for (;;) {
        const step = (await readSteps()).get(id);
        if (step?.state === state && (step.detail.message ?? "").includes(detail)) return step;
        if (Date.now() > deadline) throw new Error(`${id} never became ${state} ${detail}, it is ${JSON.stringify(step)}\n${readFileSync(logOf("autopilot"), "utf8").slice(-6_000)}`);
        await sleep(50);
      }
    },
    stop: async () => {
      isDeadly = false;
      clearInterval(clock);
      await Promise.all([autopilot, ...services].map(async (program) => {
        const stopping = program.stop();
        await Promise.race([stopping, sleep(5_000)]);
        program.kill();
      }));
      await listener.end();
      server.closeAllConnections();
      server.close();
      chain.stop();
      await database.drop();
      rmSync(folder, { recursive: true, force: true });
    },
  };
}

async function readBody(request: IncomingMessage): Promise<string> {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part as Buffer);
  return Buffer.concat(parts).toString("utf8");
}
