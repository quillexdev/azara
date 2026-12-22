import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createPager, keyPart, pageQuery } from "./page.ts";

const pager = createPager(z.tuple([keyPart.uint256, keyPart.address, keyPart.int32]));
type Key = [bigint, string, number];
const rows: Key[] = [2n ** 256n - 1n, 5n, 5n, 0n].map((amount, i) => [amount, `0x${String(i).repeat(40)}`, i]);
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

describe("a page", () => {
  it("ends with a cursor that holds the key of its last row", () => {
    const { rows: page, nextCursor } = pager.cut(rows, 3, (row) => row);
    expect(page).toEqual(rows.slice(0, 3));
    expect(nextCursor).toMatch(/^[\w-]+$/);
    expect(pager.after(nextCursor ?? "")).toEqual(rows[2]);
  });

  it("is the last one when no more rows were found", () => {
    expect(pager.cut(rows, 4, (row) => row).nextCursor).toBeNull();
    expect(pager.cut([], 25, (row: Key) => row)).toEqual({ rows: [], nextCursor: null });
  });

  it("starts at the top without a cursor", () => {
    expect(pager.after(undefined)).toBeNull();
  });

  it("refuses a cursor that it did not write", () => {
    const address = `0x${"1".repeat(40)}`;
    const bad = [
      "", "%", "abc", encode(null), encode({}), encode([]), encode(["1", address]), encode(["1", address, 1, 1]), encode([1, address, 1]),
      encode(["-1", address, 1]), encode(["1'", address, 1]), encode(["1".repeat(79), address, 1]), encode(["1", "0x1", 1]), encode(["1", address, 1.5]),
      encode(["1", address, 2 ** 31]),
    ];
    for (const cursor of bad) expect(() => pager.after(cursor), cursor).toThrow("cursor: use the nextCursor of the page before");
  });

  it("holds 1 to 100 items, or else 25", () => {
    const limit = (value?: string) => z.object(pageQuery).safeParse({ limit: value }).data?.limit;
    expect([limit(), limit("1"), limit("100")]).toEqual([25, 1, 100]);
    for (const value of ["0", "101", "-1", "1.5", "all", ""]) expect(limit(value), value).toBeUndefined();
  });
});
