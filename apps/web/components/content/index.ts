// Every component that a text of content/ may use, by the name that content/README.md gives it.
import { Contracts, FactoryAddress, MulticallAddress } from "./contracts.tsx";
import { Endpoints } from "./endpoints.tsx";
import { EngineProperties, EngineStatement } from "./engine.tsx";
import { Assets, ClaimWindowRange, Periods, PoolLimits, ReviewRange, RoleDelay, StaleAfter } from "./limits.tsx";
import { ApiUrl, ChainId, ChainName, CodeWithValues, ExplorerUrl, RepoLink, RepoUrl, RpcUrl, SiteUrl } from "./network.tsx";

export const components = {
  ApiUrl, Assets, ChainId, ChainName, ClaimWindowRange, CodeBlock: CodeWithValues, Contracts, Endpoints, EngineProperties,
  EngineStatement, ExplorerUrl, FactoryAddress, MulticallAddress, Periods, PoolLimits, RepoLink, RepoUrl, ReviewRange,
  RoleDelay, RpcUrl, SiteUrl, StaleAfter,
};

/** While the API is silent, these only have vague words. All others say themselves what is missing. */
export const LIVE_VALUES = [Assets, ClaimWindowRange, Periods, ReviewRange, RoleDelay, StaleAfter];
