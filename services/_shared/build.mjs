// Bundles a service into dist/main.js, so that its image needs no workspace
// links. Run it from the folder of the service.
import { build } from "esbuild";

await build({
  banner: {
    // Some dependencies are CommonJS and call require() for Node's own modules.
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
  },
  bundle: true,
  entryPoints: ["src/main.ts"],
  external: ["pg-native"],
  format: "esm",
  logLevel: "info",
  outfile: "dist/main.js",
  platform: "node",
  sourcemap: true,
  target: "node24",
});
