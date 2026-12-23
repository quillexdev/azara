# Texts of the website

MDX for `/docs`, `/security`, `/terms` and `/privacy`. The same files serve every network that Azara runs on. So a
text never contains a chain ID, a network name, an address, or a limit or duration that differs between networks. It
uses one of the components below, and the web app fills it in from the live configuration.

`content.test.ts` reads the component tables of this file, so a component that is not listed here fails the test.

## Pages

- `docs/index.ts` lists the guides in order, with slug, title and description. `/docs` shows the first one and
  `/docs/<slug>` every other one. The description is one sentence for metadata and for lists of guides.
- A text has no front matter and no `h1`. The page shows the title above it: the one from `docs/index.ts`, or
  "Security", "Terms" and "Privacy".
- A text uses `h2`, `h3`, paragraphs, lists, tables, links, inline code and fenced code blocks (`text`, `sh`, `json`,
  `ts` and `solidity`), and nothing else besides the components.
- Links between pages may end in a heading, such as `/docs/faq#what-is-dust`. The IDs come from `rehype-slug`.

## Components inside a sentence

They render plain inline text, or a link where the table says so.

| Component | Shows |
|---|---|
| `<ChainName/>` | The name of the network |
| `<ChainId/>` | Its chain ID, digits only |
| `<RpcUrl/>` | The public RPC endpoint |
| `<ExplorerUrl/>` | The block explorer, as a link. On a network without one, "not available" |
| `<ApiUrl/>` | The base URL of the API, without `/v1` and without a slash at the end |
| `<SiteUrl/>` | The base URL of this website, without a slash at the end |
| `<RepoUrl/>` | The repository, as a link |
| `<RepoLink path="...">...</RepoLink>` | A link to a page of the repository, with its children as text. `path` starts with a slash, such as `/blob/main/LICENSE` |
| `<Assets/>` | The payout assets, joined with "or", such as "ETH, WETH or USDG" |
| `<Periods/>` | The lengths a period can have, joined with "or", in words |
| `<RoleDelay/>` | How long new rules and new operators wait, in words, such as "3 hours" |
| `<StaleAfter/>` | How long a proposal can wait for its attestation, in words |
| `<ReviewRange/>` | The shortest and the longest review period, in words, such as "2 hours to 5 days" |
| `<ClaimWindowRange/>` | The shortest and the longest claim window, in the same form |
| `<EngineStatement/>` | One or two full sentences about the second engine that runs, from `docs/05` section 3. More text follows in the same paragraph |

## Addresses

An address in full, with a copy button and a link to the block explorer. They stand on a line of their own, because
the buttons would tear a sentence apart.

| Component | Shows |
|---|---|
| `<FactoryAddress/>` | The factory, and below it the ones that it has replaced, if there are any. While there is none on this network, "not deployed yet" |
| `<MulticallAddress/>` | The Multicall3 contract that the claim page uses |

## Blocks

| Component | Shows |
|---|---|
| `<PoolLimits/>` | Table: asset, most that one epoch pays out |
| `<EngineProperties/>` | Table: property of the second engine, proved or tested |
| `<Contracts/>` | Table: contract, address, verified source. While there are none, one sentence that says so |
| `<Endpoints/>` | Table of all API endpoints |
| `<CodeBlock language="..." title="...">...</CodeBlock>` | Code that contains values of the network, or that needs a title of its own, such as "Output". Its only child is a template literal |

`CodeBlock` replaces these placeholders in its text. All other code uses a normal fenced block, and the web app names
it by its language. MDX takes two spaces away from every further line of a template literal, so an indented line starts
with two more than it should show. Lines of up to 32 characters fit on a phone, and up to 76 on a computer.

| Placeholder | Value |
|---|---|
| `{{CHAIN_ID}}` | Same as `<ChainId/>` |
| `{{RPC_URL}}` | Same as `<RpcUrl/>` |
| `{{API_URL}}` | Same as `<ApiUrl/>` |
| `{{EXPLORER_URL}}` | The base URL of the block explorer, without a slash at the end. While there is none, `EXPLORER_URL` |
| `{{FACTORY}}` | The address of the factory. While there is none, `FACTORY_ADDRESS` |
| `{{REPO_URL}}` | The base URL of the repository, without a slash at the end |
