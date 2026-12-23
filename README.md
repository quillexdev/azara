# Azara

**Revenue payouts anyone can recompute.**

Azara splits a project's revenue among the holders of a token, or among a fixed
list of addresses, on Robinhood Chain. Two separate engines compute every
payout, and recipients can claim only after both have reached the same result.
The inputs of each payout round are public, so anyone can repeat the
calculation and compare it with the chain.

## Status

This repository is still being finished. [`PROGRESS.md`](PROGRESS.md) lists what
works, with evidence, and what comes next. [`KNOWN_LIMITS.md`](KNOWN_LIMITS.md)
says what Azara doesn't do or could not prove yet.

## Where it runs

| Network | Website | Factory |
|---|---|---|
| Robinhood Chain (4663) | [azara-psi.vercel.app](https://azara-psi.vercel.app) | `0xb36382fb1f3b671521271666e858f3cbb9747aed` |
| Robinhood Chain Testnet (46630) | [azara-staging.vercel.app](https://azara-staging.vercel.app) | `0xf5ab45e0d90b0366a60a19a02296e32640736b30` |

The factory is the first transaction of a new wallet, so its address is known before
the contract exists. [`deployments/`](deployments) lists every other public address. If a
website looks like Azara but names another factory, it is an imitation.
`azara-rehearsal.vercel.app` belongs to Azara too. It shows a private test chain and
works only while a rehearsal is running.

## How it works

1. **Revenue arrives.** An issuer creates a distributor contract with public
   rules. Any wallet or contract can fund it.
2. **The period closes.** Each holder's share is based on their average balance
   across the whole period, so buying just before the count doesn't help.
3. **Two engines compute it.** The publisher proposes a Merkle root. The attester
   rebuilds the inputs from its own data source, computes them with a second
   engine, and confirms only the same result.
4. **The issuer reviews.** It has a fixed time to stop a wrong payout. It can't
   change who gets paid in that round.
5. **Recipients claim.** They can claim several payouts in one transaction, or
   let someone else pay the gas.

No key can withdraw the payout asset, pause claims or upgrade a contract. A wrong
payout opens only if both operators sign it and the issuer misses it during
review. That takes two stolen keys, or the same mistake in both engines. Azara
runs both operators for new distributors, and an issuer can replace them after a
delay. [`docs/13-SECURITY.md`](docs/13-SECURITY.md) lists the threats that were
considered and the risk that remains for each one.

## Verify a payout

You need Git and Node.js 22.18 or newer.

```sh
git clone https://github.com/quillexdev/azara
cd azara
npx --yes pnpm@12.30.1 install --filter "@azara/cli..."
```

`verify` reads the root of a payout round from the chain, through an RPC endpoint
of your choice. Then it downloads the ledger, which is the file with all inputs,
computes everything again and compares:

```sh
node packages/cli/src/main.ts verify --distributor <address> --epoch <number> --rpc <url>
```

The last line says `Match.` or `No match.`, and the exit code is 0 or 1. If the
check couldn't be made, the exit code is 2.

Two more commands work without the chain. `result` prints every payout of a
ledger, and `proof` prints what a recipient needs to claim without the website.
This runs them on a test case of this repository:

```sh
node packages/cli/src/main.ts result --ledger engine/vectors/V2.ledger
node packages/cli/src/main.ts proof --ledger engine/vectors/V2.ledger \
  --account 0x1111111111111111111111111111111111111111
```

The guides explain the details:
[recompute from the command line](apps/web/content/docs/recompute-from-the-command-line.mdx),
[how shares are calculated](apps/web/content/docs/how-shares-are-calculated.mdx) and
[claim without the website](apps/web/content/docs/claim-without-this-website.mdx).

## Repository

| Path | Contents |
|---|---|
| `contracts/` | The factory, the distributor and the splitter in Solidity, with their tests |
| `packages/protocol/` | The distribution protocol and the first engine, in TypeScript |
| `packages/chain/` | Reading the chain and sending transactions |
| `packages/db/` | Database schema and queries |
| `packages/cli/` | The command line tool |
| `engine/` | The second engine, in Rust, and the test cases that both engines have to solve |
| `services/` | API, indexer, publisher, attester and operations |
| `apps/web/` | The website, with its guides in `content/` |
| `deployments/` | The public addresses on each network |
| `docs/` | The specification, in Indonesian. Start with [`docs/00-OVERVIEW.md`](docs/00-OVERVIEW.md) |
| `reports/` | What was measured at each step of the build |

## Run the checks

You need Node.js 22.18 or newer, pnpm 12.30.1, [Foundry](https://getfoundry.sh)
and [Rust](https://rustup.rs).

```sh
pnpm install
pnpm run typecheck
pnpm run lint
pnpm exec vitest run --project unit
(cd contracts && forge test)
(cd engine/rust && cargo test --release --locked)
```

The live tests start a Postgres server and a private chain of their own, and
download the released second engine. They run on Debian or Ubuntu for 64-bit x86
processors, with the `postgresql` package installed:

```sh
pnpm exec vitest run --project live
```

## Security

Please report vulnerabilities privately. [`SECURITY.md`](SECURITY.md) says how.

## License

MIT. See [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).

Azara is an independent project. It is not affiliated with Robinhood.
