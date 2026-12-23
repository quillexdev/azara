# Review, round 1

S11 repeats until a complete round finds nothing new. This was the first round, on 2026-12-23
between `b028ae4` and `7a44470`. The readers had never seen the code. Two others then tried to
refute whatever they had found.

| Part | What was done | Result |
|---|---|---|
| Statements | Every statement of documents 02 to 07 and 10 to 14 compared with the code and its tests | 964 statements: 730 true, 96 replaced by a decision, 73 that only a later step can show, 65 wrong |
| Contracts | All three read line by line and tried in new tests, to find a way to take, lock or pay out money twice | 9 findings. No way was found for a stranger, or for one operator key, to take money, pay it twice, lock it for good or open a claim |
| Second look | All 83 findings checked at a newer commit | 32 were still true there. Nearly all of the other 51 had been right, and were repaired or written down in the meantime. A few described something that is intended |

The website and documents 01, 08 and 09 belong to round 2, because the pages were still being built.

## The findings that mattered most

| What was wrong | What was done |
|---|---|
| An issuer could take back or replace announced rules after their first period had begun, and choose with everybody's balance in view | Announced rules apply once their first period has begun. This changed the contract (D-91) |
| A stranger could hold up the epochs of everybody, and use up Azara's gas, with a few thousand cheap splitters | At most 20 splitters are emptied in an hour, chosen by what the distributor gets (D-96) |
| A minimum payout that nobody could ever reach locked all funds of a distributor | The API and the form refuse such a minimum, and an alarm names a distributor that has one (D-100) |
| The public API held the password of the database role that owns every table | Only `ops` changes the schema (D-79). The attester signs only what the same process has decided (D-80) |
| A distributor that can't receive its asset, for example because its address is frozen, also locked the other half of its splitters | The splitter keeps that share for later and pays the rest. This changed the contract (D-92) |
| After a reorganization of the chain, the address of a new splitter could belong to a stranger | The address depends on who creates it. This changed the contract (D-93) |
| New rules never started while the old minimum pool was not reached | The last epoch under the old rules ignores that minimum (D-94) |
| An issuer could use up Azara's gas by stopping an epoch and asking for it again without end | The pause doubles each time, from one minute up to a day (D-97) |
| The website refused claims from distributors of a factory that Azara had replaced | It knows the older factories (D-98) |
| Nobody noticed when the publisher was down | An alarm after 15 minutes of silence (D-101) |
| The status page called the attester's RPC provider independent without comparing the two | The deployment script compares them (D-99) |

All repairs are D-78 to D-101 in [`docs/16-DECISIONS.md`](../../docs/16-DECISIONS.md). D-102 describes
one that was considered and rejected, because it would have opened another way to choose the rules.
What the contracts can't prevent is on the website under Security and in
[`KNOWN_LIMITS.md`](../../KNOWN_LIMITS.md).

## Gates that ran again

- S3 completely at `28d67ea`, because the contracts had changed, see [`S3.md`](S3.md)
- `acceptance all` in the rehearsal at `909ee72`, on a new chain with the changed contracts: every
  suite, the faults F1 to F10, the large ledger, W1 to W18 and the first payout passed in 48 minutes
