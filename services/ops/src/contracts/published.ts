// What `deployments/<chainId>.json` tells everybody about staging and production, so that an
// imitation of Azara can be recognized. The rehearsal has a private chain and no such file.
import production from "../../../../deployments/4663.json" with { type: "json" };
import staging from "../../../../deployments/46630.json" with { type: "json" };

export const PUBLISHED = { staging, production } as const;
