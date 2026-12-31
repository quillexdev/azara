// The library that draws a picture takes another typeface without a word when it doesn't have the one it
// was asked for. So this reads what the library gets.
import { join } from "node:path";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

type Font = { name: string; data: Buffer; weight: number };
const asked = vi.hoisted(() => ({ element: null as ReactNode, fonts: [] as Font[] }));
vi.mock("server-only", () => ({}));
vi.mock("next/og", () => ({
  ImageResponse: class {
    constructor(element: ReactNode, { fonts }: { fonts: Font[] }) {
      Object.assign(asked, { element, fonts });
    }
  },
}));

vi.spyOn(process, "cwd").mockReturnValue(join(import.meta.dirname, "..")); // the server runs in this folder
const { drawOgImage } = await import("./og.tsx");

const MONO = "Spline Sans Mono";
const ADDRESS = "0x52Fa\u202691C4";

/** The texts of a picture in the typeface for addresses. */
function monoIn(props: Parameters<typeof drawOgImage>[0]): (string | undefined)[] {
  drawOgImage(props);
  return [...renderToStaticMarkup(asked.element).matchAll(/<div style="([^"]*)">([^<]+)</g)]
    .filter(([, style]) => style?.includes(`font-family:${MONO}`)).map(([, , text]) => text);
}

test("sets addresses in their own typeface", () => {
  expect(monoIn({ title: "Rose Garden", note: ADDRESS, facts: [{ label: "Pool", value: "16.8 ETH" }] })).toEqual([ADDRESS]);
  expect(monoIn({ title: `Epoch 7 of ${ADDRESS}` })).toEqual([ADDRESS]);
  expect(monoIn({ title: "Epoch 7 of Rose Garden" })).toEqual([]);
});

test("brings the files of every typeface along, in a format that the library reads", () => {
  drawOgImage({ title: `Epoch 7 of ${ADDRESS}` });
  expect(asked.fonts.map(({ name, weight }) => `${name} ${weight}`)).toEqual([
    "Schibsted Grotesk 400", "Schibsted Grotesk 700", `${MONO} 400`, `${MONO} 500`,
  ]);
  for (const { name, data } of asked.fonts) {
    expect(data.readUInt32BE(0)).toBe(0x00_01_00_00); // TrueType
    expect(data.includes(Buffer.from(name, "utf16le").swap16())).toBe(true);
  }
});
