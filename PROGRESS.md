# Progress

Read this first in a new session, then continue from the first step below that
is not done. The rules are in [`AGENTS.md`](AGENTS.md), and the steps and their
gates in [`docs/15-BUILD-PLAN.md`](docs/15-BUILD-PLAN.md).

## Now

- **Active steps:** S8, the pages of the web app, and S11, the review. S0 to S7 have passed their
  gates. S3 passed again on 2026-12-23, because the contracts changed after a review (D-91 to D-93)
- **Rehearsal:** made anew at `909ee72` with the changed contracts. A complete `acceptance all` passed
  there on 2026-12-23 in 48 minutes, for practice: every suite, F1 to F10, LARGE, W1 to W18 and the
  canary. The three that count for S9 are played on the release commit
- **First round of S11 has ended.** The repairs are D-78 to D-102
- **Second round of S11 has ended for everything but the pages.** Docs 02 to 07 and 10 to 14 are
  compared statement by statement in `.run/trace2/`, which becomes `reports/run-1/TRACE.md`. What was
  wrong in packages, documents and scripts is repaired up to `ed8b9a3` (D-103 to D-114)
- **The pages** were read in four widths and both themes and compared with docs 01, 08 and 09. Repaired
  so far, up to `1c3c057`: addresses with their checksum (D-115), notices on open pages (D-116), the
  weight of `/claim`, and texts. In `ead4f6f`: what the drawing says about its leaves (D-118)
- **The publisher, the autopilot and the attester** are repaired: `7105972`, `e0e0b4b` (D-117), `e12a64f`
  (D-119) and `239e1be` (D-120). After that types, lint, 198 unit tests and 147 live tests of the
  autopilot, 67 live tests of the publisher and 79 of the attester
- **The indexer** is repaired in `1fb1a9b` (D-121). Its own tests and those of `packages/chain` passed. The live
  tests of the publisher, the attester and the API against that commit were interrupted and have to be played
- **Stopped on 2026-12-31: the project `azara` on Railway can't be reached.** It was made with the login
  `quillexdev@gmail.com`, and the Railway CLI of this computer is now logged in to another account of the owner,
  which doesn't see the project. `api-rehearsal-6e162f0a.up.railway.app` and `chain-rehearsal.up.railway.app` answer
  404 "Application not found", so whether the project still runs, or still exists, can only be seen after
  `railway login` with the first account. Nothing can be tested before that
- **The repairs of the pages** (payees, funding, claiming, look, moves) were interrupted on 2026-12-23. Their last
  states are merged in the branch [`pages-repairs`](https://github.com/quillexdev/azara/tree/pages-repairs), and in
  the local branches `repairs/<group>` one by one. A preview build on Vercel on 2026-12-31 has passed its type check of
  the website, and every page is within its weight (`/claim` 179,613 of 180,000 bytes, so there is no room left). Six
  pages were looked at without an API at 360 px. **Nothing else is tested.** Before it goes to `main`: types of the
  services, lint, unit tests, live tests of the API, all flows in the browser, and the pictures in four widths and two
  themes. Only `moves` had finished its work, and no second engineer has checked any of the five to the end
- **Next action:** log in to Railway, start both workbenches, play the tests named above, merge `pages-repairs`,
  then a third and complete round of the review (`.run/round3.js`), and more until one finds nothing new. Then
  check everything at the newest commit, write `S8.md` and `S11.md`, tag a release candidate and play S9 on it
- Code that isn't pushed is tried on the workbench with `.run/repairs/try2.sh` (not in the repository)
- **No secret was found** on 2026-12-23 at `1c3c057` in the git objects, the working folder, the logs of
  all services and the records of this run (`.run/secret-scan.mjs`, not in the repository)
- **Not allowed without the owner:** the settings of this computer refuse `railway up` and
  `vercel --prod` to an agent that works by itself. Everything before S9 needs neither. S9 on the
  release commit and S12 need both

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
| S10 Faults and load | F1 to F10 and LARGE passed in practice, see above | |
| S11 Full review | first round done and repaired, second one done except for the pages | |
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

Running cloud jobs: none that is known. On 2026-12-23 both workbenches were still running. Stop them when
they are idle for more than an hour.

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
