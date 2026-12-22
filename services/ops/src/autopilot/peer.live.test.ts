// How staging and production ask each other, with a server that checks requests as the API does.
import { createReader } from "@azara/chain/clients";
import { readSetting } from "@azara/db";
import { settings } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import type { AppEnv } from "@azara/chain/config";
import { isSignedRequest, SIGNATURE_HEADER } from "@azara/shared";
import { afterAll, beforeAll, beforeEach, expect, inject, it } from "vitest";
import { buildContracts } from "../contracts/build.ts";
import type { ContractBuilds } from "../contracts/build.ts";
import { openTestOps, SECRET } from "../testing/environment.ts";
import { startServer } from "../testing/server.ts";
import type { Answer, TestServer } from "../testing/server.ts";
import { COMMIT } from "../testing/setup.ts";
import { askPeer } from "./peer.ts";

const { signal } = new AbortController();
const staging = {
  env: "staging", commit: COMMIT, gate: { passed: false, checkedAt: null, items: [] }, funding: null, siteOpen: false, steps: [],
};

let database: TestDatabase;
let builds: ContractBuilds;
let peer: TestServer;
let secret: string;
let answer: Answer;
let questions: number;

beforeAll(async () => {
  builds = buildContracts();
  database = await createTestDatabase(inject("postgresPort"));
  peer = await startServer(({ method = "", url = "", headers }) => {
    questions++;
    const signature = headers[SIGNATURE_HEADER];
    const isPeer = url === "/v1/internal/launch" && isSignedRequest(secret, { method, path: url }, typeof signature === "string" ? signature : undefined);
    return isPeer ? answer : { status: 404, body: { error: { code: "NOT_FOUND" } } };
  });
});
afterAll(async () => {
  peer.stop();
  await database.drop();
});
beforeEach(async () => {
  secret = SECRET;
  answer = { body: staging };
  questions = 0;
  await database.app.db.delete(settings);
});

const ask = (appEnv: AppEnv = "production", url = peer.url) => {
  const client = createReader({ chainId: appEnv === "production" ? 4_663 : 46_630, urls: ["http://127.0.0.1:9"] });
  return askPeer(openTestOps({ appEnv, client, database: database.app, builds, doors: { peer: url } }), signal);
};
const known = () => readSetting(database.app.db, "peer");

it("stores what the other environment says, and when", async () => {
  await ask();
  const { receivedAt, ...stored } = (await known()) ?? { receivedAt: 0 };
  expect(stored).toEqual(staging);
  expect(Math.abs(Date.now() / 1_000 - receivedAt)).toBeLessThan(5);
  answer = { body: { ...staging, env: "production", siteOpen: true } };
  await ask("staging", `${peer.url}/`);
  expect(await known()).toMatchObject({ env: "production", siteOpen: true });
});

it("learns nothing when the secrets differ, and keeps what it knew", async () => {
  await ask();
  const before = await known();
  secret = "another secret than ours, just as long";
  await expect(ask()).rejects.toThrow("the other environment does not accept our signature");
  expect(await known()).toEqual(before);
});

it.each([
  ["itself", { body: { ...staging, env: "production" } }, "PEER_API_URL leads to production, not to staging"],
  ["the rehearsal", { body: { ...staging, env: "rehearsal" } }, "PEER_API_URL leads to rehearsal, not to staging"],
  ["something that breaks", { status: 500, body: {} }, "the other environment answered with 500"],
  ["something that talks about something else", { body: { status: "ok" } }, "env"],
  ["a web page", { body: "<!DOCTYPE html>" }, "JSON"],
  ["a gate that says neither yes nor no", { body: { ...staging, gate: { passed: "maybe", checkedAt: null, items: [] } } }, "passed"],
])("stores nothing when it reaches %s", async (_, wrong, message) => {
  answer = wrong;
  await expect(ask()).rejects.toThrow(message);
  expect(await known()).toBeNull();
});

it("asks nobody in the rehearsal, or while no address is set", async () => {
  await ask("rehearsal");
  await ask("staging", "");
  expect(questions).toBe(0);
  expect(await known()).toBeNull();
});
