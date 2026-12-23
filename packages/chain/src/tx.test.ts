import { distributorAbi } from "@azara/protocol/abi";
import { CallExecutionError, encodeErrorResult, RpcRequestError } from "viem";
import { describe, expect, it } from "vitest";
import { revertName } from "./tx.ts";

/** A failed call, in the way viem reports it. */
function failed(error: { code: number; message: string; data?: unknown }) {
  return new CallExecutionError(new RpcRequestError({ body: {}, error, url: "http://127.0.0.1" }), {});
}

describe("revertName", () => {
  it("names the error of the contract", () => {
    const data = encodeErrorResult({ abi: distributorAbi, errorName: "InvalidProof" });
    expect(revertName(failed({ code: 3, message: "execution reverted", data }))).toBe("InvalidProof");
    expect(revertName(failed({ code: 3, message: "execution reverted", data: "0x12345678" }))).toBe("unknown error 0x12345678");
    expect(revertName(failed({ code: 3, message: "execution reverted" }))).toBe("reverted without a reason");
  });

  it("knows a revert also when the server sends null in the place of its data", () => {
    expect(revertName(failed({ code: 3, message: "execution reverted", data: null }))).toBe("reverted without a reason");
  });

  it("doesn't take the trouble of a server for a revert", () => {
    expect(revertName(failed({ code: -32_603, message: "internal error", data: "all upstreams are busy, try again" }))).toBeNull();
    expect(revertName(new Error("no answer"))).toBeNull();
  });
});
