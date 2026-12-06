# Contributing to BeeHub

`main` deploys automatically once CI passes on it (`.github/workflows/deploy.yml`), so `main` has to stay green. Every change lands through a pull request that was tested against the latest `main`.

Read [AGENTS.md](AGENTS.md) first: this project runs Next.js 16, whose APIs and conventions differ from older versions. The guides are in `node_modules/next/dist/docs/`.

## Setup

**Requirements:** Node.js 22+ and PostgreSQL 16+.

```bash
cp .env.example .env            # adjust DATABASE_URL if needed
npm install                     # also generates the Prisma client
npm run db:migrate              # apply migrations
npm run db:seed                 # optional: demo data
npm run dev                     # http://localhost:3000
npm run worker                  # second terminal: background jobs
```

Environment variables are described in the [README](README.md#environment-variables) and in `.env.example`.

## Test databases

Tests run against a real Postgres. Create two databases once, owned by the app user:

```sql
CREATE DATABASE collab_hub_test OWNER hub;
CREATE DATABASE collab_hub_e2e OWNER hub;
```

The test runners apply migrations themselves.

| Command | What it runs | Database |
| --- | --- | --- |
| `npm test` | Unit and integration tests (vitest) | `.env.test` (`collab_hub_test`), overridden by `TEST_DATABASE_URL` |
| `npm run test:coverage` | The same, with the coverage thresholds CI enforces | same |
| `npm run test:e2e` | Playwright against the standalone production build | `E2E_DATABASE_URL` (`collab_hub_e2e`) |
| `npm run test:smoke` | Playwright smoke test against a running production image at `SMOKE_BASE_URL` (CI job `Production image smoke`) | none (the image's own) |
| `npm run typecheck` / `npm run lint` | TypeScript and ESLint | none |

To use another server or port without editing `.env.test`:

```bash
TEST_DATABASE_URL=postgresql://hub:hub@localhost:5434/my_test_db npm test
```

More detail (job draining, the email outbox, e2e signup) is in the [README](README.md#testing).

## Code conventions

- Domain logic and authorization live in services under `src/server`. Pages, server actions (`src/app/actions`) and route handlers are thin adapters: read the session, validate with the shared Zod schemas, call a service.
- Mutations keep the existing safeguards: `assertSameOrigin`, rate limits, the audit log for sensitive actions, the job queue for side effects (notifications, emails, fan-out), `redactPeople` for anything logged, and the 2FA step-up for staff tools.
- A new authorization surface needs a row in [docs/security/authz-matrix.md](docs/security/authz-matrix.md) and a probe; then regenerate `tests/authz/matrix.ts` with `npx tsx tests/authz/generate-matrix.ts` (never edit it by hand).
- A new model or `User` field must be classified in the account export policy (`tests/unit/account-export-policy.test.ts` fails otherwise).
- A new environment variable goes in `.env.example` and the README; a production secret also goes in the start-up validation in `src/server/env.ts` / `src/server/env-secrets.ts` and in [docs/PRODUCTION.md](docs/PRODUCTION.md).

## Migrations

Migrations are hand-written SQL in `prisma/migrations/<timestamp>_<name>/migration.sql`.

- **Never edit a migration that is already on `main`.** It has been applied to databases that will not run it again. Fix forward with a new migration.
- **Name folders `<14-digit timestamp>_<snake_case_name>`** (for example `20261205866000_profile_search_vector`), sorting after every folder on `main`, so migrations apply in the intended order. Parallel branches should pick distinct timestamps; when two branches collide, the one that merges second renames its folder (it has not reached `main` yet).
- **Migrations are forward-only and run before the new image takes traffic**, while the previous image is still serving ([docs/deploy.md](docs/deploy.md#rollback)). Every migration must therefore keep the previous release working.

### Expand and contract

Change the schema in steps, each shipped as its own release:

1. **Expand.** Add what the new code needs without breaking the old code: new tables, nullable columns or columns with a default, new indexes. Backfill data in the same or a later migration, or in a job.
2. **Migrate the code.** Ship code that writes to both the old and the new shape (when needed) and reads from the new one.
3. **Contract.** Once no running release uses the old shape, remove it in a later migration.

Statements that break the running release when shipped in the same deploy as the code change:

- `DROP TABLE`, `DROP COLUMN`, or `RENAME` of a table or column (the old image still queries it);
- `ALTER COLUMN ... SET NOT NULL` or a new `NOT NULL` column without a default (the old image does not write it);
- changing a column type in a way the old code cannot read or write.

Prefer `CREATE INDEX CONCURRENTLY` on large tables: a plain `CREATE INDEX` blocks writes to the table while it builds. Postgres refuses `CONCURRENTLY` inside a transaction block, and a migration file with several statements runs as one, so give such an index a migration of its own with that single statement.

## Pull requests

1. Branch from `main` and keep the change focused on one issue.
2. Fill in the [pull request template](.github/pull_request_template.md): summary, `Closes #<issue>`, checklist, deferrals, operator steps.
3. Run `npm run typecheck`, `npm run lint` and the tests that touch your change before pushing.
4. Update `main` into your branch with a merge (`git merge origin/main`). Do not force-push a branch under review.
5. A code owner ([.github/CODEOWNERS](.github/CODEOWNERS)) reviews the change. Once approved and green, it is added to the merge queue, which merges it.

### Checklist

- [ ] Tests cover the new behaviour.
- [ ] Authorization is enforced in the service; the authz matrix is updated for a new surface.
- [ ] Migrations are new, correctly named and backward compatible.
- [ ] Docs and `.env.example` are updated.
- [ ] No secrets or real personal data are committed. Gitleaks scans every push; a finding on an obviously fake test value is silenced by adding its exact fingerprint to `.gitleaksignore` (never a path or a regex).

## Required checks

These checks must pass before a pull request can merge. They are the names to select as required status checks in branch protection, and they run on `pull_request` and on `merge_group` (the merge queue):

| Check name | Workflow | What it gates |
| --- | --- | --- |
| `test` | CI (`.github/workflows/ci.yml`) | Typecheck, lint, unit and integration tests with coverage thresholds, production build, e2e suite |
| `Worker and migrate images` | CI | The `worker` and `migrate` Docker images build, the migrate image applies every migration to a throwaway Postgres, and the worker starts, reports healthy and stops cleanly |
| `Production image smoke` | CI | The `runner` (web) image builds, starts in production mode against a Postgres migrated by the `migrate` image, reports ready with the commit as its version, and passes the Playwright smoke spec (`tests/smoke`: home, signup, login, `/api/health`) without logging an error. Added by #221: select it once that job has reported on `main` |
| `Deploy blueprint (VPS)` | CI | The production compose file renders, the Caddyfile validates and the deploy scripts pass shellcheck |
| `Migration guard` | CI | No destructive change in a new migration and no edit to a migration already on `main`. Added by #202: select it once that job has reported on `main` |
| `npm audit (high/critical gate)` | Security (`.github/workflows/security.yml`) | High and critical npm advisories outside the allowlist |
| `CodeQL (javascript-typescript)` | Security | Code scanning of the application |
| `CodeQL (actions)` | Security | Code scanning of the workflows |
| `Secret scan (gitleaks)` | Security | Secrets in the pushed commits. Runs on the pull request; skipped by its condition in the merge queue (gitleaks-action does not support `merge_group`), which GitHub counts as passing |

Not required, on purpose:

- **`Dependency review`**: leave it out until the dependency graph is enabled in the repository settings; until then it always fails. Once the graph is on, add it to the required checks (it runs on pull requests only and is skipped, so passing, in the merge queue).
- **`Docker image scan (Trivy)`**: report-only (`exit-code: "0"`) until its first findings are triaged, so it cannot fail. Make it required when it starts blocking.
- **Scheduled and nightly jobs** (the weekly security run and any nightly workflow): they do not run on pull requests or in the merge queue, so they cannot be required checks. Failures there are triaged as issues.
- `SBOM` runs only on releases and manual runs.

Keep the job names above stable: renaming a job (its `name:`, or the job id when it has no name) changes its check name, and branch protection then waits for a check that never reports. A new workflow whose jobs should be required needs a `merge_group:` trigger, or the merge queue will wait for it forever.

## Branch protection and the merge queue

Repository settings are changed by the owner, not by pull requests. The intended configuration for `main`:

- Require a pull request before merging, with one approving review and review from Code Owners.
- Require the status checks listed in [Required checks](#required-checks) to pass.
- Require merge queue (or, without a queue, "Require branches to be up to date before merging"), so each pull request is tested against the latest `main` plus the pull requests queued ahead of it.
- Block force pushes and deletion of `main`.

Deploys then run only for commits that passed CI on `main` after leaving the queue.
