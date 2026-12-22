import { gzipSync } from "node:zlib";
import { afterEach, expect, it } from "vitest";
import { startServer } from "../../testing/server.ts";
import type { TestServer } from "../../testing/server.ts";
import { weighScripts } from "./lighthouse.ts";

let site: TestServer | undefined;
afterEach(() => site?.stop());

const { signal } = new AbortController();
const CODE = "console.log('fig');".repeat(50);

async function serve(html: string, scripts: Record<string, string>) {
  site = await startServer(({ url = "" }) => {
    const body = url === "/" ? html : scripts[url];
    return body === undefined ? { status: 404, body: "gone" } : { body };
  });
  return `${site.url}/`;
}

it("counts every script that a modern browser loads, once and packed", async () => {
  const address = await serve(
    `<script src="/a.js?v=1&amp;b=2" async></script><script src="/b.js"></script><script src="/b.js" defer></script>
     <script noModule src="/old.js"></script><script>inline()</script>`,
    { "/a.js?v=1&b=2": CODE, "/b.js": "1", "/old.js": CODE },
  );
  expect(await weighScripts(address, signal)).toBe(gzipSync(CODE).length + gzipSync("1").length);
});

it("doesn't take a page without scripts, or one with a missing script, for a small one", async () => {
  await expect(weighScripts(await serve("<h1>Azara</h1>", {}), signal)).rejects.toThrow("names no script");
  site?.stop();
  await expect(weighScripts(await serve(`<script src="/gone.js"></script>`, {}), signal)).rejects.toThrow("/gone.js answered with 404");
});
