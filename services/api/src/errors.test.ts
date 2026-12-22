import { AzaraError } from "@azara/protocol";
import { API_CODES } from "@azara/protocol/errors";
import { DrizzleQueryError } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { describe, expect, it } from "vitest";
import { ERRORS, explain, TokenNotEligible } from "./errors.ts";

const inDatabase = (cause: object) => explain(new DrizzleQueryError("select 1", [], Object.assign(new Error("secret"), cause)));

describe("the answer to an error", () => {
  it("has the code, its status and a sentence", () => {
    for (const code of API_CODES) expect(explain(new AzaraError(code))).toEqual({ code, ...ERRORS[code] });
    expect(explain(new AzaraError("BAD_REQUEST", "limit: too large"))).toMatchObject({ status: 400, message: "limit: too large" });
  });

  it("says which rule a token breaks", () => {
    expect(explain(new TokenNotEligible("NOT_ERC20"))).toEqual({
      status: 422, code: "TOKEN_NOT_ELIGIBLE", reason: "NOT_ERC20", message: "This address isn't an ERC-20 token.",
    });
  });

  it("explains what Hono refuses", () => {
    expect(explain(new HTTPException(413))).toEqual({ status: 413, code: "BAD_REQUEST", message: "The body is larger than 64 KB." });
    expect(explain(new HTTPException(400, { message: "Malformed JSON in request body" })).message).toBe("The body isn't valid JSON.");
  });

  it("tells a database that is away from a query that is wrong", () => {
    expect(inDatabase({ code: "ECONNREFUSED" })).toMatchObject({ status: 503, code: "UPSTREAM_UNAVAILABLE" });
    expect(inDatabase({ severity: "FATAL", code: "57P01" })).toMatchObject({ code: "UPSTREAM_UNAVAILABLE" });
    expect(inDatabase({ severity: "ERROR", code: "42703" })).toMatchObject({ status: 500, code: "INTERNAL" });
  });

  it("never repeats what an unexpected error says", () => {
    for (const error of [new Error("secret"), new AzaraError("OVERFLOW", "secret"), "secret", null]) {
      expect(explain(error)).toEqual({ code: "INTERNAL", ...ERRORS.INTERNAL });
    }
  });
});
