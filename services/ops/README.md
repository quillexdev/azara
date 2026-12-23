# Operations

`ops` deploys Azara, tests it, and keeps it going. It is one program with many commands. In staging
and production its container runs `autopilot`, and every other command runs beside it:

```
railway ssh --service ops --environment <environment> -- node /repo/services/ops/src/main.ts <command> [words]
```

A text goes into double quotes, and must not contain `"`, `$` or a backtick. The variable
`OPS_COMMAND` names what the container itself runs. Leave it at `autopilot`: any other command there
ends the launch, the regular jobs and the watch over the services. Only `restore` needs it, because
it replaces the database under everybody else. In the rehearsal it changes from run to run.

A command needs the variables of its service (docs/11, section 7), names the ones that are missing,
and never shows their values. It ends with 0 when it succeeded, with 1 when it failed, and with 2
when there is no such command. The last line says `finished`, with `"passed":true` or `"passed":false`
and with what it found. The same goes into a row of the table `ops_runs`. `autopilot`,
`preflight-rpc` and `contracts-build` write no such row.

| Command | What it does |
|---|---|
| `autopilot` | Launches Azara, then runs the regular jobs. The only command that never ends |
| `status` | Shows contracts, wallets, services, how many distributors have opened two epochs, the steps of the launch and the last runs |
| `retry-step <id>` | Lets the autopilot try a step again that needs attention |
| `gate-mainnet` | Checks everything that mainnet requires, once and now |
| `drift-check`, `recompute-audit` | Run one of the regular jobs, once and now. `drift-check` then compares every epoch, however old it is |
| `backup` | Writes a copy of the database |
| `restore <file\|latest>` | Replaces the database with a copy |
| `canary` | Practises the first payout of mainnet. Not in production, where only the autopilot does it |
| `acceptance <suite\|all> [ID …]` | Plays the scenarios of docs/12. With IDs it plays only those, which never counts as a run |
| `compare-engines <distributor> <epoch>` | Runs both engines over the ledger of an epoch, and compares them with the contract |
| `release-hold <distributor>` | Has a held period computed again |
| `notice "<text>"`, `notice --clear` | Shows a text on every page of the website, and takes it away. An open page shows it within a minute |
| `preflight-rpc`, `estimate-funding` | Measure the RPCs, and say how much ETH the Treasury needs |
| `database-setup` | Creates the roles and brings the tables up to date. `autopilot` does the same when it starts, so only the rehearsal needs it |
| `contracts-build`, `contracts-deploy`, `contracts-verify`, `distribute-gas` | Do by hand what the autopilot does on its own. `contracts-deploy` refuses mainnet |
| `rehearsal-reset`, `rehearsal-fund` | Empty the rehearsal, and give its Treasury what it asks for |

No other service can change the tables, so a new version begins with `ops`. The others wait for it,
and stop after five minutes.

## The autopilot

It works through the steps of `packages/protocol/src/launch.ts`: T1 to T8 in staging and in the
rehearsal, M1 to M6 in production. docs/15, section 5, says what each of them has to achieve. Each
step is a row in `launch_steps`, which `GET /v1/launch` and the page `/launch` show:

| State | Meaning |
|---|---|
| `pending` | Its turn has not come |
| `running` | At work |
| `waiting` | For time, for money, or for the next try after a problem. The message says which |
| `done` | Finished |
| `needs_agent` | It gave up. Nothing after it begins, and nothing is sent |

It may be killed at any moment. A new process goes on with the same step, and no contract or
transaction is made twice, because every transaction is stored under a name before it is sent.
Two autopilots never work at once: the second one waits for the first.

A step that fails is tried again after 1, 2, 4, 8 and then every 10 minutes:

| Step | Tries | Stops at once when |
|---|---|---|
| T1, M1, M2 | no limit | never |
| T2, M3 | 3. The wait for the gate and for the money, with which M3 begins, uses up none of them | an operator signs with another wallet than the factory would name. M3 also when nobody has taken the source code for 16 hours |
| T3 (part of M3) | 3 | the factory is not what was built |
| T4, M4 | 6 | an operator got gas for weeks within the last seven days, and has almost none left |
| T5 | no limit | never, and nothing waits for it |
| T6 | 3 | never |
| T7 | 5 | an epoch is held or rejected, or cancelled with the publisher's key although it was not late, a comparison with the chain finds a difference, or a distributor has not paid for 12 hours. The next try watches three new distributors for the whole time |
| T8 | no limit | never. It is `done` whether the gate has passed or not, and the gate is checked again every 10 minutes |
| M5 | 5 | the first epoch is rejected or pays out too little, or is cancelled with the publisher's key although it was not late, the website asks for a transaction that is no claim, or it computes another root. Also when the time for claims has run out in two distributors, or in one while the Treasury can't pay for another |
| M6 | 3 | never. The site stays open when one of its tests fails |

T7 and M5 happen in public, so they put up with what anybody can do. A proposal that was only late, or
that the attester stopped only because of money that arrived right before it (check A8), is replaced
and stops nothing. T7 waits for its successor, and its message says how many were replaced. Somebody
may pay in as well or claim for the recipients: the message of M5 then says how many payouts were
claimed through the website, and T7 pays contracts that refuse ETH, and makes test dollars again when
some were claimed.

The wallets of M5 have 30 days for their claims, and those of `canary` in staging three hours. When
that time runs out before everything is claimed, and too little is left for another epoch, another
distributor is created and gets the same amount once more. Production does that only once, with ETH
from the reserve for gas. When that is not enough, or when the time runs out a second time, M5 needs
an agent. Its message says how much ETH is missing, and whether the Treasury or the second
distributor needs it. Send it there, then run `retry-step M5`.

Production sends nothing before staging has passed the gate with the very same commit **and** the
Treasury holds the amount that `/launch` asks for. The page shows the address of that Treasury only once
the gate has passed. It is no secret, though: `deployments/4663.json` has it as well. Both environments ask each other every minute through `GET /v1/internal/launch`, signed with
`INTERNAL_HMAC_SECRET`.

`SOAK_SECONDS` shortens step T7, in the rehearsal only. The other environments refuse to start
with it.

## When a step needs attention

The alarm `LAUNCH_STOPPED` names the step and the reason. No transaction is sent in this state, so
there is no hurry. The same alarm comes again only after six hours, so after a new try look at the
state of the step and don't wait for an alarm.

1. Read the message of the step in `GET /v1/launch` of staging, which shows both environments, or run
   `status`. The log of `ops` has the whole error in the line with `"a step has given up"` and the
   fields `step` and `err`. After T6 or M6, the table `ops_runs` says which scenarios failed and why,
   in the newest row of the suite.
2. Find the cause, and decide where it is.

**The cause was outside of the code**: an RPC, the explorer or Railway was down, a variable was
wrong, or the Treasury ran out of ETH. Put that right, and deploy if a variable has changed. Then
tell the running autopilot, which sees it within a minute:

```
railway ssh --service ops --environment <environment> -- node /repo/services/ops/src/main.ts retry-step <id>
```

**The cause is in the code**: fix it, prove it with `acceptance all` in the rehearsal, make a new
release tag, and bring that commit to staging and production. For each of them,
`services/ops/scripts/set-environment.mjs <environment> --commit <sha>` sets the variables, which changes
nothing that runs yet. Then `railway up` deploys the services, `ops` first, and `vercel deploy --prod`
the website (docs/11). A new commit is a new release, and the autopilot starts these steps again by itself:

| Where | What a new release starts again |
|---|---|
| Staging, and the rehearsal | Every step, because the gate has to hold for this commit. Contracts that exist stay, so T1 to T5 take a minute. Once the launch of mainnet is over, only what is not done |
| Production without its factory | Every step |
| Production with its factory | Only what is not done, starting with the step that needed attention. It doesn't wait for the test network again |

**The contracts change**: repeat S3, S9, S10 and S11 of docs/15. If the Treasury has sent its first
transaction already, that address is used up, and the next factory needs another Treasury:

1. `node services/ops/scripts/create-wallets.mjs --environment <environment> --rotate-treasury` makes a
   new Treasury and leaves the operators alone, because every distributor that exists names them. It
   needs the backup in `.secrets/`. Once it has succeeded, the new addresses are in
   `.run/<environment>.wallets.txt`, where `set-environment.mjs` reads them. The Treasury before keeps
   its ETH, and its key is only in the old backup from then on, which stays under the name
   `<time>.<environment>.wallets.enc`. After the theft of an operator's key this is not enough. Then
   `--rotate` replaces all of the wallets, and docs/14, section 2, has its own order for the services.
2. Write the address of the factory before into `olderFactories` of the environment in
   `set-environment.mjs`, so that everything goes on serving its distributors.
3. Write the new addresses into `deployments/<chainId>.json` and into the table of the README in the
   root, as step S12 of docs/15 did. Whoever wonders whether a website is an imitation compares it with these.
4. For production, take `MAX_POOL` out of `owner.env` until step M3 is done. The gate refuses more than
   the table in docs/13, section 5, which also says which service has to be deployed first when a limit changes.
5. Set the variables again and deploy, beginning with `ops` of production. Staging tests a new version
   from the beginning only while the launch of mainnet is not over, and it finds that out when its `ops`
   starts. If that one was first, start it once more.
6. Play `acceptance pre-contract` in both environments, before anybody sends money.

Another `FACTORY_ADDRESS` is another launch, so every step starts again. Until the new factory
exists, the distributors of the one before are paid and claimed as always. Only their operators get no
gas in that time: the alarm `LOW_GAS` then names the wallets that need some.

Never change `launch_steps` or `outbox_txs` by hand. A row in `outbox_txs` that is gone can lead to
a second transaction.

## The mainnet gate

Nine items, checked together. An item that can't be checked has not passed.

| ID | Where the answer comes from |
|---|---|
| `suites` | The newest runs of the suites `chain`, `api`, `web` and `content` in staging, with this commit |
| `soak` | Step T7 in staging, with this commit |
| `rpc`, `assets`, `limits` | Production checks its own RPCs, tokens and limits every 10 minutes, and tells staging |
| `rehearsal`, `contracts`, `review`, `restore` | `reports/run-1/gate.json` |

`reports/run-1/gate.json` holds what was proved while the release was built. It names the commit of
the release, so it can only be written after that commit exists. That is why the autopilot reads it
from the branch `main` on GitHub, and why a release needs no new deployment when the file changes.
Every field is required, and no other field is allowed:

```json
{
  "tag": "run-1-rc1",
  "commit": "0123456789abcdef0123456789abcdef01234567",
  "rehearsal": {
    "runs": [
      { "finishedAt": "2026-12-23T10:00:00Z", "passed": true, "evidence": "https://github.com/quillexdev/azara/blob/main/reports/run-1/rehearsal-1.md" },
      { "finishedAt": "2026-12-23T11:00:00Z", "passed": true, "evidence": "https://github.com/quillexdev/azara/blob/main/reports/run-1/rehearsal-2.md" },
      { "finishedAt": "2026-12-23T12:00:00Z", "passed": true, "evidence": "https://github.com/quillexdev/azara/blob/main/reports/run-1/rehearsal-3.md" }
    ]
  },
  "contracts": {
    "slither": { "high": 0, "medium": 0 },
    "coverage": { "lines": 99.1, "statements": 98.7, "branches": 98.2, "functions": 99.5 },
    "mutations": { "planted": 29, "caught": 29 },
    "evidence": "https://github.com/quillexdev/azara/blob/main/reports/run-1/contracts.md"
  },
  "review": { "round": 3, "newFindings": 0, "evidence": "https://github.com/quillexdev/azara/blob/main/reports/run-1/review-3.md" },
  "restore": { "passed": true, "evidence": "https://github.com/quillexdev/azara/blob/main/reports/run-1/restore.md" }
}
```

| Field | Meaning, and what the gate wants |
|---|---|
| `tag` | The release tag, such as `run-1-rc1` |
| `commit` | The full hash of the release commit. The gate wants the commit that staging runs |
| `rehearsal.runs` | Every run of `acceptance all` with this commit, oldest first. The last three have to be passed |
| `contracts.slither` | Open findings of high and of medium severity. Both have to be 0 |
| `contracts.coverage` | Tested parts of `contracts/src` in percent. None may be below 98 |
| `contracts.mutations` | Errors that were planted into the contracts, and how many of them the tests caught. At least 15, and all of them |
| `review` | The last round of the review in S11. `newFindings` has to be 0 |
| `restore.passed` | Whether test F6 of docs/12 passed |
| `evidence` | A link to a page of this repository, which `/launch` shows next to the result |

The numbers and links above only show the format.

## The acceptance suites

`acceptance <suite>` plays the scenarios of docs/12 against the real services, database, chain and
website of its environment. Each scenario leaves one line in the log with its result, the reason
when it did not pass, its seconds, its transactions and its evidence. All of them together are the
`summary` of the row in `ops_runs`. A suite has passed when nothing in it has failed. A scenario
that can't show anything in this environment is skipped, and says why.

| Suite | Where | What it shows |
|---|---|---|
| `pre-contract` | Everywhere, before the contracts exist. The rehearsal practises it | PRE1 to PRE8: everything is ready, and only the money is missing |
| `chain` | Rehearsal, staging | C1 to C17 |
| `api` | Everywhere. Production only reads, and its limit is reached once | API1 to API11: every endpoint, what it refuses, and to whom |
| `web` | Everywhere. Production plays only W1 to W3, W8, W11, W15 and W16, and signs nothing but claims of the canary's own wallets | W1 to W18: the website as people use it, in a real browser, and compared with the chain |
| `content` | Everywhere | CONTENT1 to CONTENT6: every page and every link, what they say, and what they must not say |
| `contracts`, `engine` | Rehearsal | The tests of the contracts with the compiler of this image, and both engines against each other |
| `launch` | Rehearsal | F10: the whole launch from an empty environment, with an autopilot that is killed at 15 places |
| `faults` | Rehearsal | F1 to F9, and LARGE: an epoch with 500,000 transfers and 100,000 recipients |
| `all` | Rehearsal | `launch`, which contains `pre-contract`, `chain`, `api`, `web`, `content` and `canary`, then `contracts`, `engine` and `faults` |

- **Beside the autopilot.** `pre-contract` wants to find the autopilot at work, so it runs in the same
  container: `railway ssh --service ops --environment staging -- node /repo/services/ops/src/main.ts acceptance pre-contract`.
  `launch` and `all` start an autopilot of their own, and end at once while another one works.
- **`launch` and `all` empty the rehearsal**, and with it `ops_runs`. The row of `all` is written when it
  ends, and the next run removes it. Its last line in the log says the same, so save that one.
- **In staging** a suite hides every distributor of the test wallets when it ends, also when it has
  failed or was stopped. Whatever a killed run has left in the directory goes with the next run.
- **What a run needs.** The Treasury fills up every one of the 25 test wallets to what a whole run may
  need. They keep what is left, so the next run costs less.
- **What strangers write.** `content` leaves out what others have chosen: the name, the description and
  the website of a distributor, the name of a token, and where a foreign publisher keeps a ledger.
- **Pictures.** `web` leaves the page of every failure in `/tmp/azara-web`, and all pages and their
  states in four widths and both themes in `/tmp/azara-web/pages`. W16 only finds pages that scroll
  sideways, so somebody has to look at them. They are gone with the next run, and with the container,
  which ends together with the suite where `OPS_COMMAND` names it. So play it beside a command that goes
  on, as `pre-contract` above, and fetch them from there:
  `railway ssh --service ops --environment staging -- sh -c "tar -cz -C /tmp/azara-web . | base64" | base64 -d | tar -xz -C <folder>`.
- **Repetitions.** A flow of `web` that fails is played once more, and its evidence says
  `repeatedAfter` with the first reason.
- **Speed.** W18 counts the time that blocks a page in processor time. By the clock, a busy machine
  would cost every page up to 30 points. `byClock` in its evidence holds Lighthouse's own points.
- **On the workbench** everything runs on one machine, with the same commands. Without `--web` the
  scenarios that need a page fail. The website is built inside of the checkout, so two builds for the
  same commit at the same time break each other:

```
node services/ops/scripts/stack.mjs [--web] -- node services/ops/src/main.ts acceptance chain
node services/ops/scripts/stack.mjs --empty --web -- node services/ops/src/main.ts acceptance all
node services/ops/scripts/stack.mjs --staging -- <command>
```

`TMPDIR` moves the pictures into a folder of your own, for example `/tmp/w/azara-web`:

```
node services/workbench/call.mjs --on workbench-web --detach --timeout 3600 \
  "mkdir -p /tmp/w && TMPDIR=/tmp/w node services/ops/scripts/stack.mjs --web -- node services/ops/src/main.ts acceptance web"
node services/workbench/call.mjs --on workbench-web get tmp/w/azara-web .run/web
```

A new suite is an object with its environments, its variables and a function, and a line in
`src/commands/acceptance.ts`. `runScenarios` plays its scenarios, all of them at the same time except
for those that have to be `isAlone`.

## Regular jobs

They run inside of the autopilot from its first minute, and a job that fails never stops another
one. `drift-check`, `recompute-audit` and `backup` leave a row in `ops_runs`, which also says when
they are due again after a restart.

| Job | How often | What it does | Alarm |
|---|---|---|---|
| `gas-watch` | 5 minutes | Fills up an operator that has gas for less than 7 days, up to 25 days, at the lowest price of the last three hours. Within a week, an operator gets gas for 30 days at most. Begins after T4 or M4. While a factory is being replaced, it only raises the alarm until then | `LOW_GAS` with the cause and the address, and with the amount when the Treasury needs it. docs/14, section 4, says what to do |
| Services | 5 minutes | Looks whether `api`, `indexer`, `publisher` and `attester` still give a sign of life | `TASK_FAILING` after 15 minutes of silence |
| `drift-check` | 1 hour | Compares the database with the contracts: every distributor, every epoch that is not over or ended in the last two days, and up to 1,000 older ones, which take turns. `summary.epochsCompared` says how many epochs that were | `DRIFT` |
| `recompute-audit` | 1 day | Downloads up to five random ledgers, computes them again, and compares them with the contracts. `/status` adds up `summary.checks` and `summary.matches` | `RECOMPUTE_MISMATCH` |
| `backup` | 1 day | Writes a copy of the database | `BACKUP_FAILED` |
| Funding | 1 hour | Computes the amount for the Treasury again, until the first money arrives | |
| Gate | 10 minutes | Checks the gate again, until mainnet has its contracts | |
| Peer | 1 minute | Asks the other environment | |

A task that keeps failing raises `TASK_FAILING`.

## Copies of the database

`backup` writes `azara-<time>.dump` with `pg_dump` into `/backups`, which has to be the volume of
`ops`. `BACKUP_DIR` names another folder, and the rehearsal uses a temporary one. A copy counts only
after `pg_restore` has read it back from its first to its last byte. The newest seven stay, or
fewer when the volume is full.

`restore latest` brings the newest copy back, `restore azara-20260102T030405Z.dump` a certain one:

1. Set `OPS_COMMAND` to `restore latest`, and deploy `ops`. It must not run beside the autopilot,
   because it ends every program that uses the database.
2. It reads the whole copy before it touches anything. Then it locks the services out, empties the
   database, puts the copy in its place in one transaction, applies newer migrations, and lets the
   services in again. The services start again on their own and read from the chain what the copy
   doesn't know.
3. When its last line says `finished` with `"passed":true`, set `OPS_COMMAND` back to `autopilot` and
   deploy again. Then run `drift-check`: it has to find no difference once the indexer has caught up.

The copy doesn't know what Azara has sent since it was made. For a day, `UNEXPECTED_CANCELLATION` can
therefore name epochs that Azara cancelled itself in that time. The logs of `publisher` and
`attester` show which ones.

A failure in the middle leaves an empty database, and the services wait until it has tables. Run
`restore` again. A new database server needs nothing before that, because it also creates the roles.

docs/14, section 3, wants this practised on staging every month.
