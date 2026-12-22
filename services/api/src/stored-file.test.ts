import { expect, it } from "vitest";
import { acceptsGzip } from "./stored-file.ts";

it("packs a file only for a client that can unpack it", () => {
  for (const header of ["gzip", "gzip, deflate, br, zstd", "br;q=1.0, GZIP;q=0.5", "*", "deflate, *;q=0.1", "gzip, *;q=0"]) {
    expect(acceptsGzip(header), header).toBe(true);
  }
  for (const header of [undefined, "", "identity", "br", "gzip;q=0", "gzip; q=0.000, *", "*;q=0"]) {
    expect(acceptsGzip(header), header).toBe(false);
  }
});
