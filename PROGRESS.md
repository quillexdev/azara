# Progress

Read this first in a new session, then continue from the first step below that
is not done. The rules are in [`AGENTS.md`](AGENTS.md), and the steps and their
gates in [`docs/15-BUILD-PLAN.md`](docs/15-BUILD-PLAN.md).

## Now

- **Active step:** S8, the pages of the web app. S0 to S7 have passed their gates
- **Rehearsal:** contracts deployed. All services run at `3106f36`. Passed there: `acceptance`
  `chain` and `api`, and the faults F1, F3, F4 and F5. F6 to F9 are being played.
  F8 failed because its test money was below the amount that is worth an alarm, repaired in
  `34f11bc`. `engine` and `contracts` passed at `e9c81e0`. F2 needs the website
- **Next action:** when the pages are there, deploy the newest commit and the website to
  `azara-rehearsal` and play `acceptance web`, `content`, `pre-contract`, F2, F10, LARGE and
  `launch`. Then S9
- **In parallel**, all on this branch, each in a folder of its own:
  1. Workflow `wf_b85c0161-1ed`: the acceptance suites in `services/ops` are being finished.
     API, texts, the base of the web app and the autopilot are done
  2. Workflow `wf_ad7c660d-07d`: the pages of the web app, the browser suite, then two visual
     reviews and a look at the speed
  3. Workflow `wf_205ef764-225`: first round of S11 for everything except the pages. Four
     readers write the matrix into `.run/trace/`, one attacks the contracts, two verify
- The review of the engine services (`wf_5a59441e-728`) has ended. Everything it found is
  repaired, see D-65 to D-75, except one point about the page of a distributor: splitters of
  strangers have to be listed apart from the issuer's own. The API already sorts them

## Steps

| Step | State | Evidence |
|---|---|---|
| S0 Foundation | done | [S0](reports/run-1/S0.md) |
| S1 Workbench | done, Rattle not possible on this plan | [S1](reports/run-1/S1.md) |
| S2 Protocol | done | [S2](reports/run-1/S2.md) |
| S3 Contracts | done | [S3](reports/run-1/S3.md) |
| S4 Second engine | done, Rust | [S4](reports/run-1/S4.md), release [`engine-v1`](https://github.com/quillexdev/azara/releases/tag/engine-v1) |
| S5 Database and indexer | done | [S5](reports/run-1/S5.md) |
| S6 Publisher and attester | done | [S6](reports/run-1/S6.md) |
| S7 API | done | [S7](reports/run-1/S7.md) |
| S8 Web app | in progress | |
| S9 Full rehearsal | not started | |
| S10 Faults and load | not started | |
| S11 Full review | not started | |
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
| Railway service `ops` | `1995299d-ad77-463c-87f5-c4b7e6276dd7`, in staging volume `1949e1e1-6116-40e9-b870-8940fbaafe89` at `/backups` |
| Railway API of staging | `api-staging-806b6c11.up.railway.app`, nothing deployed yet |
| Vercel project `azara` | `prj_8uwWru8jebHnyE4UpU1CyQsea47e`, `azara-psi.vercel.app` |
| Vercel project `azara-staging` | `prj_tCMFMZUyMkyRLGRjNhxEARDYXAcB` |
| Vercel project `azara-rehearsal` | `prj_uHv9HqkQP1DcJHT9Cyu0MTpyoTkF` |

Running cloud jobs: none. Stop both workbenches when they are idle for more than an hour.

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
- The wallets of rehearsal exist. Backups are in `.secrets/`, addresses in
  `.run/rehearsal.wallets.txt`.

## Failed attempts

- Railway refuses project tokens for the login of its CLI, so `ops` can't restart services
  through Railway's API. It controls them through the database instead. See D-47.
- `railway usage` gave no answer within 40 seconds. A background job with a longer
  limit returned the numbers.
- The first RPC measurement sent bursts and was answered with status 429. Every
  client now paces its requests.
- The first 10,000 random ledgers came from overlapping seeds. The comparison was
  repeated with mixed seeds.
