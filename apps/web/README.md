# Web app

The public website of Azara: Next.js 16 with the App Router, React 19 and Tailwind 4. What it has to do is in
`docs/08-WEB-APP.md`, how it looks in `docs/09-DESIGN-SYSTEM.md`. This file says how it is built, and what to know
before adding a page.

| Folder | Holds |
|---|---|
| `app/(site)/` | The pages. Its layout puts the shell around them: header, footer, wallet dialog, toasts |
| `components/ui/` | Everything that knows nothing about Azara: buttons, fields, tables, dialogs, states |
| `components/domain/` | What knows epochs, payouts and policies, such as `EpochStatus` and `PolicySentence` |
| `components/branch/` | The drawing of an epoch |
| `components/shell/` | Header, footer, wallet button and what every page shares |
| `components/mdx/` | How the plain Markdown of `content/` looks |
| `components/content/` | The frame of a page to read, and the components that put live values into a text |
| `components/claim/`, `components/create/`, `components/manage/` | The pages that need a wallet |
| `components/policy/` | The editor for rules, which the wizard and Manage share. What it checks is in `lib/policy-form/` |
| `components/status/`, `components/launch/` | The two pages that report how things are, and ask the API again every 15 seconds |
| `content/` | The texts of Docs, Security, Terms and Privacy, with a README of their own |
| `lib/` | Settings, the API, texts for errors, formats, wallet and transactions |
| `workers/` | The engine, away from the page |
| `test/` | A made-up API, chain and wallet for checks. Nothing of it is ever deployed |

## Checks

```sh
pnpm --filter @azara/web run typecheck
pnpm exec eslint apps/web
pnpm exec vitest run --project unit apps/web
pnpm --filter @azara/web run check:browser
pnpm --filter @azara/web run pictures --out /tmp/explore /explore "/explore?q=rose"
```

`check:browser` goes through wallet, transactions, keyboard, themes and a recompute in a real browser. It has to stay
green.

`pictures` builds the app against a server with made-up answers, starts both, and opens every given path at 360, 768,
1280 and 1920 px in both themes. It saves the pictures and a `report.json`, and prints what a picture can't show:
sideways scrolling, errors in the console, failed requests and violations of accessibility rules. It fails when there
is any.

`test/flows/` uses the pages like a visitor. Each file begins with the command that runs it.

For a site that is already deployed, call the tool underneath:
`node services/ops/scripts/shots.mjs https://… --out <folder> <path>…`

| Option | Effect |
|---|---|
| `--out <folder>` | Where the pictures go, in one folder per scenario. Without it, `.next/pictures` |
| `--scenarios live,empty` | What the API answers, see below. Without it, `live` |
| `--wallet` | Puts a test wallet into the browser. Connect it with `--click "text=Connect wallet" --click "text=Fixture Wallet"` |
| `--click <selector>` | Pressed before the picture, which then shows the window instead of the whole page. Can be repeated |
| `--widths 360`, `--themes dark` | Fewer pictures |
| `--gallery` | Adds `/gallery`, a page with every component in all of its states. Only for `live` and `mismatch` |
| `--then "<command>"` | Runs this in `services/ops`, where Playwright is, instead of taking pictures. It gets `SITE_URL`, `SCENARIO` and `WALLET_SCRIPT` |
| `--skip-build` | Takes the last build of the same commit |

| Scenario | The API answers with |
|---|---|
| `live` | Distributors, epochs and payouts in every state: held, cancelled, expired, computed by strangers, long names, huge and tiny amounts |
| `empty` | Contracts, but no distributor yet. A service is late, and the launch waits for mainnet funds |
| `waiting` | No contracts yet |
| `closed` | Production before its opening |
| `mismatch` | Like `live`, but for another factory than the one of the site, and with services in trouble |
| `down` | Nothing at all |
| `launch-running`, `launch-stuck`, `launch-failed`, `launch-locked`, `launch-mainnet`, `launch-mainnet-stuck`, `launch-done` | Contracts, but no distributor yet. Each has the launch in another state, as `test/fixture-launch.mjs` describes it. `waiting`, `live`, `empty` and `mismatch` have the other states |

`VISITOR` in `test/fixture-world.mjs` is the address with payouts in every state, and the account of the test wallet.
`UNUSABLE_TOKENS` holds one address for every reason to refuse a token. A new endpoint needs an answer in
`test/fixture-api.mjs`. Its test compares every answer with the schemas, and names each state that no scenario shows.

What the test wallet sends, and what somebody posts, changes that world until the server gets a `POST /reset`. The wallet
says yes to everything, unless an entry in `localStorage` makes it decline, wait or change the network.
`test/fixture-wallet.js` lists them.

A build puts the gallery into `app/` for a moment and writes to `.next`. So on one checkout, run a build and the other
checks one after the other.

## Adding a page

- It goes into `app/(site)/`, and its address into `lib/pages.ts`. Links use `PAGES`, `distributorPage()` and
  `epochPage()`, never a string.
- `export const metadata = { title: "Explore" }` becomes `Explore · Azara`. A page with an address of its own also sets
  `alternates.canonical`.
- The outer element is usually `<div className="page-width …">`, 1,120 px wide with a margin on both sides. Texts to
  read use `max-w-reading`.
- **Every page renders on request**, because its scripts carry a nonce that changes every time. What gets cached is
  data: `api.distributors(query, { revalidate: 10 })` never shows anything older than ten seconds. Don't set
  `dynamic = "force-dynamic"`, it also switches off that cache.
- **A missing thing answers 404**: call `notFound()` when `api` fails with `DISTRIBUTOR_NOT_FOUND` or
  `EPOCH_NOT_FOUND`. This only works before anything has been sent. A `loading.tsx` sends at once, so there is none for
  the whole site. A route that wants one checks in its `layout.tsx` that the thing exists, or wraps slow parts of the
  page in `Suspense` instead.
- **Every part that loads has four states**: `Skeleton` in the size of what will come, `EmptyState`, `ErrorState` with
  `explainError(error)`, and the data. A silent API takes away the part that needs it, not the page. On the server,
  `loadPart()` of `lib/page-data.ts` returns either the data or the explanation.
- **What waits in a `Suspense` never appears without JavaScript**, because only a script can put it into its place.
- A page that loads its data in the browser gets `<Queries>` in its `layout.tsx`. Then
  `useQuery({ queryKey: ["status"], queryFn: ({ signal }) => api.status({ signal }), refetchInterval: 15_000 })`.
- Public pages stay below 180 KB of JavaScript, and `/create` and `/manage` below 250 KB. Whatever needs viem comes with
  `await import("@/lib/chain.ts")`, after somebody has asked for it.
- **The acceptance tests read every page that another one links to**, with the rules in
  `services/ops/src/acceptance/content`: it answers 200, has exactly one `<h1>`, and uses none of the words that promise
  too much. Nothing that production loads names the test network, which is why `api.launch()` brings its schema along only
  when it is called.
- **The autopilot uses the site by the names of its buttons** (`services/ops/src/autopilot/browser.ts`). On `/claim` it
  presses `Connect wallet` and `Claim all` and waits for the text `Claimed`. On the page of an epoch it presses
  `Recompute` and waits for `Match` or `No match`.
- **While there are no contracts, `acceptance pre-contract` fills in `/create`** (PRE5 in
  `services/ops/src/acceptance/pre-contract.ts`). It picks the radio buttons `ETH` and `Fixed list`, writes lines of
  `address, share` into the first text area, goes on with `Continue` or `Next`, fills in a field whose label has the
  word `owner`, ticks both sentences of the last step, and wants `Create distributor` to be disabled next to
  `Contracts aren't live on this network yet.` On `/launch` it looks inside `<main>` for the whole address of the
  Treasury and for `Send {amount} testnet ETH to deploy the contracts.`

## Look

- Colours, sizes, radii and widths are the tokens in `app/globals.css`. Those of Tailwind are switched off, so
  `text-sm`, `max-w-md` or `bg-gray-100` do nothing. `test/classes.test.ts` names every class that doesn't exist.
- Yellow (`blossom`) marks money that can be claimed now, and nothing else. It is never the colour of a text.
- Lines and space separate things. There are no cards, except for the sheet around a drawing.
- **No `style` attribute**: the Content-Security-Policy blocks it, and eslint refuses it. A bar with a variable length is
  an SVG with a `width` attribute.
- **Every `<svg>` is in a file with `"use client"`.** React may send a server component in pieces, and hides a late piece
  of an SVG with a `style` attribute. eslint checks this as well.
- Whatever can be pressed is at least 44 px high.
- **Words that appear later are read out only where a screen reader already knows the place.** An element with `aria-live`
  is there from the start, and `empty:absolute` keeps it from taking room. With `empty:hidden` its first words get lost.
- **A button that goes away once it has done its work takes the focus along.** `useKeptFocus` (`lib/use-kept-focus.ts`)
  hands it to the heading of its section.

| For | There is |
|---|---|
| Something to press | `Button`, `ButtonLink`, `ExternalLink`. `disabledReason` says below the button why it can't be used |
| A transaction or a signature | `SendButton` instead of `Button`. It connects the wallet or switches its network first, and says why nothing can be sent |
| Money | `Amount`, never a bare number. It shortens to six digits and shows all of them on focus |
| An address | `AddressChip`. `isFull` where the address is the subject of the page. Inside a sentence, `shortAddress()` or `withChecksum()` of `lib/address.ts` |
| The name of a distributor | `DistributorLink` in tables. Anybody can use any name, so the address always stands next to it |
| A hash | `HashChip` for a whole one, `HashCompare` for two |
| Something for the camera of a phone | `QrCode`, dark on light in both themes |
| Rows | `DataTable`, a list on phones. Numbers get `isNumber` and stay on one line, `Moment` is a date that takes two when it has to. `isWide` for more columns than a small tablet has room for, `hasNotes` for titles with notes below them. `DiffTable`, `PolicyDiff` and `OperatorsDiff` for before and after |
| A long list from the server | `Pager` with links to its first and next page, `SearchForm` for a search that has a link of its own. Both work without JavaScript |
| Steps in time | `Timeline`, `Countdown`, `Progress` for work that moves on |
| A state | `EpochStatus`, made of `StatusTag` |
| A form | `Field` with `Input`, `Textarea` or `Select`; `Checkbox`, `RadioGroup`, `StepWizard`. After a failed check call `focusFirstError(form)` |
| Extra details | `Disclosure`, `Dialog`, `CodeBlock`. `Notice` for what has to be read before the rest |
| The rules of a distributor | `PolicySentence`, and `recipientsText()` for a cell |
| A message that outlives the page | `showToast()` |

`/gallery` shows them all, and `test/gallery/` how they are used.

## Words, amounts and times

- The texts are final and come from `docs/08`. What the site says about an error is in `lib/errors.ts`,
  `lib/revert-text.ts` and `lib/hold-text.ts`, and nowhere else. `explainError()` takes whatever `api`, the wallet or a
  contract threw. Every page loads `lib/errors.ts`, and only some of them the other two.
- Amounts stay `bigint` or the text that the API sends. Only `lib/format.ts` turns them into words, and it never shows
  `0` for a small amount.
- What somebody types goes through `readAmount()` or `readPayment()` of `lib/amount.ts`, and `readAddress()` or
  `readRecipient()` of `lib/address.ts`. They return the value, or a sentence for the field.
- **The capital letters of an address give a typo away.** Everything that people read or copy has them. Links, comparisons,
  and what goes to the API or the chain use small letters, as they come from the API.
- **Strangers choose names, symbols, websites and the address of the data of their epochs.** A name or a symbol can be a
  single word of 40 letters, so a text that contains one gets `wrap-anywhere`. `ExternalLink` leaves whatever isn't a
  website as plain text.
- Dates are in UTC and look the same on the server and in the browser. `useNow()` gives the time in the browser. It is
  null in the first render. A page about something on chain adds `<ChainClock at={chainTime(asOfTime)} />`, so that its
  countdowns don't depend on the clock of the visitor.

## Wallet and transactions

wagmi and viem load once somebody needs a wallet, and what stands in the wallet dialog comes after the page. Pages use
`useWallet()`, `openWalletDialog()` and `signTyped()` of `lib/wallet.ts`, and send with a hook:

```tsx
const { state, isBusy, send } = useTransaction();

const claim = () => send(
  { to: distributor, abi: distributorAbi, functionName: "claim", args: [id, account, amount, proof] },
  { done: "Claimed 1 payout" },
);

<SendButton isLoading={isBusy} onClick={() => void claim()} state={state}>Claim 1 payout</SendButton>
```

`send` simulates the call, asks the wallet, waits for the receipt and returns it, or null after a failure that the button
explains. A contract error becomes the text in `REVERT_TEXT`, or a better one from `texts`. Where something else stands
next to the button, leave out its `state` and put `<TransactionStatus state={state} />` below both. The wallet asks about
what stood in the fields at the click, so they are `readOnly={isBusy}` until it is over.

`transactionsOff` of `useSite()` is the reason why nothing may be sent: there are no contracts yet, the API is silent, or
it names another factory than this build. `SendButton` shows it, and `send` refuses by itself. Whatever else could lead
funds to a wrong address, such as copying a funding address, has to look at it too.

What is meant to catch a wrong answer of Azara's own server reads the chain with `publicClient` of `lib/chain.ts`, never
the API.

## An epoch as a branch

The server lays the leaves out, the browser draws them:

```tsx
const [epoch, payouts] = await Promise.all([
  api.epoch(address, id, CACHED),
  api.payouts(address, id, { limit: DRAWN_PAYOUTS }, CACHED),
]);
const branch = branchOf(epoch, payouts.items);
```

`<BranchView branch={branch} visitor={address} recompute={shown} />` marks the leaf of the visitor and follows a
recompute. `recompute()` of `lib/recompute.ts` runs the engine in a worker, and `recomputeOf()` turns its progress into
what the drawing needs. A page with a branch also shows the table of payouts, because that is the drawing in words.

## Texts in MDX

`content/README.md` lists the components that a text may use, and `components/content/index.ts` has them. They take
their values from `getSite()` and `api.status()`. While the API is silent, a sentence gets a vaguer word such as "a fixed
time", a table says that it can't be loaded, and `TextPage` says so above the text.

`<TextPage title="Security" content={content} />` shows a text with its headings beside it. The headings come from the
elements that the text renders, so nobody has to list them. The guides are in `content/docs/index.ts`, and
`components/content/guides.ts` knows their addresses: the first one is `/docs` itself.

While production is closed, a link to a page that doesn't open yet becomes plain text.

## Pages that report

`useLive(name, load, first)` asks every 15 seconds and says in `contact` whether the API still answers. After one silent
round the last answer stays, with a note of its age. After two minutes without one, a page may no longer claim that it
knows. `first` comes from `firstAnswer()` of `lib/first-answer.ts`, which asks while the server renders the page and
gives up after 2.5 seconds.

`/launch` is for the owner and doesn't exist in production. What it says is decided in `components/launch/next-step.ts`.

## Images for social networks

Every page shares `app/opengraph-image.tsx`. A page with something of its own to show adds an `opengraph-image.tsx` that
calls `drawOgImage()` of `lib/og.tsx`, which explains how. `lib/og/` decides what the images of distributors and epochs
say. A name in letters that the fonts don't have would make the library ask servers of others, so `isDrawable()` comes
first.

## Settings

`lib/config.ts` checks the `NEXT_PUBLIC_…` variables of `docs/11` section 7 during the build, and names each one that is
wrong. There are two secrets, and only the server reads them: `SITE_PREVIEW_SECRET`, see below, and `SITE_SERVER_KEY`,
which the API has as well. With it, the pages rendered here don't count as the requests of one visitor.

`proxy.ts` runs before every page. It sets the security headers, asks search engines to stay away from rehearsal and
staging, and keeps the production site closed until `GET /v1/config` says `siteOpen`. Until then only the opening page,
Docs, Security, Terms and Privacy open.

A signed cookie opens the closed site for the test suite. It works for one hour:

```
azara_preview = <expiry in Unix seconds>.<HMAC-SHA256 of "azara-preview:<expiry>" in hex>
```

The key is `SITE_PREVIEW_SECRET`, with at least 32 characters. `signPreview()` of `lib/preview.ts` makes the value, and
any Node script can import it.
