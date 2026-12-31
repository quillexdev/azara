import js from "@eslint/js";
import nextPlugin from "@next/eslint-plugin-next";
import { defineConfig, globalIgnores } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default defineConfig(
  globalIgnores([
    "**/node_modules/",
    "**/dist/",
    "**/.next/",
    "**/coverage/",
    "**/next-env.d.ts",
    "contracts/",
    "engine/",
    ".run/",
  ]),
  js.configs.recommended,
  {
    files: ["**/*.ts", "**/*.tsx"],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/ban-ts-comment": [
        "error",
        { "ts-expect-error": true, "ts-ignore": true, "ts-nocheck": true },
      ],
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", ignoreRestSiblings: true }],
      "@typescript-eslint/restrict-template-expressions": [
        "error",
        { allowBoolean: true, allowNumber: true },
      ],
      "@typescript-eslint/switch-exhaustiveness-check": [
        "error",
        { considerDefaultExhaustiveForUnions: true },
      ],
      eqeqeq: "error",
    },
  },
  {
    // The protocol gives the same answer in every browser and on every server, so
    // it may not read a clock, a random number or anything else from outside.
    files: ["packages/protocol/src/*.ts"],
    ignores: ["**/*.test.ts"],
    rules: {
      "no-restricted-globals": ["error", "Buffer", "Date", "crypto", "fetch", "performance", "process", "setTimeout"],
      "no-restricted-imports": ["error", { patterns: ["node:*"] }],
      "no-restricted-properties": [
        "error",
        { object: "Math", property: "random" },
        { property: "localeCompare", message: "Its order depends on the locale. Compare with < instead." },
      ],
    },
  },
  {
    files: ["apps/web/**/*.ts", "apps/web/**/*.tsx"],
    extends: [nextPlugin.configs["core-web-vitals"], reactHooks.configs.flat["recommended-latest"]],
    settings: { next: { rootDir: "apps/web/" } },
    rules: {
      // The site has no photos, only its own SVG files and the icons that wallets hand over.
      "@next/next/no-img-element": "off",
      "react-hooks/exhaustive-deps": "error",
      "no-restricted-imports": [
        "error",
        { name: "next/link", message: "Use the Link of components/ui/link.tsx. It shows that the next page is on its way." },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "JSXAttribute[name.name='style']",
          message: "The Content-Security-Policy blocks style attributes in the HTML of the server. Use classes, or the attributes of SVG.",
        },
        {
          selector: "Program:not(:has(ExpressionStatement[directive='use client'])) JSXOpeningElement[name.name='svg']",
          message: "Draw every SVG in a client component, for the reason given in apps/web/components/ui/icons.tsx.",
        },
      ],
    },
  },
  {
    // The Link of this site, and the one that shows the same with a sign of its own.
    files: ["apps/web/components/ui/link.tsx", "apps/web/components/ui/pager.tsx"],
    rules: { "no-restricted-imports": "off" },
  },
  {
    // Drawn into a picture on the server, where no CSP applies and no style sheet exists.
    files: ["apps/web/**/opengraph-image.tsx", "apps/web/lib/og.tsx"],
    rules: { "no-restricted-syntax": "off" },
  },
  {
    files: ["**/*.js", "**/*.mjs"],
    languageOptions: {
      globals: {
        AbortSignal: "readonly",
        Buffer: "readonly",
        clearTimeout: "readonly",
        console: "readonly",
        fetch: "readonly",
        process: "readonly",
        setTimeout: "readonly",
        structuredClone: "readonly",
        URL: "readonly",
      },
    },
  },
  {
    // These hand functions to a browser and run them there.
    files: ["services/ops/scripts/shots.mjs", "apps/web/test/fixture-wallet.js", "apps/web/test/gallery/check.mjs", "apps/web/test/flows/*.mjs"],
    languageOptions: {
      globals: {
        CustomEvent: "readonly",
        document: "readonly",
        getComputedStyle: "readonly",
        localStorage: "readonly",
        performance: "readonly",
        PerformanceObserver: "readonly",
        sessionStorage: "readonly",
        window: "readonly",
      },
    },
  },
);
