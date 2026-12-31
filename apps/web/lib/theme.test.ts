import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { barColours, parseTheme } from "./theme.ts";

test("gives the bar of the browser the colour of the page", () => {
  const css = readFileSync(join(import.meta.dirname, "../app/globals.css"), "utf8");
  const [, light, dark] = /--color-bg: light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\);/.exec(css) ?? [];
  const colours = (theme: Parameters<typeof barColours>[0]) => Object.fromEntries(barColours(theme).map(({ media, color }) => [media, color]));
  expect(colours(null)).toEqual({ "(prefers-color-scheme: light)": light, "(prefers-color-scheme: dark)": dark });
  expect(colours("light")).toEqual({ "(prefers-color-scheme: light)": light, "(prefers-color-scheme: dark)": light });
  expect(colours("dark")).toEqual({ "(prefers-color-scheme: light)": dark, "(prefers-color-scheme: dark)": dark });
});

test("lets the system decide when the cookie names no theme", () => {
  expect(parseTheme("light")).toBe("light");
  expect(parseTheme("dark")).toBe("dark");
  for (const value of [undefined, "", "blue"]) expect(parseTheme(value)).toBeNull();
});
