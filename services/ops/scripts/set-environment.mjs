// Prepares one environment on Railway and Vercel: which services run there, how they run,
// and all of their variables. Running it again brings everything back to what this file says.
//
//   node services/ops/scripts/set-environment.mjs <rehearsal|staging|production> [--commit <sha>]
//
// The first time it creates the services and then asks for the wallets, whose public addresses
// it reads from the list that create-wallets.mjs writes. Every other secret is made here once and kept.
// Secrets travel through standard input and are never printed. Nothing is deployed: `railway up`
// and `vercel deploy` do that.
//
// The owner may name RPC servers, a webhook for alarms and other limits in the file owner.env, see docs/00.
// What somebody sets in Railway itself is replaced here, so that file is the place for it.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PROJECT = "bb363dd4-5def-4a7f-846c-6efbbb98dbf5";
const REPOSITORY = "https://github.com/quillexdev/azara";
const REGION = "iad";
const GB = 1_000_000_000;
const CHAIN = "http://chain.railway.internal:8545";

/** When a factory is replaced, the address of the old one goes into `olderFactories` of its environment. */
const ENVIRONMENTS = {
  rehearsal: {
    id: "50914331-8239-4a1e-8561-adbb99ea86da",
    web: { project: "azara-rehearsal", url: "https://azara-rehearsal.vercel.app", rpc: "https://chain-rehearsal.up.railway.app/web" },
    chainId: 46630,
    // Each service has doors of its own, so that a fault test can shut them one by one.
    rpcA: `${CHAIN}/a1,${CHAIN}/a2`,
    rpcB: `${CHAIN}/b`,
    rpcOps: `${CHAIN}/ops`,
    explorer: ["", ""],
    // Nothing settles the private chain on Ethereum, so blocks count by their age.
    safe: { SAFE_MODE: "age", SAFE_LAG_SECONDS: "5" },
    assets: ({ RehearsalWETH, StagingUSD }) => `ETH,WETH:${RehearsalWETH}:18:Wrapped Ether,StagingUSD:${StagingUSD}:6:Staging USD`,
    maxPool: "ETH=2,WETH=2,StagingUSD=5000",
    periods: "60,600",
    requestsPerSecond: "200",
  },
  staging: {
    id: "8277c27c-5be8-4dbc-b050-4f4ee5295e72",
    web: { project: "azara-staging", url: "https://azara-staging.vercel.app", rpc: "https://rpc.testnet.chain.robinhood.com" },
    chainId: 46630,
    rpcA: "https://rpc.testnet.chain.robinhood.com",
    rpcB: "https://robinhood-sepolia-rpc.publicnode.com",
    explorer: ["https://explorer.testnet.chain.robinhood.com", "https://explorer.testnet.chain.robinhood.com/api/"],
    safe: { SAFE_MODE: "tag" },
    assets: ({ StagingUSD }) => `ETH,WETH,StagingUSD:${StagingUSD}:6:Staging USD`,
    maxPool: "ETH=2,WETH=2,StagingUSD=5000",
    periods: "600,86400,604800,2592000",
    requestsPerSecond: "5",
    peer: "production",
  },
  production: {
    id: "c2aa64be-a695-4599-b6f9-bd6a80065a9c",
    web: { project: "azara", url: "https://azara-psi.vercel.app", rpc: "https://rpc.mainnet.chain.robinhood.com" },
    chainId: 4663,
    rpcA: "https://rpc.mainnet.chain.robinhood.com",
    rpcB: "https://robinhood.daybreak-rpc.network",
    explorer: ["https://robinhoodchain.blockscout.com", "https://robinhoodchain.blockscout.com/api/"],
    safe: { SAFE_MODE: "tag" },
    assets: () => "ETH,WETH,USDG",
    maxPool: "ETH=2,WETH=2,USDG=5000",
    periods: "86400,604800,2592000",
    requestsPerSecond: "5",
    peer: "staging",
  },
};

const [name, ...rest] = process.argv.slice(2);

/**
 * The Hobby plan allows 8 vCPU and 8 GB for one replica. See D-21. A service starts again
 * whatever ended it. A command of `ops` runs once, except for the autopilot, which nobody
 * watches for months: it has to start again after every failure, and keeps the copies of the
 * database. The rehearsal has a second publisher, to prove that only one of them works. See D-48.
 */
const SERVICES = {
  api: { cpu: 1, memory: 1, restart: "ALWAYS", health: "/readyz" },
  indexer: { cpu: 2, memory: 2, restart: "ALWAYS", health: "/readyz" },
  publisher: { cpu: 2, memory: 4, restart: "ALWAYS", health: "/readyz", replicas: name === "rehearsal" ? 2 : 1 },
  attester: { cpu: 2, memory: 4, restart: "ALWAYS", health: "/readyz" },
  ops: { cpu: 4, memory: 8, ...(name === "rehearsal" ? { restart: "NEVER" } : { restart: "ON_FAILURE", retries: 10_000, volume: "/backups" }) },
};

function fail(message) {
  console.error(message);
  process.exit(2);
}

/** Runs a command with this text as its input, and returns what it printed. */
function run(command, args, input = "") {
  // On Windows both tools are .cmd files, which need a shell and quotes.
  const isWindows = process.platform === "win32";
  if (isWindows && args.some((word) => /["%\r\n]/.test(word))) throw new Error(`${command} got an argument that a shell would change`);
  const words = isWindows ? args.map((word) => (/^[\w@./:=-]+$/.test(word) ? word : `"${word}"`)) : args;
  const { status, stdout, stderr, error } = spawnSync(command, words, { cwd: root, encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024, shell: isWindows });
  if (error !== undefined) throw error;
  if (status !== 0) throw new Error(`${command} ${args[0]} failed: ${stderr || stdout}`);
  return stdout;
}

function ask(query, variables) {
  const { data, errors } = JSON.parse(run("railway", ["api", query, "--variables", "@-", "--compact"], JSON.stringify(variables)));
  if (errors?.length > 0) throw new Error(errors.map(({ message }) => message).join(". "));
  return data;
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const environment = ENVIRONMENTS[name] ?? fail("the first argument is rehearsal, staging or production");

/** Lines like `RPC_URL_PRIMARY=https://…   # a remark`. An empty value counts as none. */
function readOwner() {
  const file = path.join(root, "owner.env");
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
  return Object.fromEntries(lines.map((line) => /^([A-Z_]+)=([^\s#]\S*)/.exec(line)).filter((found) => found !== null).map(([, key, value]) => [key, value]));
}
const owner = readOwner();
/** The owner's servers are for mainnet. They come first, and the public ones help out. */
const withOwner = (key, others) => (name === "production" && owner[key] !== undefined ? `${owner[key]},${others}` : others);
const rpcA = withOwner("RPC_URL_PRIMARY", environment.rpcA);
const rpcB = withOwner("RPC_URL_SECONDARY", environment.rpcB);
/** Two hosts with the same last two names, such as a.example.com and b.example.com, count as one provider. */
const providersOf = (urls) => urls.split(",").map((url) => new URL(url).hostname.split(".").slice(-2).join("."));
const isIndependent = !providersOf(rpcB).some((provider) => providersOf(rpcA).includes(provider));
if (name !== "rehearsal" && !isIndependent) {
  console.warn("The publisher and the attester share a provider of RPC servers. /status says so, and mainnet stays closed until the attester has one of its own.");
}
/** Only the owner raises the limits of docs/13 section 5. */
const maxPool = name === "production" && owner.MAX_POOL !== undefined ? owner.MAX_POOL : environment.maxPool;
if (!/^ETH=[\d.]+,WETH=[\d.]+,\w+=[\d.]+$/.test(maxPool)) fail("MAX_POOL in owner.env must look like ETH=2,WETH=2,USDG=5000");
const commitAt = rest.indexOf("--commit");
const commit = commitAt >= 0 ? rest[commitAt + 1] : run("git", ["rev-parse", "HEAD"]).trim();
if (!/^[0-9a-f]{40}$/.test(commit ?? "")) fail("--commit needs the full hash of a commit");

// 1. The services, and how they run.

const project = ask("query ($id: String!) { project(id: $id) { services { edges { node { id name } } } } }", { id: PROJECT }).project;
const idOf = Object.fromEntries(project.services.edges.map(({ node }) => [node.name, node.id]));
for (const service of Object.keys(SERVICES)) {
  if (idOf[service] !== undefined) continue;
  // A new service has to begin in the environment that the others were copied from.
  const input = { projectId: PROJECT, environmentId: ENVIRONMENTS.production.id, name: service };
  idOf[service] = ask("mutation ($input: ServiceCreateInput!) { serviceCreate(input: $input) { id } }", { input }).serviceCreate.id;
  console.log(`created the service ${service}`);
}

const settings = Object.entries(SERVICES).map(([service, { cpu, memory, restart, retries, health, replicas = 1 }]) => [
  idOf[service],
  {
    deploy: {
      limitOverride: { containers: { cpu, memoryBytes: memory * GB } },
      restartPolicyType: restart,
      ...(retries === undefined ? {} : { restartPolicyMaxRetries: retries }),
      multiRegionConfig: { [REGION]: { numReplicas: replicas } },
      ...(health === undefined ? {} : { healthcheckPath: health, healthcheckTimeout: 300 }),
    },
  },
]);
ask(
  "mutation ($id: String!, $patch: EnvironmentConfig!, $text: String!) { environmentPatchCommit(environmentId: $id, patch: $patch, commitMessage: $text, skipDeploys: true) }",
  { id: environment.id, patch: { services: Object.fromEntries(settings) }, text: `Settings at ${commit.slice(0, 7)}` },
);

const configOf = (id) => ask("query ($id: String!) { environment(id: $id) { config } }", { id }).environment.config;
const mountsOf = (service) => Object.values(configOf(environment.id).services[idOf[service]]?.volumeMounts ?? {}).map(({ mountPath }) => mountPath);
for (const [service, { volume: mountPath }] of Object.entries(SERVICES)) {
  if (mountPath === undefined || mountsOf(service).includes(mountPath)) continue;
  const input = { projectId: PROJECT, environmentId: environment.id, serviceId: idOf[service], mountPath, region: REGION };
  ask("mutation ($input: VolumeCreateInput!) { volumeCreate(input: $input) { id } }", { input });
  console.log(`created a volume at ${mountPath} for ${service}`);
}
const domainOf = (config) => Object.keys(config.services[idOf.api]?.networking?.serviceDomains ?? {})[0];
if (domainOf(configOf(environment.id)) === undefined) {
  const input = { serviceId: idOf.api, environmentId: environment.id, targetPort: 8080 };
  ask("mutation ($input: ServiceDomainCreateInput!) { serviceDomainCreate(input: $input) { domain } }", { input });
}
const config = configOf(environment.id);
const publicApi = `https://${domainOf(config) ?? fail("the API has no public address")}`;

// 2. The wallets. Only their addresses are needed here.

const walletFile = path.join(root, ".run", `${name}.wallets.txt`);
if (!existsSync(walletFile)) {
  fail(
    `The services of ${name} are ready for their wallets. Create them, then run this again:\n` +
      `  node services/ops/scripts/create-wallets.mjs --environment ${name}`,
  );
}
const wallets = Object.fromEntries([...readFileSync(walletFile, "utf8").matchAll(/^(\w+)\s+(0x[0-9a-f]{40})\r?$/gm)].map(([, who, address]) => [who, address]));
if (wallets.Publisher === undefined || wallets.Attester === undefined || wallets.AzaraFactory === undefined) {
  fail(`${walletFile} does not list the addresses of the wallets`);
}

// 3. The variables.

const secret = () => randomBytes(32).toString("hex");
const hasVariable = (service, variable, of = config) => Object.keys(of.services[idOf[service]]?.variables ?? {}).includes(variable);
/** Keeps a secret that exists, and makes one that doesn't. */
const kept = (service, variable, make = secret) => (hasVariable(service, variable) ? {} : { [variable]: make() });
const readSecret = (service, variable, where) =>
  JSON.parse(run("railway", ["variable", "list", "--service", service, "--environment", where, "--json"]))[variable] ??
  fail(`${variable} of ${service} in ${where} could not be read`);

const peer = environment.peer === undefined ? undefined : { name: environment.peer, config: configOf(ENVIRONMENTS[environment.peer].id) };
const peerApi = peer === undefined ? undefined : domainOf(peer.config);
/** Staging and production sign their messages to each other with the same secret. */
const peerSecret = () =>
  peer !== undefined && hasVariable("api", "INTERNAL_HMAC_SECRET", peer.config) ? readSecret("api", "INTERNAL_HMAC_SECRET", peer.name) : secret();

const databaseUrl = (role, password) =>
  `postgres://${role}:\${{ops.${password}}}@\${{Postgres.RAILWAY_PRIVATE_DOMAIN}}:5432/\${{Postgres.PGDATABASE}}`;

/** What isn't set any more is sent as an empty text, because leaving it out would keep the value from before. */
const common = {
  APP_ENV: name, APP_COMMIT: commit, PORT: "8080", RAILWAY_DEPLOYMENT_DRAINING_SECONDS: "30",
  ALERT_WEBHOOK_URL: name === "rehearsal" ? "" : (owner.ALERT_WEBHOOK_URL ?? ""),
};
const chain = {
  CHAIN_ID: String(environment.chainId),
  FACTORY_ADDRESS: wallets.AzaraFactory,
  OLDER_FACTORIES: (environment.olderFactories ?? []).join(","),
  SUPPORTED_ASSETS: environment.assets(wallets),
  MAX_POOL: maxPool,
  ALLOWED_PERIODS: environment.periods,
  EXPLORER_URL: environment.explorer[0],
  EXPLORER_API_URL: environment.explorer[1],
  RPC_REQUESTS_PER_SECOND: environment.requestsPerSecond,
  ...environment.safe,
};
const app = { ...common, ...chain, DATABASE_URL: databaseUrl("azara_app", "APP_DB_PASSWORD") };
const site = { PUBLIC_API_URL: publicApi, WEB_ORIGIN: environment.web.url };
/** 0.005 ETH, far above what a proposal costs. A higher price than that waits. */
const signer = { MAX_TX_FEE_WEI: "5000000000000000" };

const variables = {
  api: {
    ...app, ...site,
    RPC_URLS_A: rpcA,
    ...kept("api", "INTERNAL_HMAC_SECRET", peerSecret),
    ...kept("api", "SITE_SERVER_KEY"),
  },
  indexer: { ...app, RPC_URLS_A: rpcA },
  publisher: { ...app, ...site, ...signer, RPC_URLS_A: rpcA },
  attester: {
    ...common, ...chain, ...signer,
    DATABASE_URL: databaseUrl("azara_attester", "ATTESTER_DB_PASSWORD"),
    RPC_URLS_B: rpcB,
    ATTESTER_RPC_INDEPENDENT: String(isIndependent),
  },
  ops: {
    ...app, ...site,
    RPC_URLS_A: environment.rpcOps ?? rpcA,
    RPC_URLS_B: rpcB,
    // Only this service can change the tables, because nobody can reach it from outside.
    DATABASE_ADMIN_URL: "postgres://${{Postgres.PGUSER}}:${{Postgres.PGPASSWORD}}@${{Postgres.RAILWAY_PRIVATE_DOMAIN}}:5432/${{Postgres.PGDATABASE}}",
    ...kept("ops", "APP_DB_PASSWORD"),
    ...kept("ops", "ATTESTER_DB_PASSWORD"),
    ...kept("ops", "MIGRATOR_DB_PASSWORD"),
    ...kept("ops", "SITE_PREVIEW_SECRET"),
    INTERNAL_HMAC_SECRET: "${{api.INTERNAL_HMAC_SECRET}}",
    // Only to look for it in public files.
    SITE_SERVER_KEY: "${{api.SITE_SERVER_KEY}}",
    PUBLISHER_ADDRESS: wallets.Publisher,
    ATTESTER_ADDRESS: wallets.Attester,
    WEB_URL: environment.web.url,
    ...(peerApi === undefined ? {} : { PEER_API_URL: `https://${peerApi}` }),
    // In the rehearsal the command changes from run to run.
    ...(name === "rehearsal" ? { CHAIN_ADMIN_SECRET: "${{chain.CHAIN_ADMIN_SECRET}}" } : { OPS_COMMAND: "autopilot" }),
  },
};
for (const [service, values] of Object.entries(variables)) {
  ask("mutation ($input: VariableCollectionUpsertInput!) { variableCollectionUpsert(input: $input) }", {
    input: {
      projectId: PROJECT, environmentId: environment.id, serviceId: idOf[service], skipDeploys: true,
      variables: { RAILWAY_DOCKERFILE_PATH: `services/${service}/Dockerfile`, ...values },
    },
  });
  console.log(`${service}: ${Object.keys(values).length} variables set`);
}

// 4. The website. What starts with NEXT_PUBLIC_ becomes part of the pages, so it needs a new build.

const web = {
  NEXT_PUBLIC_APP_ENV: name,
  NEXT_PUBLIC_CHAIN_ID: String(environment.chainId),
  NEXT_PUBLIC_API_URL: publicApi,
  NEXT_PUBLIC_RPC_URL: environment.web.rpc,
  NEXT_PUBLIC_EXPLORER_URL: environment.explorer[0],
  NEXT_PUBLIC_FACTORY_ADDRESS: wallets.AzaraFactory,
  NEXT_PUBLIC_OLDER_FACTORIES: chain.OLDER_FACTORIES,
  NEXT_PUBLIC_SITE_URL: environment.web.url,
  NEXT_PUBLIC_REPO_URL: REPOSITORY,
};
const entries = Object.entries(web).map(([key, value]) => ({ key, value, type: "plain", target: ["production"] }));
for (const [service, key] of [["ops", "SITE_PREVIEW_SECRET"], ["api", "SITE_SERVER_KEY"]]) {
  entries.push({ key, value: readSecret(service, key, name), type: "sensitive", target: ["production"] });
}
const endpoint = `/v10/projects/${environment.web.project}/env?upsert=true`;
for (const entry of entries) {
  // The tool sends a list in a form that Vercel doesn't understand, so they go one by one.
  const { failed } = JSON.parse(run("vercel", ["api", endpoint, "--method", "POST", "--input", "-", "--raw"], JSON.stringify(entry)));
  if (failed.length > 0) fail(`Vercel refused ${entry.key}: ${failed[0].error.message}`);
}
console.log(`${environment.web.project}: ${entries.length} variables set`);

if (peer !== undefined && peerApi === undefined) console.log(`${peer.name} has no API yet. Run this again once it is prepared.`);
console.log(`\nAPI      ${publicApi}\nWebsite  ${environment.web.url}`);
