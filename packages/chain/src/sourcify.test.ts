import type { Address } from "@azara/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sourcify } from "./sourcify.ts";

const address: Address = `0x${"ab".repeat(20)}`;
const source = {
  address, compilerVersion: "v0.8.30+commit.73712a01", contractName: "src/AzaraFactory.sol:AzaraFactory", standardJson: '{"language":"Solidity"}',
};

type Answer = [status: number, body: unknown];

/** Answers one request after the other, and returns what was asked. */
function serve(...answers: Answer[]) {
  const requests: { url: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", (url: string, { body }: { body?: string }) => {
    requests.push({ url, body: body === undefined ? undefined : JSON.parse(body) });
    const [status, answer] = answers.shift() ?? [500, null];
    return Promise.resolve(new Response(JSON.stringify(answer), { status }));
  });
  return requests;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const accepted: Answer = [202, { verificationId: "4b6f" }];

describe("Sourcify", () => {
  it("knows which contracts have a public source", async () => {
    const requests = serve([200, { match: "exact_match" }], [200, { match: null }], [404, { customCode: "not_found", message: "none" }]);
    const sourcify = new Sourcify(4663, "https://sourcify.example");
    expect([await sourcify.isVerified(address), await sourcify.isVerified(address), await sourcify.isVerified(address)]).toEqual([true, false, false]);
    expect(requests[0]?.url).toBe(`https://sourcify.example/v2/contract/4663/${address}`);
  });

  it("doesn't take a failure for an answer", async () => {
    serve([503, null]);
    await expect(new Sourcify(4663).isVerified(address)).rejects.toThrow("Sourcify answered with status 503");
  });

  it("hands in the source and waits for the result", async () => {
    const requests = serve(accepted, [200, { isJobCompleted: false }], [200, { isJobCompleted: true, contract: { match: "match" } }]);
    await new Sourcify(46630, "https://sourcify.example").verify(source);
    expect(requests.map(({ url }) => url)).toEqual([
      `https://sourcify.example/v2/verify/46630/${address}`, "https://sourcify.example/v2/verify/4b6f", "https://sourcify.example/v2/verify/4b6f",
    ]);
    expect(requests[0]?.body).toEqual({
      stdJsonInput: { language: "Solidity" }, compilerVersion: "0.8.30+commit.73712a01", contractIdentifier: "src/AzaraFactory.sol:AzaraFactory",
    });
  }, 10_000);

  it("is content when somebody else was faster", async () => {
    serve([409, { customCode: "already_verified", message: "it is" }]);
    await expect(new Sourcify(4663).verify(source)).resolves.toBeUndefined();
  });

  it.each<[string, Answer[], string]>([
    ["refuses the request", [[400, { customCode: "invalid_json", message: "that is no source" }]], "Sourcify refused the source: that is no source"],
    ["gives no reason", [[502, null]], "Sourcify refused the source: status 502"],
    [
      "finds other code on chain",
      [accepted, [200, { isJobCompleted: true, contract: { match: null }, error: { customCode: "no_match", message: "the code differs" } }]],
      "Sourcify could not verify the source: the code differs",
    ],
  ])("fails when Sourcify %s", async (_, answers, message) => {
    serve(...answers);
    await expect(new Sourcify(4663).verify(source)).rejects.toThrow(message);
  });
});
