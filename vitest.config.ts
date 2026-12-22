import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const LIVE = "**/*.live.test.ts";

export default defineConfig({
  // The web app writes `@/` for its own folder. `@azara/…` stays a package.
  resolve: { alias: { "@": fileURLToPath(new URL("./apps/web", import.meta.url)) } },
  test: {
    environment: "node",
    maxWorkers: 4,
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["packages/*/src/**/*.test.ts", "services/*/src/**/*.test.ts", "services/_shared/**/*.test.ts", "apps/web/**/*.test.ts"],
          exclude: ["**/node_modules/**", "**/dist/**", "**/.next/**", LIVE],
        },
      },
      {
        // Against a real Postgres and a private chain. Needs Postgres and Foundry.
        extends: true,
        test: {
          name: "live",
          include: [`packages/*/src/${LIVE}`, `services/*/src/${LIVE}`, `services/_shared/${LIVE}`],
          globalSetup: "./packages/db/src/testing/global-setup.ts",
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
