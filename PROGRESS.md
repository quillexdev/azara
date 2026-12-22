# Progress

Read this first in a new session, then continue from the first step below that
is not done. The rules are in [`AGENTS.md`](AGENTS.md), and the steps and their
gates in [`docs/15-BUILD-PLAN.md`](docs/15-BUILD-PLAN.md).

## Now

- **Active step:** S5 and S6. Written and green: `packages/db`, `packages/chain`,
  `services/_shared`, `services/indexer`, `services/publisher`, `services/attester`
- **Next action:** set up the services of `rehearsal` on Railway, deploy the contracts
  there with `ops contracts-deploy`, and pass the gates of S5 and S6
- **In parallel:** a workflow with helper agents writes `services/api`, the base of
  `apps/web`, the website texts and `services/ops`, one folder each, on this branch. A
  second one follows for the pages, the web suite and the visual review

## Steps

| Step | State | Evidence |
|---|---|---|
| S0 Foundation | done | [S0](reports/run-1/S0.md) |
| S1 Workbench | done, Rattle not possible on this plan | [S1](reports/run-1/S1.md) |
| S2 Protocol | done | [S2](reports/run-1/S2.md) |
| S3 Contracts | done | [S3](reports/run-1/S3.md) |
| S4 Second engine | done, Rust | [S4](reports/run-1/S4.md), release [`engine-v1`](https://github.com/quillexdev/azara/releases/tag/engine-v1) |
| S5 Database and indexer | in progress | |
| S6 Publisher and attester | code done, gate open | live tests of both at `c6e83a1` |
| S7 API | in progress | |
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
| Railway service `chain`, in rehearsal | `cc3a5562-84bf-425d-98cd-1f67b23b39ea`, volume `fc49790b-5c60-492d-8042-923c415200b2` at `/data`, `chain-rehearsal.up.railway.app` |
| Railway service `indexer` | `2c1785d9-5291-476b-8b9a-ca86f797620f`, not deployed yet |
| Vercel project `azara` | `prj_8uwWru8jebHnyE4UpU1CyQsea47e`, `azara-psi.vercel.app` |
| Vercel project `azara-staging` | `prj_tCMFMZUyMkyRLGRjNhxEARDYXAcB` |
| Vercel project `azara-rehearsal` | `prj_uHv9HqkQP1DcJHT9Cyu0MTpyoTkF` |

Running cloud jobs: none. Stop the workbench when it is idle for more than an hour.

## Facts a new session needs

- The Railway workspace is on the Hobby plan: 8 vCPU and 8 GB per replica, 5 GB
  per volume, 40 minute builds, one new environment or volume every 30 seconds.
  See D-21 and D-22 in [`docs/16-DECISIONS.md`](docs/16-DECISIONS.md).
- Commits use GitHub's no-reply address, set in this repository's own git config.
- Nothing is built or tested on the development computer. Push, then run
  `node services/workbench/call.mjs "<command>" ["<command>" ...]`. Commands
  given together run at the same time. Full output is kept in `.run/workbench/`.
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
- The three Postgres services were cloned from one another. Give each its own
  password before staging and production hold data.

## Failed attempts

- `railway usage` gave no answer within 40 seconds. A background job with a longer
  limit returned the numbers.
- The first RPC measurement sent bursts and was answered with status 429. Every
  client now paces its requests.
- The first 10,000 random ledgers came from overlapping seeds. The comparison was
  repeated with mixed seeds.
