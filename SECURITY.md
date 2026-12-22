# Security policy

## Report a vulnerability

Please report vulnerabilities privately through GitHub:
[open a private report](https://github.com/quillexdev/azara/security/advisories/new).

Please don't open a public issue for a vulnerability, and don't test on
distributors that hold other people's funds. A private chain is enough: the
tests in this repository start one.

You get a first answer within 72 hours. We don't pay rewards.

A report helps most when it names the contract, service or page, the steps that
show the problem, and what an attacker could gain from it.

## What is in scope

- The contracts in `contracts/src`
- The distribution protocol and both engines, in `packages/protocol` and `engine`
- The command line tool in `packages/cli`
- The services in `services`, with the packages they use
- The website in `apps/web`

## What the design limits, and what it doesn't

- A payout needs two different keys. One proposes it, and the other one confirms
  it. Neither key can open a claim alone.
- The issuer can cancel a payout during its review period.
- No key can withdraw the payout asset, pause claims or upgrade a contract.
- Whoever holds both operator keys can take the funds that no payout round has
  reserved, unless somebody cancels during the review period.
- The contracts can't be changed. A mistake in one of them stays in every
  distributor that already exists.

[`docs/13-SECURITY.md`](docs/13-SECURITY.md) lists the threats that were
considered and the risk that remains for each one.
