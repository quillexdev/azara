// The kinds of values that every answer of the API is made of. There is only one of each, because
// the OpenAPI document recognizes the same object wherever it is used, and gives it a name.
import { z } from "zod";
import { addressSchema, decimalSchema, hexSchema } from "./policy.ts";

export const address = addressSchema;
export const hash = hexSchema(32, "must be a 32-byte hash");
export const amount = decimalSchema;
export const seconds = z.number().int().nonnegative();
export const count = z.number().int().nonnegative();
