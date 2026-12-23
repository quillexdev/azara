# Progress

Read this first in a new session, then continue from the first step below that
is not done. The rules are in [`AGENTS.md`](AGENTS.md), and the steps and their
gates in [`docs/15-BUILD-PLAN.md`](docs/15-BUILD-PLAN.md).

## Now

- **Active step:** S8, the pages of the web app. S0 to S7 have passed their gates. S3 passed
  again on 2026-12-23, because the contracts changed after a review (D-91 to D-93)
- **Rehearsal:** made anew at `909ee72` with the changed contracts. Passed there on 2026-12-23:
  `acceptance chain`, `web` (all 18 flows, Lighthouse included), `content` and `canary`. A complete
  `acceptance all` runs there since 03:32 UTC, for practice. The three that count for S9 are
  played on the release commit
- **Next action:** take over the results of the two workflows below, finish the points about pages,
  check everything at the newest commit, tag a release candidate and play S9 on it
- **In parallel**, all on this branch, each in a folder of its own:
  1. Workflow `wf_ad7c660d-07d`: the pages of the web app, the browser suite, then two visual
     reviews and a look at the speed
  2. Workflow `wf_c2b55510-eed`: second round of S11 without the pages, as a comparison of the
     documents with the code. Its matrices lie in `.run/trace2/` and become `reports/run-1/TRACE.md`
- **First round of S11 has ended** (`wf_205ef764-225`): 964 statements of docs 02 to 07 and 10 to
  14 compared with the code, the contracts attacked, everything found checked by two others.
  The repairs are D-78 to D-102. Docs 01, 08 and 09 follow when the pages are finished
- **A first try of the second round** (`wf_4d421683-c8e`) ended early: the safety filter of the
  model stopped the two reviewers whose task was to attack. What they had proven until then is
  repaired in `76f8dd8` (D-104). Don't start such a task again. Reviews compare and check instead
- **Left about pages:** a place on `/manage` to hand in the file of rules that Azara doesn't know,
  what a minimum payout means for a holder, and a word about liquidity pools at the exclusions
- **No secret was found** in 20.6 MB of git objects, the working folder, the logs of all services
  and the records of this run (`.run/secret-scan.mjs`, not in the repository)

## Steps

| Step | State | Evidence |
|---|---|---|
| S0 Foundation | done | [S0](reports/run-1/S0.md) |
| S1 Workbench | done, Rattle not possible on this plan | [S1](reports/run-1/S1.md) |
| S2 Protocol | done | [S2](reports/run-1/S2.md) |
| S3 Contracts | done, again at `28d67ea` | [S3](reports/run-1/S3.md) |
| S4 Second engine | done, Rust | [S4](reports/run-1/S4.md), release [`engine-v1`](https://github.com/quillexdev/azara/releases/tag/engine-v1) |
| S5 Database and indexer | done | [S5](reports/run-1/S5.md) |
| S6 Publisher and attester | done | [S6](reports/run-1/S6.md) |
| S7 API | done | [S7](reports/run-1/S7.md) |
| S8 Web app | in progress | |
| S9 Full rehearsal | practice runs, see above | |
| S10 Faults and load | F1 to F9 and LARGE passed, F10 open | |
| S11 Full review | first round done and repaired, second one runs | |
| S12 Staging and production | not started | |
| S13 Close | not started | |

## Cloud resources

| Resource | ID |
|---|---|
| GitHub repository | `quillexdev/azara` |
| Railway project `azara` | `bb363dd4-5def-4a7f-846c-6efbbb98dbf5` |
| Railway environment `production` | `c2aa64be-a695-4599-b6f9-bd6a80065a9c` |
| Railway environment `staging` | `8277c27c-5be8-4dbc-b050-4f4ee5295e72` |
| Railway environment `rehearsal` | `50914331-8239-4a1e-8561-adbb99ea86da` |
| Railway service `Postgres`, in all three | `b3aec51e-d29f-48d6-b903-f22a94792a53` |
| Railway service `workbench`, in rehearsal | `0e2acc5c-f627-4268-90ae-890b60ebb705`, volume `7df137d7-77d9-476c-9263-736cd901260c` at `/data` |
| Railway service `workbench-web`, in rehearsal | `da2dee20-7855-4a97-977d-31c2e5bda5c6`, a second workbench for the website, without a volume |
| Railway service `chain`, in rehearsal | `cc3a5562-84bf-425d-98cd-1f67b23b39ea`, volume `fc49790b-5c60-492d-8042-923c415200b2` at `/data`, `chain-rehearsal.up.railway.app` |
| Railway service `api` | `14f10c17-018d-4a61-a420-de191e9438f7`, in rehearsal `api-rehearsal-6e162f0a.up.railway.app` |
| Railway service `indexer` | `2c1785d9-5291-476b-8b9a-ca86f797620f` |
| Railway service `publisher` | `f6b43d8c-e207-479a-85d1-2289b65fe226`, two replicas in rehearsal (D-48) |
| Railway service `attester` | `bd46350a-76ac-4281-af42-8c9b55379bb9` |
| Railway service `ops` | `1995299d-ad77-463c-87f5-c4b7e6276dd7`, in staging volume `1949e1e1-6116-40e9-b870-8940fbaafe89` at `/backups`, in production another one |
| Railway API of staging and production | `api-staging-806b6c11.up.railway.app` and `api-production-51ccb0df.up.railway.app`. All variables are set, nothing is deployed yet |
| Vercel project `azara` | `prj_8uwWru8jebHnyE4UpU1CyQsea47e`, `azara-psi.vercel.app` |
| Vercel project `azara-staging` | `prj_tCMFMZUyMkyRLGRjNhxEARDYXAcB` |
| Vercel project `azara-rehearsal` | `prj_uHv9HqkQP1DcJHT9Cyu0MTpyoTkF` |

Running cloud jobs: `acceptance all` on the service `ops` of the rehearsal, and the jobs of the two
workflows on both workbenches. `workbench-web` moved to another host at 03:49 UTC. Stop both
workbenches when they are idle for more than an hour.

## Facts a new session needs

- The Railway workspace is on the Hobby plan: 8 vCPU and 8 GB per replica, 5 GB
  per volume, 40 minute builds, one new environment or volume every 30 seconds.
  See D-21 and D-22 in [`docs/16-DECISIONS.md`](docs/16-DECISIONS.md).
- Commits use GitHub's no-reply address, set in this repository's own git config.
- Nothing is built or tested on the development computer. Push, then run
  `node services/workbench/call.mjs "<command>" ["<command>" ...]`. Commands
  given together run at the same time. Full output is kept in `.run/workbench/`. With
  `--on workbench-web` it uses the machine for builds and browsers.
- To change the workbench itself, copy `services/workbench/run.mjs` and its
  `Dockerfile` into an empty folder with the same layout and deploy that folder with
  `railway up <folder> --path-as-root --service workbench --environment rehearsal`.
- In Git Bash, put `MSYS_NO_PATHCONV=1` before a command with an argument like `/data`.
- Staging and rehearsal are copies of the environment production. A new service has to be
  created in production first. An `environmentPatchCommit` through `railway api` then adds
  it to the others. `services/ops/scripts/set-environment.mjs` does both.
- Services are deployed from a clean export of a commit, never from this folder:
  `git archive <sha> | tar -x -C <empty folder>`, then
  `railway up <folder> --path-as-root --project … --environment … --service … --detach`.
- No dependency may be younger than three days. pnpm enforces it.
- To prepare an environment: `set-environment.mjs <env>` creates its services and stops,
  `create-wallets.mjs --environment <env> > .run/<env>.wallets.txt` makes the wallets, and
  running `set-environment.mjs <env> [--commit <sha>]` again sets every variable on Railway
  and Vercel. Do this before each deployment, because it also sets `APP_COMMIT`.
- `ops` runs the command in its variable `OPS_COMMAND` once and stops. In rehearsal: set
  that variable, then `railway up` or `railway redeploy`, and read the log. The script
  `.run/ops.sh rehearsal <command>` does all of it, but is not in the repository.
- The wallets of all three environments exist since 2026-12-23. Backups are in `.secrets/`,
  addresses in `.run/<environment>.wallets.txt` and, for staging and production, in
  `deployments/`. Never create them again: the factory addresses follow from them.
- Only `ops` migrates the database, so it is deployed first, with `OPS_COMMAND=database-setup`
  (D-79). The variable `MIGRATOR_DATABASE_URL` and the pre-deploy command that `api` had before
  that are removed by hand in rehearsal and staging. Production never had them.
- The owner's `owner.env` does not exist, so production uses the public RPC servers, and no alarm
  reaches a person. `docs/00-OVERVIEW.md` says what belongs into it.

## Failed attempts

- Railway refuses project tokens for the login of its CLI, so `ops` can't restart services
  through Railway's API. It controls them through the database instead. See D-47.
- `railway usage` gave no answer within 40 seconds. A background job with a longer
  limit returned the numbers.
- The first RPC measurement sent bursts and was answered with status 429. Every
  client now paces its requests.
- The first 10,000 random ledgers came from overlapping seeds. The comparison was
  repeated with mixed seeds.
