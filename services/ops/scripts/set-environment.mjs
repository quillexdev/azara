// Prepares one environment on Railway: which services run there, how they run, and all of
// their variables. Running it again brings everything back to what this file says.
//
//   node services/ops/scripts/set-environment.mjs <rehearsal|staging|production> [--commit <sha>]
//
// The private keys come from create-wallets.mjs, which has to run first. Every other secret
// is made here once and kept. Secrets travel through standard input and are never printed.
// Nothing is deployed: `railway up` does that, one service at a time.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PROJECT = "bb363dd4-5def-4a7f-846c-6efbbb98dbf5";
const GB = 1_000_000_000;

const ENVIRONMENTS = {
  rehearsal: {
    id: "50914331-8239-4a1e-8561-adbb99ea86da",
    web: "https://azara-rehearsal.vercel.app",
    chainId: 46630,
    rpcA: "http://chain.railway.internal:8545/a1,http://chain.railway.internal:8545/a2",
    rpcB: "http://chain.railway.internal:8545/b",
    explorer: ["", ""],
    // The private chain has no `safe` tag that means anything, so blocks count by age.
    safe: { SAFE_MODE: "age", SAFE_LAG_SECONDS: "5" },
    periods: "60,600",
    requestsPerSecond: "200",
  },
  staging: {
    id: "8277c27c-5be8-4dbc-b050-4f4ee5295e72",
    web: "https://azara-staging.vercel.app",
    chainId: 46630,
    rpcA: "https://rpc.testnet.chain.robinhood.com",
    rpcB: "https://robinhood-sepolia-rpc.publicnode.com",
    explorer: ["https://explorer.testnet.chain.robinhood.com", "https://explorer.testnet.chain.robinhood.com/api/"],
    safe: { SAFE_MODE: "tag" },
    periods: "600,86400,604800,2592000",
    requestsPerSecond: "5",
    peer: "production",
  },
  production: {
    id: "c2aa64be-a695-4599-b6f9-bd6a80065a9c",
    web: "https://azara-psi.vercel.app",
    chainId: 4663,
    rpcA: "https://rpc.mainnet.chain.robinhood.com",
    rpcB: "https://robinhood.daybreak-rpc.network",
    explorer: ["https://robinhoodchain.blockscout.com", "https://robinhoodchain.blockscout.com/api/"],
    safe: { SAFE_MODE: "tag" },
    periods: "86400,604800,2592000",
    requestsPerSecond: "5",
    peer: "staging",
  },
};

/** The Hobby plan allows 8 vCPU and 8 GB for one replica. See D-21. */
const SERVICES = {
  api: { cpu: 1, memory: 1, health: "/readyz", migrates: true, isPublic: true },
  indexer: { cpu: 2, memory: 2, health: "/readyz" },
  publisher: { cpu: 2, memory: 4, health: "/readyz" },
  attester: { cpu: 2, memory: 4, health: "/readyz" },
  ops: { cpu: 4, memory: 8 },
};

function fail(message) {
  console.error(message);
  process.exit(2);
}

/** Runs a Railway command with this text as its input. Returns what it printed. */
function railway(args, input = "") {
  const { status, stdout, stderr, error } = spawnSync("railway", args, { encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024, shell: false });
  if (error !== undefined) throw error;
  if (status !== 0) throw new Error(`railway ${args[0]} failed: ${stderr || stdout}`);
  return stdout;
}

function ask(query, variables) {
  const { data, errors } = JSON.parse(railway(["api", query, "--variables", "@-", "--compact"], JSON.stringify(variables)));
  if (errors?.length > 0) throw new Error(errors.map(({ message }) => message).join(". "));
  return data;
}

const secret = () => randomBytes(32).toString("hex");

const [name, ...rest] = process.argv.slice(2);
const environment = ENVIRONMENTS[name] ?? fail("the first argument is rehearsal, staging or production");
const commitAt = rest.indexOf("--commit");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const commit = commitAt >= 0 ? rest[commitAt + 1] : spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim();
if (!/^[0-9a-f]{40}$/.test(commit ?? "")) fail("--commit needs the full hash of a commit");
const addresses = JSON.parse(readFileSync(path.join(root, ".run", `${name}.addresses.json`), "utf8"));

const project = ask("query ($id: String!) { project(id: $id) { services { edges { node { id name } } } } }", { id: PROJECT }).project;
const idOf = Object.fromEntries(project.services.edges.map(({ node }) => [node.name, node.id]));
for (const service of Object.keys(SERVICES)) {
  if (idOf[service] !== undefined) continue;
  // A new service has to begin in the environment that the others were copied from.
  const input = { projectId: PROJECT, environmentId: ENVIRONMENTS.production.id, name: service };
  idOf[service] = ask("mutation ($input: ServiceCreateInput!) { serviceCreate(input: $input) { id } }", { input }).serviceCreate.id;
  console.log(`created the service ${service}`);
}

const configOf = (id) => ask("query ($id: String!) { environment(id: $id) { config } }", { id }).environment.config;
const config = configOf(environment.id);
const variablesOf = (service, of = config) => Object.keys(of.services[idOf[service]]?.variables ?? {});
/** Keeps a secret that exists, and makes one that doesn't. */
const kept = (service, variable, make = secret) => (variablesOf(service).includes(variable) ? {} : { [variable]: make() });

/** Staging and production sign their messages to each other with the same secret. */
function peerSecret() {
  if (environment.peer === undefined) return secret();
  const peer = ENVIRONMENTS[environment.peer];
  if (!variablesOf("api", configOf(peer.id)).includes("INTERNAL_HMAC_SECRET")) return secret();
  const list = railway(["variable", "list", "--service", "api", "--environment", environment.peer, "--json"]);
  return JSON.parse(list).INTERNAL_HMAC_SECRET ?? fail(`the secret of ${environment.peer} could not be read`);
}

const domainOf = (service, of = config) => Object.keys(of.services[idOf[service]]?.networking?.serviceDomains ?? {})[0];
const databaseUrl = (role, password) =>
  `postgres://${role}:\${{ops.${password}}}@\${{Postgres.RAILWAY_PRIVATE_DOMAIN}}:5432/\${{Postgres.PGDATABASE}}`;

const isMainnet = name === "production";
const assets = isMainnet ? "ETH,WETH,USDG" : `ETH${name === "staging" ? ",WETH" : ""},StagingUSD:${addresses.stagingUsd}:6:Staging USD`;
const limits = isMainnet ? "ETH=2,WETH=2,USDG=5000" : "ETH=2,WETH=2,StagingUSD=5000";

const common = {
  APP_ENV: name,
  APP_COMMIT: commit,
  PORT: "8080",
  RAILWAY_DEPLOYMENT_DRAINING_SECONDS: "30",
};
const chain = {
  CHAIN_ID: String(environment.chainId),
  FACTORY_ADDRESS: addresses.factory,
  SUPPORTED_ASSETS: assets,
  MAX_POOL: limits,
  ALLOWED_PERIODS: environment.periods,
  EXPLORER_URL: environment.explorer[0],
  EXPLORER_API_URL: environment.explorer[1],
  RPC_REQUESTS_PER_SECOND: environment.requestsPerSecond,
  ...environment.safe,
};
const app = { ...common, ...chain, DATABASE_URL: databaseUrl("azara_app", "APP_DB_PASSWORD") };
const signer = { MAX_TX_FEE_WEI: "5000000000000000" };

function variablesFor(publicApiUrl, peerApiUrl) {
  const site = { PUBLIC_API_URL: publicApiUrl, WEB_ORIGIN: environment.web };
  return {
    api: {
      ...app, ...site, RPC_URLS_A: environment.rpcA,
      MIGRATOR_DATABASE_URL: databaseUrl("azara_migrator", "MIGRATOR_DB_PASSWORD"),
      ...kept("api", "INTERNAL_HMAC_SECRET", peerSecret),
    },
    indexer: { ...app, RPC_URLS_A: environment.rpcA },
    publisher: { ...app, ...site, ...signer, RPC_URLS_A: environment.rpcA },
    attester: {
      ...common, ...chain, ...signer,
      DATABASE_URL: databaseUrl("azara_attester", "ATTESTER_DB_PASSWORD"),
      RPC_URLS_B: environment.rpcB,
      ATTESTER_RPC_INDEPENDENT: String(name !== "rehearsal"),
    },
    ops: {
      ...app, ...site,
      RPC_URLS_A: environment.rpcA,
      RPC_URLS_B: environment.rpcB,
      DATABASE_ADMIN_URL: "postgres://${{Postgres.PGUSER}}:${{Postgres.PGPASSWORD}}@${{Postgres.RAILWAY_PRIVATE_DOMAIN}}:5432/${{Postgres.PGDATABASE}}",
      ...kept("ops", "APP_DB_PASSWORD"),
      ...kept("ops", "ATTESTER_DB_PASSWORD"),
      ...kept("ops", "MIGRATOR_DB_PASSWORD"),
      ...kept("ops", "SITE_PREVIEW_SECRET"),
      INTERNAL_HMAC_SECRET: "${{api.INTERNAL_HMAC_SECRET}}",
      PUBLISHER_ADDRESS: addresses.publisher,
      ATTESTER_ADDRESS: addresses.attester,
      WEB_URL: environment.web,
      ...(peerApiUrl === undefined ? {} : { PEER_API_URL: peerApiUrl }),
      ...(name === "rehearsal" ? { CHAIN_ADMIN_SECRET: "${{chain.CHAIN_ADMIN_SECRET}}" } : {}),
    },
  };
}

// The address of the API is part of the other variables, so it has to exist first.
const settings = Object.fromEntries(
  Object.entries(SERVICES).map(([service, { cpu, memory, health, migrates }]) => [
    idOf[service],
    {
      deploy: {
        limitOverride: { containers: { cpu, memoryBytes: memory * GB } },
        restartPolicyType: "ON_FAILURE",
        restartPolicyMaxRetries: 10,
        ...(health === undefined ? {} : { healthcheckPath: health, healthcheckTimeout: 300 }),
        ...(migrates ? { preDeployCommand: ["node dist/migrate.js"] } : {}),
      },
    },
  ]),
);
const commitPatch = (services, commitMessage) =>
  ask(
    "mutation ($id: String!, $patch: EnvironmentConfig!, $text: String!) { environmentPatchCommit(environmentId: $id, patch: $patch, commitMessage: $text, skipDeploys: true) }",
    { id: environment.id, patch: { services }, text: commitMessage },
  );
commitPatch(settings, `Settings at ${commit.slice(0, 7)}`);
for (const [service, { isPublic }] of Object.entries(SERVICES)) {
  if (!isPublic || domainOf(service) !== undefined) continue;
  const input = { serviceId: idOf[service], environmentId: environment.id, targetPort: 8080 };
  ask("mutation ($input: ServiceDomainCreateInput!) { serviceDomainCreate(input: $input) { domain } }", { input });
}

const publicApi = domainOf("api", configOf(environment.id)) ?? fail("the API has no public address");
const peerApi = environment.peer === undefined ? undefined : domainOf("api", configOf(ENVIRONMENTS[environment.peer].id));
const wanted = variablesFor(`https://${publicApi}`, peerApi === undefined ? undefined : `https://${peerApi}`);
for (const [service, variables] of Object.entries(wanted)) {
  ask("mutation ($input: VariableCollectionUpsertInput!) { variableCollectionUpsert(input: $input) }", {
    input: {
      projectId: PROJECT, environmentId: environment.id, serviceId: idOf[service], skipDeploys: true,
      variables: { RAILWAY_DOCKERFILE_PATH: `services/${service}/Dockerfile`, ...variables },
    },
  });
  console.log(`${service}: ${Object.keys(variables).length} variables`);
}
if (peerApi === undefined && environment.peer !== undefined) {
  console.log(`${environment.peer} has no API yet. Run this again after that environment is prepared.`);
}
console.log(`the API of ${name} is https://${publicApi}`);
