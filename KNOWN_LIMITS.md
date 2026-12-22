# Known limits

What Azara does not do, or could not prove yet, with the reason, the effect and what
would solve it. The website promises none of this. Decisions with their background are in
[`docs/16-DECISIONS.md`](docs/16-DECISIONS.md).

## The second engine

**There is no Rattle build.** Its toolchain needs 32 GiB of memory and four to six hours to
bootstrap. The Railway plan of this project allows 8 GB for one machine. The second engine
is therefore the Rust program in `engine/rust`, which shares no code with the first one.

- Effect: the properties of the second engine are tested, not proved. The website says so,
  because it only shows what `engine/verdict.json` states.
- Solution: run the build described in `docs/05-RATTLE-ENGINE.md` on a machine with 32 GiB,
  publish the result as a new engine release and update `engine/release.json`.

## What the rehearsal cannot show

The rehearsal environment runs every flow against a private chain. These things only show
on a real network, and the launch tests them on the testnet first:

- how public RPC servers behave over days, and how far their `safe` block is behind
- the cost of the data that each transaction stores on Ethereum
- source verification in the block explorer
- the real WETH and USDG contracts

## RPC servers

**All RPC servers are public ones.** They need no account, but promise no availability. The
operator of the attester's mainnet server is not documented.

- Effect: when one is down, epochs are proposed or confirmed later. Funds are not affected.
- Solution: get your own access from two different providers, and set `RPC_URLS_A` (`api`,
  `indexer`, `publisher`, `ops`) and `RPC_URLS_B` (`attester`) in Railway.

## Review of the contracts

**No independent third party has reviewed the contracts.** They were tested with unit, fuzz,
invariant and mutation tests and a static analyzer, and read line by line several times by
the engineer who wrote them. See `reports/run-1/S3.md`.

- Effect: a mistake that all of this missed could cost the funds in a distributor.
- Solution: have them reviewed before raising the value limits in `MAX_POOL`.

## Value limits are kept by the services

The limit on what one epoch pays out is enforced by Azara's publisher and attester, not by
the contract. A distributor whose issuer appoints other operators is not bound by it.

## When operators disappear

- Funds that no epoch has reserved can only be paid out through an epoch. If the keys of
  the issuer, the publisher and the attester are all lost, they stay in the distributor.
- An epoch whose policy file is lost, or whose policy names another asset or network, cannot
  be computed by Azara. The issuer can appoint operators who settle it in another way.
- Policy files and ledgers are stored in Azara's database and its backups. The hash of each
  is on chain, so any copy that somebody saved can be checked and used.

## Capacity

- One epoch holds at most 500,000 transfers and 100,000 recipients. A token above that is
  put on hold, and an operator has to release it by hand.
- Azara keeps at most 4 million transfers for all tokens together, because a database volume
  holds 5 GB on this Railway plan. When there are more, the largest token is put on hold.
- The history of a token has to be read from its first block. With the public RPC servers
  this takes minutes for a new token and hours for one that is a year old.
- Azara pays the gas for every epoch, whatever it pays out. Very many tiny distributors
  would cost more than they are worth.

## Railway's Hobby plan

There are no automatic backups of volumes, logs are kept for seven days, and a build may
take 40 minutes. The database can be built again from the chain, except for profiles and
policy files.

- Solution: move the project to the Pro plan and turn on backups for the Postgres volumes.

## Smaller things

- Funds that arrived at a distributor's address before the contract was created are paid out
  and counted in the totals, but they don't appear in the funding history.
- Rounding leaves a few of the smallest units of an asset in the pool. They become part of
  the next epoch.

## Legal texts

`/terms` and `/privacy` are complete, but no lawyer has read them. Have that done before
promoting the service widely.
