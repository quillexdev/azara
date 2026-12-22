import "@/test/settings.ts";
import type { Address, Hex } from "@azara/protocol";
import { factoryAbi, splitterAbi } from "@azara/protocol/abi";
import {
  createPublicClient, custom, decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionData, encodeFunctionResult,
} from "viem";
import { describe, expect, test } from "vitest";
import { chain } from "@/lib/chain.ts";
import type { ChainClient } from "@/lib/chain.ts";
import type { Creation } from "./create.ts";
import { createCall, createdIn, isCreated, isSingleKey, isSplitterOf, predictDistributor } from "./creation.ts";

const FACTORY = "0xfac70000000000000000000000000000000000a1";
const STRANGER = "0xbad0000000000000000000000000000000000000";
const [OWNER, BENEFICIARY] = ["0x1111111111111111111111111111111111111111", "0x2222222222222222222222222222222222222222"] as const;
const [DISTRIBUTOR, SPLITTER] = ["0x0a11ce0000000000000000000000000000000001", "0x5b117e0000000000000000000000000000000001"] as const;
const ETH = "0x0000000000000000000000000000000000000000";
const [HASH, SALT] = [`0x${"ab".repeat(32)}`, `0x${"01".repeat(32)}`] as const;

const plain: Creation = {
  owner: OWNER, asset: ETH, startAt: 1_800_000_000, reviewPeriod: 86_400, claimWindow: 7_776_000, splitter: null,
  policy: {
    version: "azara-policy-1", mode: "fixed-split", chainId: "46630", asset: ETH, periodSeconds: "604800", minPool: "0", minAmount: "0",
    shares: [{ account: OWNER, share: "1" }],
  },
};
const split: Creation = { ...plain, splitter: { beneficiary: BENEFICIARY, shareBps: 1_250 } };

type Answers = { call?: (request: { from?: Address; to: Address; data: Hex }) => Hex; code?: Hex };

function network({ call, code = "0x" }: Answers): ChainClient {
  return createPublicClient({
    chain,
    transport: custom({
      request: ({ method, params }: { method: string; params: readonly never[] }) => Promise.resolve().then(() => {
        if (method === "eth_getCode") return code;
        if (method === "eth_call" && call !== undefined) return call(params[0] as never);
        throw new Error(`unexpected ${method}`);
      }),
    }, { retryCount: 0 }),
  });
}

describe("the transaction", () => {
  test("carries the hash of the rules and every setting, and never the rules themselves", () => {
    const call = createCall(FACTORY, plain, HASH, SALT);
    expect(call.to).toBe(FACTORY);
    expect(decodeFunctionData({ abi: factoryAbi, data: encodeFunctionData(call) })).toEqual({
      functionName: "createDistributor",
      args: [{ owner: OWNER, asset: ETH, reviewPeriod: 86_400n, claimWindow: 7_776_000n, startAt: 1_800_000_000n, policyHash: HASH, salt: SALT }],
    });
  });

  test("makes the splitter at the same time when there is one", () => {
    const { functionName, args } = decodeFunctionData({ abi: factoryAbi, data: encodeFunctionData(createCall(FACTORY, split, HASH, SALT)) });
    expect(functionName).toBe("createDistributorWithSplitter");
    expect(args?.slice(1)).toEqual([BENEFICIARY, 1_250]);
  });
});

describe("the address", () => {
  test.each([["without", plain, [DISTRIBUTOR]], ["with", split, [DISTRIBUTOR, SPLITTER]]] as const)("%s a splitter is known before anything is sent", async (_name, creation, made) => {
    const client = network({
      call: ({ from, to }) => {
        expect([from, to]).toEqual([OWNER, FACTORY]); // it depends on the sender
        return encodeAbiParameters(made.map(() => ({ type: "address" })), [...made]);
      },
    });
    expect(await predictDistributor(client, OWNER, createCall(FACTORY, creation, HASH, SALT))).toBe(DISTRIBUTOR);
  });

  test("is unknown when the call would fail, or nobody answers", async () => {
    const client = network({ call: () => { throw Object.assign(new Error("execution reverted"), { code: 3 }); } });
    expect(await predictDistributor(client, OWNER, createCall(FACTORY, plain, HASH, SALT))).toBeNull();
    expect(await predictDistributor(network({ call: () => "0x" }), OWNER, createCall(FACTORY, plain, HASH, SALT))).toBeNull();
  });

  test("counts as created once the factory knows it", async () => {
    const answer = (result: boolean) => network({ call: () => encodeFunctionResult({ abi: factoryAbi, functionName: "isDistributor", result }) });
    expect(await isCreated(answer(true), FACTORY, DISTRIBUTOR)).toBe(true);
    expect(await isCreated(answer(false), FACTORY, DISTRIBUTOR)).toBe(false);
    await expect(isCreated(network({}), FACTORY, DISTRIBUTOR)).rejects.toThrow();
  });
});

describe("a receipt", () => {
  const log = (address: Address, topics: Hex[], data: Hex) => ({ address, topics, data }) as never;
  const created = (address: Address) => log(
    address,
    encodeEventTopics({ abi: factoryAbi, eventName: "DistributorCreated", args: { distributor: DISTRIBUTOR, owner: OWNER, asset: ETH } }) as Hex[],
    encodeAbiParameters(
      [{ type: "address" }, { type: "bytes32" }, { type: "uint64" }, { type: "uint64" }, { type: "uint64" }], [OWNER, HASH, 1n, 2n, 3n],
    ),
  );
  const splitter = log(
    FACTORY,
    encodeEventTopics({ abi: factoryAbi, eventName: "SplitterCreated", args: { splitter: SPLITTER, distributor: DISTRIBUTOR, beneficiary: BENEFICIARY } }) as Hex[],
    encodeAbiParameters([{ type: "uint16" }], [1_250]),
  );

  test("names what the factory made", () => {
    expect(createdIn({ logs: [created(FACTORY)] }, FACTORY)).toEqual({ distributor: DISTRIBUTOR, splitter: null });
    expect(createdIn({ logs: [created(FACTORY), splitter] }, FACTORY)).toEqual({ distributor: DISTRIBUTOR, splitter: SPLITTER });
  });

  test("with the same event from another contract names nothing", () => {
    expect(createdIn({ logs: [created(STRANGER)] }, FACTORY)).toBeNull();
    expect(createdIn({ logs: [] }, FACTORY)).toBeNull();
  });
});

describe("a splitter that the API names", () => {
  const right = { isSplitter: true, distributor: DISTRIBUTOR as Address, beneficiary: BENEFICIARY as Address, shareBps: 1_250 };
  const check = (settings: typeof right) => isSplitterOf(network({
    call: ({ data }) => {
      const { functionName } = decodeFunctionData({ abi: [...factoryAbi, ...splitterAbi], data });
      switch (functionName) {
        case "isSplitter": return encodeFunctionResult({ abi: factoryAbi, functionName, result: settings.isSplitter });
        case "distributor":
        case "beneficiary": return encodeFunctionResult({ abi: splitterAbi, functionName, result: settings[functionName] });
        case "shareBps": return encodeFunctionResult({ abi: splitterAbi, functionName, result: settings.shareBps });
        default: throw new Error(`unexpected ${functionName}`);
      }
    },
  }), FACTORY, SPLITTER, { distributor: DISTRIBUTOR, beneficiary: BENEFICIARY, shareBps: 1_250 });

  test("counts with exactly the settings that were asked for", async () => {
    expect(await check(right)).toBe(true);
  });

  test("doesn't count when a stranger made it for the same distributor", async () => {
    expect(await check({ ...right, beneficiary: STRANGER })).toBe(false);
    expect(await check({ ...right, shareBps: 1 })).toBe(false);
    expect(await check({ ...right, distributor: STRANGER })).toBe(false);
    expect(await check({ ...right, isSplitter: false })).toBe(false);
  });
});

test.each([["0x", true], [`0xef0100${"11".repeat(20)}`, true], ["0x6080", false]] as const)("an owner with the code %s", async (code, expected) => {
  expect(await isSingleKey(network({ code }), OWNER)).toBe(expected);
});
