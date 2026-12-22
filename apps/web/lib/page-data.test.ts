import { afterEach, expect, test, vi } from "vitest";
import { ApiError, CANNOT_LOAD } from "./errors.ts";
import { firstOf, loadFrom, loadPart } from "./page-data.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

test("the first of several values counts", () => {
  expect(firstOf(undefined)).toBeUndefined();
  expect(firstOf("a")).toBe("a");
  expect(firstOf(["a", "b"])).toBe("a");
  expect(firstOf([])).toBeUndefined();
});

test("a cursor that the API doesn't know leads back to the first page", async () => {
  const load = vi.fn((cursor?: string) =>
    cursor === "old" ? Promise.reject(new ApiError("BAD_REQUEST", "wrong cursor")) : Promise.resolve(cursor ?? "first"),
  );
  expect(await loadFrom("old", load)).toBe("first");
  expect(await loadFrom("next", load)).toBe("next");
  expect(await loadFrom(undefined, load)).toBe("first");
});

test("any other failure of a list is a failure", async () => {
  const silent = new ApiError("UNREACHABLE", "no answer");
  await expect(loadFrom("next", () => Promise.reject(silent))).rejects.toBe(silent);
  const refused = new ApiError("BAD_REQUEST", "no cursor to blame");
  await expect(loadFrom(undefined, () => Promise.reject(refused))).rejects.toBe(refused);
});

test("a part that can't be loaded says why, and a mistake of our own isn't hidden", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  expect(await loadPart("the list", () => Promise.resolve(1))).toEqual({ data: 1, explanation: null });
  expect(await loadPart("the list", () => Promise.reject(new ApiError("UNREACHABLE", "no answer")))).toEqual({
    data: null, explanation: { text: CANNOT_LOAD, action: "retry" },
  });
  await expect(loadPart("the list", () => Promise.reject(new TypeError("a mistake")))).rejects.toThrow("a mistake");
  expect(log).toHaveBeenCalledOnce();
  expect((await loadPart("the list", () => Promise.reject(new ApiError("EPOCH_NOT_FOUND", "none")))).data).toBeNull();
  expect(log).toHaveBeenCalledOnce();
});
