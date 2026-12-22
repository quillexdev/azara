# Security policy

## Report a vulnerability

Please report vulnerabilities privately through GitHub:
[open a private report](https://github.com/quillexdev/azara/security/advisories/new).

Do not open a public issue for a vulnerability, and do not test against
distributors that hold other people's funds.

You can expect a first response within 72 hours. There is no bug bounty.

Helpful reports include the affected contract, service or page, the steps to
reproduce the problem, and what an attacker could gain from it.

## Scope

- The contracts in `contracts/src`
- The distribution protocol and both engines in `packages/protocol` and `engine`
- The services in `services`
- The web app in `apps/web`

## What the design limits

- A payout needs two different keys: one proposes it and a separate one
  attests to it. Neither key can open a claim alone.
- The issuer can cancel a payout during its review period.
- No Azara key can withdraw the payout asset, pause claims or upgrade a
  contract.

The specification in [`docs/13-SECURITY.md`](docs/13-SECURITY.md) lists the
threats that were considered and the risk that remains for each one.
