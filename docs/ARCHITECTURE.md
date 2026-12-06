# Architecture

This document records the main technical decisions and how the modules fit together.

## 1. Shape of the system

A **modular monolith**: one Next.js application, one PostgreSQL database, no microservices. Modules are folders with clear boundaries, not deployment units.

```
Browser ──► Next.js (App Router)
             ├─ pages (React Server Components, streamed behind Suspense)
             ├─ server actions  ┐  thin adapters: session → zod validation →
             ├─ route handlers  ┘  service call → refresh()/redirect
             └─ src/server/*  domain services (authorization, rules, side effects)
                                   └─ Prisma 7 + pg driver ──► PostgreSQL 16
```

**Rules of the codebase**

- Pages, actions and route handlers never touch Prisma directly; they call services in `src/server`. ESLint enforces it: under `src/app`, runtime imports of `@/server/db`, `@/generated/prisma/client` or `@prisma/client` are errors (type-only imports and the Prisma enums are allowed).
- Services receive the acting user explicitly (`Actor`) instead of reading cookies, so they are testable without HTTP and authorization is always explicit.
- Every service mutation checks permissions itself (`src/server/authz.ts`), regardless of what the UI shows.
- Inputs are validated with zod schemas in `src/lib/validation.ts`, shared by forms and services.
- Domain errors (`ValidationError`, `ForbiddenError`, `NotFoundError`, `ConflictError`, `RateLimitError`, …) carry an HTTP status and optional field errors. `runAction` turns them into form state; `handleApi` into a JSON envelope `{ error: { code, message, fields } }`; `orNotFound` into the 404 page.
- Public reads use explicit `select` shapes (`src/server/selects.ts`) so private columns (emails, password hashes, tokens) never leave the server.

## 2. Next.js 16 specifics

- **Cache Components** are on (the default for new apps, and the direction of the framework). Request data (cookies, search params) must be read inside a `<Suspense>` boundary: each route group has a `loading.tsx`, the top bar streams in its own boundary, and `getViewer()` calls `connection()` so everything downstream of the session renders per request.
- Mutations use **Server Actions** (built-in Origin/Host CSRF check, encrypted action IDs). Actions call `refresh()` so the response carries the re-rendered page.
- Forms submit through a transition (`ActionForm`) so React does not clear what the user typed when validation fails; they still work without JavaScript through the native `action` attribute.
- Toasts are raised when an action settles, so feedback survives even when the button that triggered it disappears from the refreshed page.
- `proxy.ts` (formerly middleware) does an optimistic redirect to `/login` for member-only paths when no session cookie is present; the real session check happens in every page/action.
- Streaming starts with a `200` (with Cache Components the prerendered shell is sent before any request-time `notFound()`), so `proxy.ts` also gates entity pages (`/u`, `/p`, `/o`, `/posts`, `/opportunities`, `/tags`): `src/server/entity-gate.ts` runs a lean existence and visibility check with the pages' own rules (`profileAccess`, `canViewProject`, …) and rewrites misses to an unmatched path, which answers a real `404`. Private entities get the same 404 as missing ones. Pages keep their own `notFound()` (UI with `noindex`) as the fallback if the gate fails open.
- **Interface language** (I18N-01, #71; phase 1): English and Brazilian Portuguese, following Next's internationalization guide (typed dictionaries per locale, loaded on the server; no i18n library) but **without locale prefixes in URLs**. `src/server/i18n.ts` resolves each request's locale in this order: the member's saved `User.locale`, the `locale` cookie, `Accept-Language`, then English (`resolveLocale` in `src/lib/i18n/locales.ts`). The catalogs are `src/lib/i18n/messages/{en,pt-BR}.ts` (`pt-BR` is typed against `en`, and a unit test checks keys, list lengths and placeholders); `{name}` placeholders are filled by `fill()`/`rich()` and `src/lib/format.ts` formats dates, numbers, relative times and plurals (`Intl.PluralRules`) per locale. Reading the locale reads the request, so translated server components sit inside `<Suspense>` (a `loading.tsx`, or a boundary around the chrome: header nav, footer, settings tabs). Client components get their strings as props; the error boundaries read the locale from `ClientI18nProvider`, which the root layout fills with an un-awaited promise so the shell still prerenders. The root layout stays static with `<html lang="en">`; the theme script corrects `lang` before the first paint from the cookie or the browser's languages (one constant script, still allowed by its CSP hash) and `HtmlLang` applies the server's answer. The switcher (footer, auth pages, Settings → Account) posts `setLocaleAction`: `assertSameOrigin`, then the cookie, and for members `User.locale` (rate rule `localeUpdate`); signing in copies a saved language into the cookie. Phase 1 covers the site chrome, landing, sign-in/sign-up, password reset, two-factor, error and 404 pages and settings; other pages, emails and server-side messages are still English.
  - *Projects area* (I18N-04, #232): projects, organizations, their manage pages, teams, invitations, partnerships, my projects, opportunities and applications read `t.projects` (`src/lib/i18n/messages/projects.ts`, mounted in both catalogs, so the parity test covers it). Their services and zod schemas keep throwing English; the area's actions wrap `runAction` in `localized()` (`src/server/i18n-projects.ts`), which maps a failed result's message and field errors through `projects.server` (`translateServerText` in `src/lib/i18n/server-text.ts`: exact text, then `{name}` templates whose captured field labels and statuses are translated too). A unit test checks that every literal error those services and actions throw has a translation. The position catalog, match reasons and share images stay English.

## 3. Data model

Prisma schema: `prisma/schema.prisma`. Constraints Prisma can't express live in the first migration (`prisma/migrations/*_init/migration.sql`).

| Area | Tables | Notes |
| --- | --- | --- |
| Identity | `User`, `Session`, `AuthToken`, `ExternalAccount`, `Handle` | Sessions are random 256-bit tokens stored as SHA-256. `Handle` is one namespace for usernames and org/project slugs, so `@anything` resolves to exactly one entity (CHECK). `ExternalAccount` is ready for OAuth providers. |
| Profiles | `Profile`, `Experience`, `Education`, `UserTag` | Availability, preferences and privacy settings live on `Profile`. Skills and interests are `UserTag` rows (kind SKILL/INTEREST). |
| Tags | `Tag`, `UserTag`, `ProjectTag`, `OrganizationTag`, `OpportunityTag`, `PostTag` | Typed join tables keep real foreign keys and cascades. Tags are normalized to slugs with an alias map (`reactjs` → `react`, `ai` → `artificial-intelligence`) shared by client and server. |
| Organizations | `Organization`, `OrganizationMember` | Roles OWNER / ADMIN / EDITOR / MEMBER. |
| Projects | `Project`, `ProjectMember`, `ProjectImage` | Optional owning organization; members can be linked to the opportunity they filled. |
| Relationships between entities | `Partnership`, `Invitation` | One partnership row per unordered pair of entities (`pairKey` unique) covering project↔project, org↔org and project↔org; CHECKs ensure one entity per side and no self-partnership. At most one pending invitation per entity and invitee (partial unique index). |
| Opportunities | `Opportunity`, `Application`, `ApplicationEvent` | Owned by a project, an organization or an individual (CHECK). Statuses DRAFT/OPEN/CLOSED/FILLED/ARCHIVED/REMOVED; archiving keeps history. One application per person and opportunity (unique); every status change is an event. |
| Social | `Post`, `PostImage`, `Comment`, `Mention`, `Reaction`, `SavedPost`, `Follow`, `Connection`, `Block` | Posts can be published as a project or organization (CHECK: at most one). Shares are posts with `repostOfId`; a plain share is unique per user (partial unique index). Counters are denormalized and updated in the same transaction (CHECK ≥ 0). Connections are stored once per unordered pair (`userAId < userBId`). Follows target exactly one entity (CHECK) with nullable FKs and unique pairs. |
| Messaging | `Conversation`, `ConversationParticipant`, `Message` | 1:1 conversations keyed by the sorted participant pair (no duplicates). Read state is `lastReadAt` per participant. |
| Notifications | `Notification`, `NotificationPreference` | Snapshot text + link, so notifications stay readable after edits. `emailStatus` queues email delivery. |
| Ops | `Report`, `AuditLog`, `MediaAsset`, `EmailOutbox`, `RateLimit` | |
| Product | `FunnelEvent` | Activation funnel: the first time each member reached a step (signup, email verified, profile completed, project created, opportunity published, application sent, application accepted). Unique per user and step; no IP, user agent or content. Recorded best-effort by `recordFunnelEvent` in `src/server/funnel.ts` (a failure only logs a warning); deleted with the account and included in the data export. Staff see weekly signup cohorts at `/admin/funnel`. |

**Deletion policy.** Content uses soft states where history matters (opportunities, applications, moderated posts/comments, archived projects/orgs). Account deletion deactivates the account at once and, after a grace period (`ACCOUNT_DELETION_GRACE_DAYS`) in which signing in or the emailed link cancels it, erases personal data and authored content but keeps an anonymous `User` tombstone so other people's history stays consistent; projects/orgs solely owned by the user are handed to another admin or archived. Posts made as an org or project stay with it, on the tombstone, and are shown without a byline; likes, comments and shares are removed with the post counters adjusted, and other members' replies to the user's comments are kept. Uploads are erased (files by a retried `erase-media` job), except images an org or project still shows; mentions of the user, notifications naming them, their emails, audit-log IPs, report text and rate-limit counters are purged (`src/server/auth/erasure.ts`). The deletion holds the user row `FOR UPDATE`; uploads and likes take it `FOR SHARE` and fail once the account is deleted. Retention periods: `docs/privacy/retention.md`.

**Indexes.** Foreign keys and status/date columns used by listings are indexed; free-text fields used by search have `pg_trgm` GIN indexes so `ILIKE '%term%'` stays index-backed. Posts have a weighted `searchVector` (`tsvector`, GIN) and `PostTag.createdAt` (a copy of the post's), both maintained by triggers in the `post_search_vector` migration.
 Profiles have a weighted `searchVector` (`tsvector`, GIN) maintained by triggers in the `profile_search_vector` migration. Its word split (`search_words`) lists word characters as Unicode code point ranges rather than `[[:alnum:]]`, so "João" stays one word under a C-locale database too (`people_search_unicode_words` migration). `User.username` has a trigram index on `username::text` for single-word username substring search.

## 4. Authorization

`src/server/authz.ts` centralizes roles and permissions.

| Permission | Project | Organization |
| --- | --- | --- |
| view | public, or any member/staff | — |
| edit details, gallery | EDITOR+ | EDITOR+ |
| publish (posts as the entity, opportunities, review applications) | EDITOR+ | EDITOR+ |
| manage members, partnerships | ADMIN+ (only roles below their own) | ADMIN+ |
| change handle, archive, transfer ownership | OWNER | OWNER |

Project roles are **delegated** from the owning organization: org owners/admins act as project admins, org editors as project editors. Opportunities are managed by editors of their owner (or their creator for personal ones). Private projects behave as not-found for non-members, and their opportunities can't be published. Blocks are checked in profile views, follows, connections, messaging, comments, likes, mentions and notifications. Site roles (MODERATOR, ADMIN) unlock the moderation console and the activation funnel report only.

## 5. Discovery

`src/server/search.ts`: per-entity search functions with combinable filters and page-based pagination.

- Free text is split into terms; every term must match a name/description field **or** a tag (AND of ORs). This makes “AI projects frontend” work without a separate search engine.
- Posts are searched with Postgres full text (`searchVector @@ websearch_to_tsquery('simple', q)`) in raw SQL, because Prisma cannot express it; `visiblePostSql` mirrors `visiblePostWhere` and must stay in sync with it.
- People are searched with Postgres full text (`Profile.searchVector @@ search_prefix_query(q)`, prefix words) in raw SQL on one `Profile ⋈ User` join, because Prisma cannot express it; the filters and privacy rules are written in SQL there too.
- Filters are typed (enums validated against label maps) and composable: e.g. projects by category, stage, technology, “looking for” skills (skills of open opportunities), collaboration type offered, beginner-friendly, open source.
- Privacy is enforced in the queries: non-searchable or members-only profiles, hidden locations, private/archived/removed projects and blocked users are filtered out.
- Opportunities can be sorted by **best match** for the viewer.

Upgrade path: Postgres full-text search (`tsvector` + ranking) or an external engine can replace the term matcher behind the same function signatures.

## 6. Matching and recommendations

`src/lib/matching-engine.ts` (pure, unit-tested) and `src/config/matching.ts` (weights and thresholds).

Score = sum of factor contributions (weights total 100): requested skills 40, topics 10, interests 10, preferred collaboration type 10, availability fit 15, work mode 5, experience level 5, location 5 (only for on-site/hybrid roles). “Not available right now” multiplies the score by 0.2. Every factor emits a human-readable reason (“Has 2 of 3 requested skills: React, TypeScript”) which the UI shows with the score.

Only professional signals the person provided are used; no sensitive or protected attributes exist in the data model.

Uses: opportunities for you (feed sidebar), best-match sorting, suggested people for an opportunity's managers, OPPORTUNITY_MATCH notifications on publish (score ≥ 60, max 50 people), complementary projects for partnerships (projects whose tech or team skills cover your open needs) and people you may know (mutual connections, then shared tags). `src/server/matching.ts` does candidate generation with tag-overlap prefilters, then scores in memory. Best-match sorting is the exception: scores are precomputed per member in `OpportunityMatchScore` by the `fill-match-scores` background job (`src/server/match-scores.ts`), which a match search queues when scores are missing, and the list pages with a keyset cursor on (score, publishedAt, id).

## 7. Feed

`src/server/feed.ts` with weights in `src/config/feed.ts`.

- **For you**: candidates from the last 21 days, drawn as a union of capped, indexed pools (`FEED_CONFIG.candidates`): the newest posts from your network and follows, the newest posts tagged with your profile tags (skills, interests, your projects' tags), the posts of the newest open opportunities tagged with them, a small trending pool (most engaged in 72h) and the newest posts site-wide. A busy site therefore cannot push your network or profile matches out of the set. Candidates are scored by `RuleBasedRanker`: relationship relevance (own, connections, follows, team projects/orgs, followed projects/orgs, opportunity posts matching your skills, shared tags) plus engagement, multiplied by recency decay (36h half-life). Each item carries the reason shown above it (“From your network”). Pages continue from an opaque cursor that pins the first page's clock and the last post's rank, so paging is stable: later pages repeat or skip posts only if engagement or the viewer's follow graph changes between pages. Posts made meanwhile appear on the next visit. A malformed cursor, or one whose clock is outside the 21-day window, starts again from the first page.
- **Latest**: reverse-chronological posts from your network and follows. The network is read in SQL (joins on `Connection`, `Follow` and the membership tables), never loaded into the app or sent as an `IN` list, so its size cannot hit the bind-parameter limit. A network of up to `FEED_CONFIG.networkPerSourceMax` people, projects and orgs is read source by source from the `(authorId | projectId | organizationId, createdAt)` indexes; a larger one walks the newest posts and keeps the network's, looking back at most `FEED_CONFIG.networkScanDays` (90) from the top of the page, so a deep page never scans the whole `Post` table (a large network's Latest ends at the first 90-day gap in its posts). Pages continue from an opaque `(createdAt, id)` cursor, so a deep page costs the same as the first and new posts never shift or repeat later pages. A malformed cursor starts again from the first page. The For you network pool uses the same query, and the ranker looks up connections and follows only for the authors it ranks.
- `FeedRanker` is an interface: a learned ranker can be dropped in later without touching pages.

## 8. Messaging and notifications

- Starting a conversation requires: neither side blocked, recipient active, and the recipient's setting allows it (everyone, or connections only, where teammates and people linked through an application also qualify). New conversations are rate-limited per day.
- The conversation view polls `/api/messages/:id?after=` every 4s while visible; reading marks the conversation and its notification read.
- `notify()` checks recipient status, blocks and per-type preferences. One unread NEW_MESSAGE notification per conversation; one like notification per actor and post.
- Email: preferences mark rows `QUEUED`; `queueNotificationDigests()` queues one digest email per user, which a `send-email` job then sends (cron via `npm run notifications:email` or `POST /api/cron/notification-emails` with `CRON_SECRET`). Digests carry RFC 8058 one-click unsubscribe (`List-Unsubscribe` + `List-Unsubscribe-Post`, signed tokens from `src/server/mail/unsubscribe-token.ts`, handled by `POST /api/email/unsubscribe` and the `/unsubscribe` page without a session); transactional mail does not.

## 9. Security

| Concern | Measure |
| --- | --- |
| Passwords | scrypt (N=2¹⁵, r=8, p=3) with per-user salt; parameters stored with the hash; constant-time compare; dummy hash for unknown emails to equalize timing. |
| Sessions | HttpOnly, SameSite=Lax, Secure (production) cookie with a random token; only its SHA-256 is stored; revocable per device; idle timeout with sliding expiry under an absolute cap; a new sign-in replaces the browser's previous session; password change revokes other sessions and rotates the current one; a confirmed email change revokes other sessions; role change and suspension revoke all; staff actions need a recent second factor (step-up). |
| CSRF | Server Actions check Origin vs Host; cookie-authenticated route handlers (`/api/uploads`) check Origin explicitly; SameSite=Lax cookies. |
| XSS | User content is never rendered as HTML. A tokenizer turns text into escaped text, `http(s)` links, resolved @mentions and #hashtags. A strict, nonce-based CSP (no `'unsafe-inline'` scripts) restricts scripts/styles/frames/objects (see *Content Security Policy* below); `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, HSTS. |
| Uploads | Verified email required (configurable); request bodies over the size limit rejected from `Content-Length` or while streaming, before parsing; decode with sharp (non-images rejected regardless of declared type), pixel limit, resize, metadata (EXIF/GPS) stripped, re-encoded as WebP under random keys; references must be the uploader's own assets; per-member storage and image-count quotas (`UPLOAD_QUOTA_MB`, `UPLOAD_QUOTA_FILES`); unattached uploads deleted after 24 hours (`purge-orphan-media`); served with `nosniff` and a locked-down CSP. |
| Abuse | Postgres-backed fixed-window rate limits for login, signup, password reset, verification, posts, comments, messages, new conversations, connection requests, applications, uploads, reports and invitations. Email verification required before publishing (configurable). Optional Cloudflare Turnstile challenge (both `TURNSTILE_*` keys set) on sign-up, password-reset requests and after 3 failed sign-ins per account and address, verified server-side. New passwords are checked against Have I Been Pwned (k-anonymity range API, fails open). |
| Spam | `src/server/security/spam.ts`. Accounts younger than 7 days or with an unverified email get daily budgets (10 posts, 50 messages, 10 connection requests, 5 new conversations with non-connections) and tighter caps (2 links and 5 mentions per post, comment or message, against 10 and 20). An identical post (SHA-256 of the normalized body, 20+ characters) within an hour is refused. A simple score over links, mentions, copies in the last day and account trust files an automatic `SPAM` report (`Report.automatic`, no reporter) into the moderation queue, at most one open per author (later hits are appended to it); for direct messages the sender's account is reported, not the private message. |
| Authorization | Service-level checks (section 4); not-found for resources the viewer may not know exist. |
| Moderation | Reports on users, posts, comments, projects, organizations, opportunities and messages; staff console to remove/restore content, suspend accounts and dismiss reports. Each action applies only to its target type and expected prior status (restore only from REMOVED/SUSPENDED). Suspensions record who imposed them and their role; lifting needs at least that rank. Staff can't resolve reports or appeals that involve them. Affected members get a `MODERATION_NOTICE` (not opt-out) with the reason and an appeal link; suspended members get an emailed one-time appeal link. Appeals are reviewed in the console by a moderator other than the one who decided. Removed content is filtered from every public query. Filing a report stores a staff-only copy of the reported content on it (`Report.evidence`: author, text, creation time and status), so the decision keeps its evidence after the content is edited, deleted or removed (a removed private message is deleted, so participants no longer see it; the copy on the report remains). The moderation queue shows that copy when the content is gone. Evidence is cleared 180 days after the report is resolved (`purge-report-evidence`), and the report itself is deleted at 365 days (`purge-resolved-reports`); open reports keep it. Copies are never included in the reporter's data export. Account erasure (PRIV-02) clears evidence copied from the erased member's content or about their account, like the report text. Keeping it after erasure on legitimate-interest grounds (enforcing the terms, defending claims) would need legal sign-off. |
| Audit | Sign-ins, failed logins, password/email changes, deactivation/deletion, data exports, role changes, invitations, ownership transfers, archiving, partnerships, blocks and every moderation decision are written to `AuditLog` and emitted as JSON log lines. Each entry keeps the request's `x-request-id` and user agent when written during a request; failed logins for unknown emails are keyed by a SHA-256 of the address. The table is append-only (database trigger): entries can only be redacted (actor, IP and user agent cleared, metadata keys removed) and only entries older than 180 days can be deleted. The trigger guards against bugs; it is not a privilege boundary, since the app role owns the table and could drop it. |
| Privacy / GDPR | Profile visibility (public/members), hidden location, connection-list audience, message permission, follow approval, opt-out of search; data export (JSON, `src/server/account-export.ts`: every model and User field has an export-or-exclude decision in `account-export-policy.ts`, enforced against `schema.prisma` by a unit test; uploads are listed with metadata and an owner-only `/api/media` URL rather than zipped); deactivation; erasure. |

### Content Security Policy

`src/proxy.ts` builds the page policy per request (`src/lib/csp.ts`) with a fresh nonce, set on the request (Next.js reads it from the CSP header and stamps it on its inline bootstrap and RSC payload scripts) and on the response. API routes skip the proxy and get a fixed `default-src 'none'` policy from `next.config.ts`, except the avatar and media routes, which set their own.

- **Scripts**: `'self'`, the nonce, and the SHA-256 hash of the theme script in the root layout (a constant string, allowed by hash so the root layout never reads headers). React's shell timing script (`<script id="_R_">`, written into every prerendered shell without a nonce and never re-emitted on resume) is also allowed by hash (`REACT_SHELL_TIME_SCRIPT` in `src/lib/csp.ts`); a unit test checks it against the bundled React, so re-check it on Next.js/React upgrades. No `'unsafe-inline'`; `'unsafe-eval'` only in development. `'strict-dynamic'` is not used: it would ignore `'self'`, and the chunk `<script src>` tags in the prerendered static shells carry no nonce.
- **Bot challenge**: with both `TURNSTILE_*` keys set, the proxy adds `https://challenges.cloudflare.com` to `script-src` (the widget loads `api.js` from there; a host source works beside the nonce since `'strict-dynamic'` is not used) and a `frame-src 'self' https://challenges.cloudflare.com`, on every page (client-side navigation keeps the first page's policy).
- **Styles**: `<style>` elements and stylesheets need `'self'` or the nonce. Only `style-src-attr` keeps `'unsafe-inline'`, for React `style` props rendered as attributes in server HTML (cover focal points, match bars, per-project tints). These are data-driven, and CSP can't allow a dynamic attribute any other way (nonces never apply to attributes; hashes need `'unsafe-hashes'` and fixed values). Attribute styles can't run script or use selectors, and `url()` loads still go through `img-src`/`font-src`. Browsers without `style-src-attr` fall back to `style-src` and drop those styles (layout degrades, nothing is loosened).
- **Rendering trade-off**: a nonce exists only per request, so no page may be stored complete at build time (its inline scripts would carry no nonce and be blocked). The root layout renders `<RequestHole />` (awaits `connection()` inside `<Suspense>`), so every route is partially prerendered: the static shell, which has no inline scripts, is still built once and served immediately, and the inline RSC payload is streamed per request with the nonce. Pages that used to be fully static (privacy, terms, the sign-in forms) now need a per-request render pass and can't be served whole from a CDN; personalized pages were already per request.
- **Error pages**: `src/app/global-error.tsx` replaces Next.js's built-in one, which inlines a `<style>` element the policy would block. Each route group (`(app)`, `(site)`, `(auth)`) has its own `error.tsx` (`ErrorFallback`, `src/components/error-fallback.tsx`), so a failing page keeps its layout. All of them show the error's `digest` as the support reference (the same id is in the `request.unhandled` log and the tracker report) and recover with `retry()`, which re-fetches the segment; `reset()` only re-renders, so a server error would stay. `/e2e-error` and `/e2e-auth-error` are test-only pages that throw on render, a 404 unless the server runs with `E2E_ERROR_ROUTES=1` (only `playwright.config.ts` sets it).
- **Reports**: the policy ends with `report-to csp` (plus `report-uri /api/csp-report` for browsers without the Reporting API), and every page carries `Reporting-Endpoints: csp="/api/csp-report"`. `POST /api/csp-report` (`src/server/csp-reports.ts`) is public, rate-limited per client address (`cspReport`, or the site-wide `cspReportGlobal` when the address is unknown), refuses bodies over 16 KB and reads at most 10 reports per request. It keeps only a scrubbed summary (directive, blocked host, route pattern with ids and handles as `:param`, disposition), logged as `csp.violation` and counted in `beehub_csp_violations_total`; never the full URLs, the sample or the source file. The route pattern keeps only the static segments of the pages, which `next.config.ts` reads from `src/app` at build time (`src/lib/route-segments.ts`, inlined as `BEEHUB_ROUTE_SEGMENTS`); every other segment, including any from a page added later, becomes `:param`, so the list is never kept by hand.
- **Rollout**: `CSP_REPORT_ONLY=true` sends the same policy as `Content-Security-Policy-Report-Only` (nothing is blocked; violations show in the browser console and arrive at `/api/csp-report`). The default is enforced; the first production deploy should start report-only, then enforce once `beehub_csp_violations_total{disposition="report"}` stays flat. The e2e suite fails on any violation on the main routes.

## 10. Operations

- Configuration is validated at startup by zod (`src/server/env.ts`); see `.env.example`.
- Structured JSON logs (`src/server/logger.ts`).
- Health probes are never prerendered: `/api/health/live` is liveness (no database access; the Docker `HEALTHCHECK` and the Playwright `webServer` wait use it, the latter because the e2e database is migrated only after the server starts), `/api/health/ready` is readiness (database + no unfinished migration; for load balancers), and `/api/health` is an alias of `ready` (`src/server/health.ts`).
- Docker: standalone output, non-root user, migrations as a separate one-off job (`docker-compose.yml`).
- Hosting (owner decision, 2026-12-05, issue #168): a **VPS running Docker Compose**, provider not chosen yet (Hetzner, DigitalOcean, Hostinger, ...), so the setup is provider-agnostic. `deploy/docker-compose.prod.yml` runs Caddy (automatic HTTPS), the web and worker images pinned to a `sha-` tag, a one-off migrate service and optionally Postgres 16 on the same box (managed Postgres recommended). The Deploy workflow runs `scripts/deploy/deploy.sh` over SSH. Runbook: [docs/deploy/vps.md](deploy/vps.md).
- Uploads go through the `Storage` interface (`src/server/storage/`): local disk under `UPLOAD_DIR` by default (single instance with a volume), or a private S3-compatible bucket with `STORAGE_DRIVER=s3` for several instances. `/api/media` authorizes before fetching and streams the object; `npm run storage:migrate` copies existing files to the bucket.

## 11. Known limitations and next steps

- Real-time delivery uses polling; WebSockets/SSE can replace it behind `/api/messages`.
- Search is term matching with trigram indexes; relevance ranking would benefit from `tsvector` or a search engine at larger scale.
- Feed ranking scores up to 400 recent candidates per request; at scale, precompute candidate sets (fan-out on write) and cache.
- Posts are public to signed-in members and visitors (no per-post audience yet); private project updates are visible to the team only through the admin pages.
- Group conversations, comment reactions, post editing and link previews (which need SSRF-safe fetching) are not implemented.
- OAuth sign-in is prepared in the data model but not wired to providers.
- Entity pages pay one extra lean lookup per request (and per prefetch) for the proxy's 404 gate. Other streamed pages that call `notFound()` (e.g. `/messages/[id]`, manage pages) still answer 200 with `noindex`.
