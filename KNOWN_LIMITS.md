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
- Solution: the repository has the build of the compiler, but no Rattle source of the engine
  yet. Somebody has to write it first (`docs/05-RATTLE-ENGINE.md` section 6), and build it on a
  machine with 32 GiB. Then publish it as a new engine release and update `engine/release.json`.

## What the rehearsal cannot show

The rehearsal environment runs every flow against a private chain. These things only show
on a real network, and the launch tests them on the testnet first:

- how public RPC servers behave over days, and how far their `safe` block is behind
- the cost of the data that each transaction stores on Ethereum
- source verification in the block explorer
- the real WETH and USDG contracts

## RPC servers

**All RPC servers are public ones.** They need no account, but promise no availability. The
operator of the attester's mainnet server is not documented. The official server counts
requests by address, and services on Railway share their outgoing addresses with other projects.

- Effect: when one is down or refuses more requests, epochs are proposed or confirmed later,
  and the website shows older data. Funds are not affected.
- Solution: get your own access from two different providers. Put the addresses into the file
  `owner.env` as `RPC_URL_PRIMARY` and `RPC_URL_SECONDARY`, run
  `node services/ops/scripts/set-environment.mjs production --commit <the commit that runs there>`,
  and deploy the services again. The public servers stay as a reserve.

## Review of the contracts

**No independent third party has reviewed the contracts.** They were tested with unit, fuzz,
invariant and mutation tests and a static analyzer, and read line by line several times by
the engineer who wrote them. See `reports/run-1/S3.md`.

- Effect: a mistake that all of this missed could cost the funds in a distributor.
- Solution: have them reviewed before raising the value limits with `MAX_POOL` in `owner.env`,
  see `docs/13-SECURITY.md` section 5.

## Value limits are kept by the services

The limit on what one epoch pays out is enforced by Azara's publisher and attester, not by
the contract. A distributor whose issuer appoints other operators is not bound by it.

## What the contracts can't prevent

- **A stopped epoch is paid later, together with the periods after it.** The shares then
  follow the balances over the whole time.
  - Effect: the issuer, or a thief of one operator's key, can't choose who gets paid. But they
    can stop epochs and so delay payouts. Holders who sold in the meantime then get less than
    the stopped epoch would have paid them.
  - Solution: none. No period can be skipped, and the contract doesn't know any balances.
- **The chain only knows a hash of new rules.** The website publishes the text before the issuer
  signs. An issuer who uses the contract directly can publish it later, even after the first
  period of these rules has begun.
  - Effect: until then nobody can read them, and Azara pays out nothing under them. The
    distributor's page says that they haven't been published.
- **New rules start after an epoch that covers everything before them.** This epoch doesn't wait
  for the old minimum pool. But if no funds have arrived, or nobody reaches the old minimum
  payout, there is no such epoch, and the old rules stay.
  - Effect: funds that arrive after the announced date, but before that epoch, still go to the old
    recipients. It pays out no more than the limit of one epoch, though. What is above the limit
    goes to the new recipients, no matter when it arrived. New rules that are due can't be taken
    back either, also when they turn out to be unusable.
  - Solution: send a small amount first, wait until its epoch is open, and then send the rest.
    When nobody reaches the old minimum payout even from the largest pool, only operators of your
    own or a new distributor help. The website and the API refuse such a minimum for a list of
    recipients. For the holders of a token, nobody can know it in advance.
- **The payout asset can have an issuer of its own.** The one of USDG can freeze single addresses
  and pause all transfers.
  - Effect: claims of a frozen account fail, and all claims of a frozen distributor. During a
    pause nobody can claim. The claim windows keep running, and what nobody could claim goes
    into a later epoch.
  - Solution: a long claim window, or ETH or WETH as the payout asset.

## When operators disappear

- Funds that no epoch has reserved can only be paid out through an epoch. If the issuer's key
  and the key of the publisher or the attester are lost, they stay in the distributor.
- An epoch whose policy file is lost, or whose policy names an asset, network, period or token
  that Azara doesn't support, cannot be computed by Azara. That can only happen when an issuer
  uses the contracts without the website. The issuer can appoint operators who settle it in
  another way.
- When Azara replaces its operators, for example after a stolen key, old distributors keep the
  old ones until their issuers schedule the new ones. Their pages say so.
- Policy files and ledgers are stored in Azara's database and its backups. The hash of each
  is on chain, so any copy that somebody saved can be checked and used.

## Capacity

- **One epoch holds at most 500,000 transfers and 100,000 recipients.** When several periods
  are over and their transfers don't fit together, an epoch covers as many of them as fit and
  pays their part of the funds, also when that is less than the minimum pool. When one period
  alone has too many transfers, when an epoch would pay more than 100,000 recipients or need a
  ledger above 120 MB, or when that part is too small to pay anybody, the payouts of that token
  wait.
  - Effect: somebody who spends about 0.04 ETH on gas for 500,000 transfers within one period
    delays the payouts of a token. No funds are lost, and the issuer can appoint other operators.
  - Solution: raise `MAX_EPOCH_TRANSFERS` or `MAX_EPOCH_RECIPIENTS` in all services, then run
    `ops release-hold <distributor>`. A ledger above 120 MB can't be proposed even then.
- **Transfers are kept for 31 days, and not without limit.** A database volume holds 5 GB on
  this Railway plan, so all tokens together may take 3 million rows. When they need more, the
  token with the most rows for the money behind it gives up its older transfers first. A period
  that begins before the kept transfers can't be computed.
  - Effect: a distributor that had nothing to pay for a very long time, for a token with
    hundreds of thousands of transfers a month, may have to wait for an operator. The same goes
    for one whose policy file is published more than 31 days after its start. A token that has
    lost what its largest payer needs is read again from the start, but only once a week.
  - Solution: a larger volume, higher limits, and an indexer that reads the token again.
- **Tokens with money behind them come first.** What counts is what their distributors hold and
  what they paid out last, compared with the limit per epoch. The history of a token that no
  distributor has any funds for is only read while no other one waits for its turn.
- **The database grows with every payout**, by about 0.7 kilobytes per recipient and epoch.
  Twenty distributors that pay 1,000 recipients every day need about 15 MB a day. Together with
  the stored transfers, they fill the volume in about half a year.
  Strangers can also fill it on purpose, with ledgers or events of distributors of their own. By
  our measurements a gigabyte of events costs them 0.1 to 0.2 ETH in gas.
  - Effect: above 70% of `DATABASE_MAX_GB` an alarm is raised, and epochs that take much space
    for what they pay out wait. Above 97%, all new epochs wait. Claims go on.
  - Solution: a larger volume, which needs Railway's Pro plan.
- **The attester needs hours for the history of a token.** Its public RPC server only answers
  for 2,000 blocks at a time. A token that is as old as the network takes about 5 hours, and
  about 15 hours in a year. The service starts at the first transfer that the indexer found,
  so a new token takes minutes.
  - Effect: the first epoch of an old token is confirmed hours after its period. After a day
    without the attester, it may take several hours until it has caught up.
  - Solution: an RPC server of your own with longer ranges as `RPC_URL_SECONDARY`, see above.
- **At midnight UTC many periods end at once.** Each epoch needs about 20 requests from the
  publisher and 25 from the attester, and the public RPC servers allow five per second. By that
  calculation, the last of 100 epochs is confirmed after about a quarter of an hour, and the
  last of 1,000 after two to three hours.
- **Anybody can create distributors that name Azara's operators.** Each one adds to what the
  services look at in every round. 10,000 of them, which cost about 0.45 ETH in gas, make a round
  of the attester about four minutes longer. Those with the most funds are always served first.
- **The balances of a token above 100,000 transfers are compared only when an epoch is made**,
  not when a distributor is created. A token that changes balances without an event is found
  then, and its epochs wait.
- **Azara pays the gas for every epoch**, whatever it pays out. Very many tiny distributors
  would cost more than they are worth. An issuer who keeps stopping the same period waits longer
  each time, from a minute to a day.
- **At most 20 splitters are emptied in an hour.** Anybody can create them for any distributor.
  Half of the turns go to those that hold the most for their distributors, the other half go
  around.
  - Effect: when somebody fills very many splitters, revenue may wait in an honest one for hours
    or days. A stranger can also make Azara pay up to about 0.001 ETH of gas a day that way.
  - Solution: anybody can empty a splitter at any time, with the button on the distributor's
    page or by calling `release()`.

## Railway's Hobby plan

There are no automatic backups of volumes, logs are kept for seven days, and a build may
take 40 minutes. Instead, `ops` writes a copy of the database every day and keeps seven. They
are on another volume, but in the same Railway project.

- Effect: if the whole project is lost, so are the copies. The database can be built again from
  the chain then, except for profiles and policy files.
- Solution: move the project to the Pro plan and turn on backups for the Postgres volumes, or
  download a copy from `/backups` of `ops` from time to time.

## The launch and its watchman

`ops` runs the launch, refills gas and compares the database with the chain.

- While `ops` itself is down, nobody raises an alarm for it. Distributors, claims and the
  website don't need it. `/launch` then keeps showing the last known state.
- The amount on `/launch` follows the price of gas until the first money arrives. If gas gets
  much more expensive afterwards, the page says how much is missing.
- An alarm that is raised again for the same reason is sent every six hours at most.
- The test network is public. While the tests run there, anybody can pay into their distributors
  or claim for their recipients.
  - Effect: a test that expects an exact amount fails. After three attempts the launch waits
    until somebody has looked at it. No funds are at risk.
  - Solution: `retry-step T6` of `ops` starts the tests again, with new distributors. Only the
    canary goes on with the one it has, until its time for claims ran out and too little is left
    for another epoch. Then it takes another one as well.
- **Without `ALERT_WEBHOOK_URL` in `owner.env`, no alarm reaches a person.** Alarms then only
  stand in the logs, which Railway keeps for seven days, and in the answer of the command
  `status` of `ops`.
  - Effect: stopped epochs, missing gas or a stolen key can stay unnoticed for a long time.
  - Solution: put the address of a webhook, for example of a Slack or Discord channel, into
    `owner.env`, run `node services/ops/scripts/set-environment.mjs <environment>` for `staging`
    and `production`, and deploy the services again.

## Smaller things

- Ether that is forced into a distributor without a call leaves no event. Somebody who does
  this right before a proposal, with at least 0.5% of its pool, can have it cancelled. The
  recipients get that ether, and the next proposal includes it. It follows after a pause of up
  to an hour, however often this happens.
- Somebody who has stolen the publisher's key and proposes exactly the epoch that Azara would
  have proposed is not noticed. The payouts are the right ones then. Anything else that is
  proposed with that key is cancelled, and raises an alarm.
- Smart contract wallets can sign for a profile or a new proposal once they exist on chain. A
  wallet that is only planned to be deployed (ERC-6492) can't.
- The check of a token before a distributor is created may need several attempts for a token
  with more than 300,000 transfers a day. One visitor can have three such checks at a time.
- Some block explorers refuse requests from servers. The names of large holders are missing
  then, and the source code of new contracts goes to Sourcify instead.
- When `rehearsal-reset` is killed in the middle, the services of the rehearsal stay locked
  out until it runs again. No other environment has this command.
- Funds that arrived at a distributor's address before the contract was created are paid out
  and counted in the totals, but they don't appear in the funding history. The same goes for
  payments that arrived while Azara didn't support their asset.
- Rounding leaves a few of the smallest units of an asset in the pool. They become part of
  the next epoch.

## Legal texts

`/terms` and `/privacy` are complete, but no lawyer has read them. Have that done before
promoting the service widely.
