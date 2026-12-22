# Azara

**Revenue payouts anyone can recompute.**

Azara splits a project's revenue among its recipients on Robinhood Chain. Every
payout is computed from public inputs, published as a Merkle root, and can be
recomputed by anyone from the same ledger file.

## Status

This repository is being built in the open. [`PROGRESS.md`](PROGRESS.md) lists
what is finished, with evidence, and what comes next.

## Design

1. An issuer creates a distributor contract, funds it, and commits to a public
   policy by its hash.
2. When a period ends, the **publisher** computes every share from time-weighted
   balances and proposes a Merkle root.
3. A separate **attester** rebuilds the inputs from its own RPC, recomputes them
   with a second engine, and confirms only an identical result.
4. The issuer has a review period to cancel. Then recipients claim.
5. Anyone can download the ledger and recompute the root.

No Azara key can withdraw the payout asset, pause claims or upgrade a contract.

## Repository

| Path | Contents |
|---|---|
| `contracts/` | Solidity contracts and their tests |
| `packages/` | Protocol, chain access, database and command line |
| `services/` | API, indexer, publisher, attester and operations |
| `engine/` | The second engine and the canonical test vectors |
| `apps/web/` | The web app |
| `docs/` | The specification, in Indonesian. Start with [`docs/00-OVERVIEW.md`](docs/00-OVERVIEW.md) |

## Security

See [`SECURITY.md`](SECURITY.md) to report a vulnerability, and
[`docs/13-SECURITY.md`](docs/13-SECURITY.md) for the threat model.

## License

MIT. See [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).

Azara is an independent project. It is not affiliated with Robinhood.
