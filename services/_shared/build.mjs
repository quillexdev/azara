// Bundles a service into dist/, so that its image needs no workspace links. Run it from the
// folder of the service. Arguments name the files to start from, src/main.ts is the default.
import { build } from "esbuild";

const entryPoints = process.argv.slice(2);

await build({
  banner: {
    // Some dependencies are CommonJS and call require() for Node's own modules.
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
  },
  bundle: true,
  entryPoints: entryPoints.length === 0 ? ["src/main.ts"] : entryPoints,
  external: ["pg-native"],
  format: "esm",
  logLevel: "info",
  outbase: "src",
  outdir: "dist",
  platform: "node",
  sourcemap: true,
  target: "node24",
});
