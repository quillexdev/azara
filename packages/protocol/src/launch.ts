// The steps of the launch, in order. `ops` works through them, the API reports them and
// /launch shows them. See docs/15 section 5.

export const TESTNET_STEPS = [
  { id: "T1", label: "Wait for testnet funds" },
  { id: "T2", label: "Deploy the factory" },
  { id: "T3", label: "Check the deployed contract" },
  { id: "T4", label: "Deploy the test assets and share out gas" },
  { id: "T5", label: "Verify the source code in the explorer" },
  { id: "T6", label: "Run the acceptance tests" },
  { id: "T7", label: "Watch the test network for 72 hours" },
  { id: "T8", label: "Check everything that mainnet requires" },
] as const;

export const MAINNET_STEPS = [
  { id: "M1", label: "Wait until the test network has passed" },
  { id: "M2", label: "Wait for mainnet funds" },
  { id: "M3", label: "Deploy, check and verify the factory" },
  { id: "M4", label: "Share out gas and wait for every service" },
  { id: "M5", label: "Pay out a first small epoch" },
  { id: "M6", label: "Open the site" },
] as const;

export type LaunchStepId = (typeof TESTNET_STEPS)[number]["id"] | (typeof MAINNET_STEPS)[number]["id"];
