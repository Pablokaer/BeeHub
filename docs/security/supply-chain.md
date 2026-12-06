# Supply-chain scanning

Covers audit finding OPS-05. The scanners run in `.github/workflows/security.yml`, separate from the test pipeline in `ci.yml`.

| Job | Runs on | Blocks? | What it checks |
| --- | --- | --- | --- |
| `npm-audit` | push to `main`, pull requests, weekly, manual | **Yes** | `npm audit` against `package-lock.json`; fails on a high or critical advisory that is not allowlisted |
| `dependency-review` | pull requests | **Yes** | Dependencies the PR adds or upgrades; fails if one has a high or critical advisory |
| `codeql` | push to `main`, pull requests, weekly | Alerts | CodeQL for TypeScript/JavaScript and for the workflow files; results in the Security tab |
| `secrets` | push to `main`, pull requests, manual | **Yes** | gitleaks over the pushed or PR commits (the whole history when run by hand) |
| `image` | push to `main`, pull requests, weekly, manual | Report only | Builds the Docker images (web, worker, migrate) and scans them with Trivy (high/critical, fixed upstream); results in the log, and for the web image in the Security tab |
| `sbom` | release published, manual | — | SPDX SBOMs of the lockfile and of the image (Syft), attached to the release and kept as workflow artifacts |

Third-party actions (gitleaks, Trivy, Syft, Docker's buildx and build-push) and `actions/dependency-review-action` (which has no major tag) are pinned to commit SHAs. The other GitHub actions (`actions/checkout`, `actions/setup-node`, `github/codeql-action`) use their major tag. Dependabot keeps both kinds current.

## Dependency advisories: the allowlist

A plain `npm audit --audit-level=high` fails on any high or critical advisory, even one that has been triaged and has no safe fix yet. Instead, `scripts/security/audit-gate.mjs` reads the `npm audit --json` report and:

- fails on any **high or critical** advisory not listed in `.github/audit-allowlist.json`;
- fails when an allowlist entry has **expired**, so an accepted risk is re-triaged at least every three months;
- notes entries that no longer match an advisory, so they can be removed;
- ignores moderate and lower (Dependabot alerts still show them).

An entry matches on the GHSA id **and** the package name. Each needs a `reason` that says why the advisory is not exploitable here, or what the fix is waiting for, plus an `expires` date (`YYYY-MM-DD`, inclusive).

To check locally: `node scripts/security/audit-gate.mjs`.

When the job fails:
1. Upgrade the dependency (`npm update <pkg>`, a lockfile refresh, or an `overrides` entry for a transitive dependency).
2. If no fix exists or the code path can't be reached, add an entry with the reason and an expiry date no more than three months away. Record who triaged it in the PR.

The allowlist is empty: the advisories accepted on 2026-12-04 (`cross-spawn` GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh and GHSA-w3gc-668g-rf8f; `effect` GHSA-7589-6fvf-x4pw; `minimatch` GHSA-cf2h-pxjq-68xw) were fixed in #239.

### Overrides

`overrides` in `package.json` forces a transitive version only where a lockfile refresh can't reach the fix. Keep each one scoped to its parent, and remove it once the parent ships the fix itself.

| Override | Why | Remove when |
| --- | --- | --- |
| `@prisma/config` → `effect` 3.22.1 | `@prisma/config` 7.10.1 (the latest Prisma 7) pins `effect` to exactly 3.20.0, which has a ReDoS (GHSA-7589-6fvf-x4pw). 3.22.1 is the lowest patched 3.x | A Prisma 7 release depends on a patched `effect` |
| `@typescript-eslint/typescript-estree` → `minimatch` 11.0.10 | Added in the 2026-11-11 security review (see `docs/security/security-review-2026-11-11.md`): the `minimatch` 10.x that `typescript-estree` 8.72 asks for (`^10.2.2`) was hit by GHSA-g3hv-75wg-m249, fixed in 11.0.1. 11.0.1 is in turn hit by GHSA-cf2h-pxjq-68xw (high, fixed in 11.0.7) and GHSA-c859-jr93-m5j4 (medium, every version from 7.4.0 to 11.0.7, so no 10.x is safe); GHSA-3924-r96c-gp9w (low, 11.0.6 to 11.0.9) rules out 11.0.8 and 11.0.9, so 11.0.10 is the lowest version with no known advisory (and the same version the root `minimatch` resolves to). Newer `typescript-estree` releases (8.74+) depend on `minimatch` `^11.0.1` themselves | `typescript-eslint` is upgraded to a release that depends on `minimatch` 11 |

`cross-spawn` needed no override: its dependents accept `^7.0.6`, so the lockfile refresh moved it to a patched 7.1.x.

## Secrets

- **GitHub secret scanning and push protection** are enabled on the repository. Push protection rejects a push that contains a known provider token, before it reaches history.
- **gitleaks** in CI adds generic rules (private keys, high-entropy assignments) and covers pull requests from forks, where push protection does not apply. A finding fails the job. On a pull request, gitleaks-action gets the commit list from the GitHub API and scans only the **first 30 commits**; a longer PR is fully covered by the push scan once it lands on `main`, or by a manual run.
- If a real secret is found: rotate it first, then remove it. Removing it from the code does not remove it from git history.
- A false positive (a test fixture, for example) is silenced with an inline `gitleaks:allow` comment on that line, or a `.gitleaks.toml` allowlist. Never use either for a real credential.

## Container image

Trivy scans the production image (`node:22-bookworm-slim` runner stage plus the standalone output) for high and critical vulnerabilities that have a fix upstream (`ignore-unfixed`). It reports without failing for now: the base image and the npm bundled with Node carry findings that need a first triage. The worker and migrate images (Dockerfile targets `worker` and `migrate`: production `node_modules`, and for the worker the bundled worker) get the same scan in the job log. The deploy workflow (`.github/workflows/deploy.yml`) runs the same report-only scan on the exact three images it pushes to GHCR, before migrating and deploying them. `prisma` is a production dependency so that the migrate image can run the CLI; its advisories above therefore ship in the worker and migrate images (not in the web image, whose `node_modules` is traced by Next.js). To make it blocking, set `exit-code: "1"` on the table step (and on the deploy scan) and list accepted findings in a `.trivyignore` file with a comment on each.

Dependabot proposes base-image updates weekly (Node majors excluded: those are a deliberate upgrade).

## SBOM

Each published GitHub release gets two SPDX JSON files:

- `beehub-source.spdx.json`: every package in `package-lock.json`, including build and dev tooling;
- `beehub-image.spdx.json`: what ships in the image (Debian packages and the traced `node_modules`).

Run the workflow by hand (`workflow_dispatch`) to get them as artifacts without a release.

## Dependabot

`.github/dependabot.yml` opens weekly version-update PRs for npm (minor and patch grouped, majors one per PR), GitHub Actions and the Dockerfile base images. Every Dependabot PR goes through `ci.yml` and the scanners above.

## Dependency install scripts

`allowScripts` in `package.json` records which dependencies may run install scripts. npm 11 only warns about dependency install scripts that the field does not cover. npm 12 (12.0.0, 2026-07-08) skips them. The decision, per package:

| Package | Script | Decision | Why |
| --- | --- | --- | --- |
| `@prisma/engines` | `postinstall`: downloads the schema engine | **Allowed** | `prisma migrate` runs the schema engine; this script is what installs it with the dependencies, instead of leaving it to the first migration |
| `prisma` | `preinstall`: environment checks | Denied | Only prints warnings; the CLI works without it |
| `esbuild` | `postinstall`: checks the platform binary | Denied | The binary comes from the platform-specific optional dependency; `tsx` works without the check |
| `fsevents` | native build fallback (macOS) | Denied | Prebuilt binary; optional, macOS only |

The root package's own `postinstall` (`prisma generate`) is not a dependency script and always runs. CI and the Docker image use Node 22's npm 10, which ignores `allowScripts` and runs every install script; npm 11 reports scripts that are not covered, and npm 12 or later enforces the field. A new dependency with an install script shows up in the install summary: review the script, then `npm approve-scripts <pkg>` or `npm deny-scripts <pkg>`.

## Repository settings (need an admin)

These are settings, not files, so a workflow can't turn them on:

- **Dependabot alerts** and **Dependabot security updates**: Settings → Advanced Security. The dependency graph and alerts are on (since 2026-12-06), which also lets the `dependency-review` job run. Security updates open fix PRs as soon as an advisory is published, outside the weekly schedule.
- **Code scanning**: the workflow uploads CodeQL and Trivy results on its own (the repository is public, and default setup is not configured, so there is no conflict). To block merges on new alerts, add a code-scanning rule to the `main` branch ruleset.
- **Required checks**: add `npm audit (high/critical gate)`, `Dependency review` and `Secret scan (gitleaks)` to the `main` ruleset so a red scan blocks the merge.
- Secret scanning and push protection are already on. Validity checks and non-provider patterns are optional extras.
