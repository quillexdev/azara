// Import this first in every test of a module that reads lib/config.ts. Modules run in the order
// in which they are imported, so the settings are there before anybody checks them.
export const TEST_SETTINGS = {
  NEXT_PUBLIC_APP_ENV: "rehearsal",
  NEXT_PUBLIC_CHAIN_ID: "46630",
  NEXT_PUBLIC_API_URL: "http://localhost:4010",
  NEXT_PUBLIC_RPC_URL: "http://localhost:4010/rpc",
  NEXT_PUBLIC_EXPLORER_URL: "https://explorer.example",
  NEXT_PUBLIC_FACTORY_ADDRESS: "0xfac70000000000000000000000000000000000a1",
  NEXT_PUBLIC_SITE_URL: "http://localhost:4000",
  NEXT_PUBLIC_REPO_URL: "https://github.com/quillexdev/azara",
};

Object.assign(process.env, TEST_SETTINGS);
