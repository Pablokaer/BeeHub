## Summary

<!-- What changes and why, in a few sentences. -->

Closes #

## Checklist

- [ ] Every checkbox of the linked issue is done, or the deferral is explained below.
- [ ] Tests cover the new behaviour (unit, integration against Postgres, e2e where it is user-facing).
- [ ] `npm run typecheck` and `npm run lint` pass locally.
- [ ] Authorization is checked in the service (`src/server`), not only in the UI. A new surface has a row in `docs/security/authz-matrix.md`, a probe, and a regenerated `tests/authz/matrix.ts` (`npx tsx tests/authz/generate-matrix.ts`).
- [ ] Mutating actions keep the existing patterns: `assertSameOrigin`, rate limits, the audit log, the job queue for side effects, `redactPeople` for logs.
- [ ] A new model or `User` field is classified in the account export policy test.
- [ ] Migrations are new folders (never an edit of one already on `main`) and backward compatible with the running image (expand/contract, see `CONTRIBUTING.md`).
- [ ] Docs are updated: README, `docs/PRODUCTION.md`, `docs/deploy.md`, `.env.example` for a new variable, and the env validation in `src/server/env*.ts` for a new production secret.
- [ ] No secrets, `.env` files or real personal data are committed.

## Deferrals

<!-- Anything from the issue not done here, and the follow-up issue. "None" if nothing. -->

## Operator steps

<!-- Settings, secrets, migrations or manual steps needed after merge. "None" if nothing. -->
