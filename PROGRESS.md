# Progress

Read this first in a new session, then continue from the first step below that
is not done. The rules are in [`AGENTS.md`](AGENTS.md), and the steps and their
gates in [`docs/15-BUILD-PLAN.md`](docs/15-BUILD-PLAN.md).

## Now

- **Active step:** S0, Foundation
- **Next action:** push the workspace files, deploy the `workbench` service, then
  close the S0 and S1 gates

## Steps

| Step | State | Evidence |
|---|---|---|
| S0 Foundation | in progress | [Repository](https://github.com/quillexdev/azara) is public. Railway project and three Vercel projects exist |
| S1 Workbench | in progress | |
| S2 Protocol | not started | |
| S3 Contracts | not started | |
| S4 Second engine | not started | |
| S5 Database and indexer | not started | |
| S6 Publisher and attester | not started | |
| S7 API | not started | |
| S8 Web app | not started | |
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
| Railway environment `staging` | `8277c27c-5be8-4dbc-b050-4f4ee5295e72` |
| Railway environment `rehearsal` | `50914331-8239-4a1e-8561-adbb99ea86da` |
| Vercel project `azara` | `prj_8uwWru8jebHnyE4UpU1CyQsea47e` |
| Vercel project `azara-staging` | `prj_tCMFMZUyMkyRLGRjNhxEARDYXAcB` |
| Vercel project `azara-rehearsal` | `prj_uHv9HqkQP1DcJHT9Cyu0MTpyoTkF` |

Running cloud jobs: none.

## Facts a new session needs

- The Railway workspace is on the Hobby plan: 8 vCPU and 8 GB per replica, 5 GB
  per volume, 40 minute builds, one new environment or volume every 30 seconds.
  See D-21 and D-22 in [`docs/16-DECISIONS.md`](docs/16-DECISIONS.md).
- Commits use GitHub's no-reply address, set in this repository's own git config.
- Nothing is built or tested on the development computer. Push, then run
  `node services/workbench/call.mjs "<command>" ["<command>" ...]`. Commands
  given together run at the same time. Full output is kept in `.run/workbench/`.

## Failed attempts

- `railway usage` gave no answer within 40 seconds. It was started again as a
  background job with a longer limit.
