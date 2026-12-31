// Tailwind silently ignores a class that it doesn't know. Its own sizes and colours are switched off
// in app/globals.css, so `text-sm`, `max-w-md` or `bg-gray-100` would do nothing. This names them, and
// distances that the design doesn't have.
import { globSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { __unstable__loadDesignSystem as loadDesignSystem } from "tailwindcss";
import { expect, test } from "vitest";

const WEB = resolve(import.meta.dirname, "..");
const { resolve: find } = createRequire(import.meta.url);

function loadStylesheet(id: string, base: string) {
  const path = id === "tailwindcss" ? find("tailwindcss/index.css") : resolve(base, id);
  return Promise.resolve({ path, base: dirname(path), content: readFileSync(path, "utf8") });
}

const FILES = globSync("{app,components,test/gallery}/**/*.{ts,tsx}", { cwd: WEB }).filter((file) => !file.endsWith(".test.ts"));
const read = (file: string) => readFileSync(join(WEB, file), "utf8");

/** docs/09 section 4: 4, 8, 12, 16, 24, 32, 48, 72 and 112 px. One step is 4 px. */
const STEPS = ["0", "px", "auto", "1", "2", "3", "4", "6", "8", "12", "18", "28"];
/** 2, 3, 6 and 10 px put a sign or a button on the line of its text. 28, 40 and 64 px keep room for a sign or a unit. */
const EXCEPTIONS = ["0.5", "[3px]", "1.5", "2.5", "7", "10", "16"];

/** Everything in quotation marks that could be a list of classes. */
function literalsOf(source: string): { text: string; isAttribute: boolean }[] {
  return [...source.matchAll(/(className=)?(?:"([^"\n]*)"|`([^`]*)`)/g)].map(([, attribute, plain, template]) => ({
    text: plain ?? (template ?? "").replace(/\$\{[^}]*\}/g, " "),
    isAttribute: attribute !== undefined,
  }));
}

test("every class exists", async () => {
  const system = await loadDesignSystem(readFileSync(join(WEB, "app/globals.css"), "utf8"), { base: join(WEB, "app"), loadStylesheet });
  // `group` and `peer` only mark an element for the classes of others.
  const isClass = (name: string) => /^(group|peer)(\/\w+)?$/.test(name) || system.candidatesToCss([name])[0] !== null;

  const unknown = FILES.flatMap((file) =>
    literalsOf(read(file)).flatMap(({ text, isAttribute }) => {
      const names = text.split(/\s+/).filter((name) => name !== "");
      const known = names.filter(isClass);
      // Outside of an attribute, a text counts as classes when most of its words are some.
      const isList = isAttribute || (known.length > 1 && 2 * known.length > names.length);
      return isList ? names.filter((name) => !isClass(name)).map((name) => `${file}: ${name}`) : [];
    }),
  );
  expect(FILES.length).toBeGreaterThan(40);
  expect(unknown).toEqual([]);
}, 60_000); // on a busy machine, loading Tailwind takes longer than one test usually may

test("every distance is one of those in the design", () => {
  const distances = FILES.flatMap((file) =>
    [...read(file).matchAll(/(?<=[\s"'`:])-?(?:[pm][trblxy]?|(?:gap|space)(?:-[xy])?)-([\d.]+|px|auto|\[[^\]\s]+\])(?=[\s"'`])/g)]
      .map(([name, step = ""]) => ({ step, place: `${file}: ${name}` })),
  );
  expect(distances.length).toBeGreaterThan(400);
  expect(distances.filter(({ step }) => ![...STEPS, ...EXCEPTIONS].includes(step)).map(({ place }) => place)).toEqual([]);
});
