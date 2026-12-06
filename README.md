# BeeHub

**Turn skills, ideas and needs into real collaboration.**

BeeHub is a collaboration platform where people, projects and organizations find each other, publish what they are **looking for**, apply, form teams and build partnerships. Think of it as a hive: everyone brings a different skill to the same work. Bia, the pixel-art bee, is its mascot.

_BeeHub was previously called Collab Hub. Internal identifiers (npm package, database names, cookies, test domains) keep the old `collab-hub` / `collab_hub` names on purpose: renaming them would sign everyone out and break existing databases without any visible benefit._

---

## Contents

1. [Concept](#concept)
2. [Features](#features)
3. [How it works](#how-it-works)
4. [Technology](#technology)
5. [Getting started](#getting-started)
6. [Scripts](#scripts)
7. [Testing](#testing)
8. [Project structure](#project-structure)
9. [Deployment and CI](#deployment-and-ci)
10. [Further documentation](#further-documentation)

---

## Concept

Most networks are built around jobs. BeeHub is built around **collaboration of any kind**: a student looking for a first open-source contribution, a freelancer looking for paid work, a founder looking for a co-founder, a community looking for volunteers, a company looking for a partner for a pilot.

The product rests on **four connected entities**, linked by a shared vocabulary of tags (skills, technologies and topics):

| Entity | What it is |
| --- | --- |
| **People** | Members with a profile: skills, interests, availability, experience, education, links and a network. |
| **Organizations** | Startups, companies, nonprofits, communities and academic groups, with members and roles. |
| **Projects** | Things being built, with a stage (idea → scaling), a team, a gallery, needs and partners. Public or private. |
| **Opportunities** | What someone is looking for: paid roles, freelance, volunteering, co-founders, internships, mentorship, academic work, business or project partnerships, service exchange. |

The core loop:

```
create a profile ─▶ discover people, projects and opportunities ─▶ apply or connect
        ▲                                                               │
        └────── share progress in the feed ◀── form a team / partnership ┘
```

**One account, many hats.** A person can own several projects and organizations and act on their behalf (post as a project, publish an opportunity as an organization, apply as an organization), always within role-based permissions.

**Explainable by design.** Recommendations and feed ranking use simple, configurable rules, and every match is shown with its reasons. Only professional signals are used; no sensitive attributes are stored or considered.

---

## Features

### Profiles
- Name, headline, bio (with @mentions and #hashtags), location (can be hidden), languages, links.
- Skills and interests with suggestion chips and autocomplete; availability (open to collaborate, looking for projects, hiring, paid work, volunteering, co-founding, networking); experience level; preferred work modes and collaboration types.
- Work experience and education history.
- **Profile picture**: pick an approved portrait from the Colmeia catalog or upload a photo (kept as a photo). Pixel avatars saved with the former avatar studio still render.
- **Profile cover**: 16 pixel-art covers in the catalog (apiaries by day and night, seasons, mountains, coast, city rooftops, honeycomb…), or an uploaded image.
- Profile page with cover, honeycomb portrait, network counters that open the real lists, and **Posts / Projects / About** tabs.
- Privacy: public or members-only profile, location visibility, who can see connections, who can message, follow approval, search visibility.

### Organizations and projects
- Create organizations (type, size, industry, tagline, logo, cover, tags) and projects (category, stage, open source, beginner-friendly, repository, technologies, topics, goals, needs, logo, cover, gallery).
- Teams with roles (**owner, admin, editor, member**) and titles; invitations by username that can be accepted or declined.
- **Partnerships** between projects and organizations (request, accept, shown on both pages).
- Private projects visible only to their members.

### Opportunities and applications
- Publish opportunities as yourself, a project or an organization: category, collaboration type, work mode, location, experience, commitment, duration, compensation, deadline, required skills and topics. Drafts are supported.
- Browse with filters and **best match** sorting.
- Apply as yourself or on behalf of an organization, with a message and portfolio link.
- Owners manage received applications through a status workflow: received → in review → contacted → accepted / rejected (applicants can withdraw).

### Matching and recommendations
- Deterministic scoring between a person and an opportunity, weighted by required skills, topics, interests, collaboration type, availability, work mode, experience and location (on-site roles only). Every score comes with human-readable reasons.
- Used for "Opportunities for you", "People to meet", best-match sorting and match notifications when a new opportunity is published.

### Discover and search
- One search across people, projects, organizations, opportunities and posts, with filters (skills, interests, availability, experience, stage, category and more) and tag pages (`/tags/[slug]`).

### Network
- Mutual **connections** with requests (optional note), acceptance, withdrawal and removal.
- **Follows** for people, projects and organizations, with optional approval.
- Mutual connections shown on profiles; blocking and reporting.

### Feed and posts
- Post as yourself, a project or an organization: text, up to four images, a link, post type (update, launch, achievement, help request, discussion, partnership), @mentions and #hashtags.
- Likes, comments with replies, shares and quote-shares, saved posts.
- **For you** (ranked) and **Latest from your network** modes. Each post shows why it is in your feed ("From your network", "Matches your skills"…).

### Messaging and notifications
- One-to-one conversations with unread state, respecting message permissions and blocks. New messages are pushed over server-sent events (Postgres LISTEN/NOTIFY, one listening connection per server process), with backed-off polling as the fallback. The DATABASE_URL must allow LISTEN (not a transaction-mode pooler such as PgBouncer).
- In-app notifications for connections, follows, comments, replies, likes, shares, mentions, messages, applications, matches, invitations, partnerships and updates from followed entities, with per-type preferences and optional **email digests**.

### Settings, data and safety
- Account settings, privacy, notification preferences, blocked members.
- **English and Brazilian Portuguese**: the language comes from the member's saved choice, the `locale` cookie or the browser's `Accept-Language`, with a switcher in the footer and in Settings; dates and numbers follow it. Phase 1 (#71) covers the site chrome, landing, sign-in and sign-up, password reset, two-factor, error pages and settings; emails and moderation notices go out in the member's saved language (#233). See docs/ARCHITECTURE.md §2.
- **Two-factor authentication** (authenticator app codes, with one-time recovery codes), required for moderators and admins.
- **Data export** (JSON with every dataset held about the member and download links to their uploads; contents listed on the privacy page) and **account deletion** with a grace period to change your mind.
- Reports on people, posts and other content, a **moderation console** for staff, and an audit log of sensitive actions.
- Personal **analytics**: followers, connections, posts and interactions over the last 30 days, visible only to you.

### Visual identity (Colmeia)
- Honey and cocoa palette with **day and night themes** (saved per browser, applied before first paint).
- Stepped pixel frames, honey buttons, honeycomb portraits, pixel-art icons, an apiary scene and Bia in the navigation.
- A catalog of pixel-art covers and avatars (`public/brand/colmeia/catalogo.json`) that members can choose voluntarily.
- Responsive from 320 px: a navigation rail on desktop and tablet, a 3 × 2 navigation grid on phones.

---

## How it works

### Request flow

```
Browser
  │  pages (Server Components) / Server Actions / route handlers
  ▼
src/app/**            thin adapters: read session → validate input (Zod) → call a service → refresh
  ▼
src/server/**         domain services: business rules, authorization, rate limits, notifications
  ▼
Prisma 7 (pg adapter) ─▶ PostgreSQL 16 (constraints, trigram indexes)
```

- **Authorization lives in services**, never only in the UI: every service receives the acting user explicitly and checks roles and visibility (see `docs/security/authz-matrix.md`).
- **Validation** uses shared Zod schemas (`src/lib/validation.ts`) for forms, actions, route handlers and services alike.
- **Rendering** uses Next.js Cache Components: pages are partially prerendered and personalized parts stream behind `<Suspense>` boundaries.

### Accounts and sessions
- Passwords are hashed with **scrypt** (OWASP parameters); sessions are random tokens stored only as SHA-256 hashes, sent in an HTTP-only cookie.
- Sessions expire after `SESSION_IDLE_DAYS` without use and `SESSION_TTL_DAYS` after sign-in at the latest. Signing in replaces the browser's previous session. A password change keeps only the current session (re-issued with a new token); a confirmed email change signs out every other session; a site role change or suspension signs the member out everywhere. Site roles change only through `setSiteRole` (`src/server/moderation.ts`, admins with a recent second factor): admins appoint and remove moderators and admins on `/moderation/staff`, and the first admin of a deployment comes from `npm run admin:bootstrap -- <email>` (see below). Both write `moderation.role_changed` to the audit log.
- **Re-authentication.** Sensitive actions check again: email change, password change, deactivation and deletion ask for the password inline, turning 2FA on or off needs the password and a code, and staff tools need a recent second factor (below).
- Email verification and password reset use single-use, expiring tokens. Unverified members can browse but not publish, apply, connect or message.
- Signup asks the member to confirm they are at least `MINIMUM_AGE` years old (a checkbox, no date of birth; checked by `signupSchema` and again in `signup()`); the time and the age confirmed are stored as `ageConfirmedAt` / `ageConfirmedMinimum`. See [docs/legal/README.md](docs/legal/README.md).
- Signup never reveals whether an email is registered: the answer is always "check your inbox", and no session starts. A new address gets a confirmation link (confirming it leads to sign-in, then profile setup); the holder of a registered address gets a `signup-attempt` email instead (at most one an hour). Both paths hash the password and queue an email, so they take about the same time.
- Changing the email (current password required) only stores the new address as pending: it takes effect once confirmed from a link sent to that address (24 hours), which also signs out every other session. The current address gets a notice with a "this wasn't me" link (7 days, valid even after the change was confirmed) that keeps or restores it, signs out every session, clears the password and mails a reset link (the address taken back from is told). After a change, the old address stays reserved for 7 days (while that link works): nobody can sign up with it or move another account to it. A new request, a cancel or a password change drops the pending change; the address is re-checked for uniqueness on confirmation, and a request for an address that already has an account looks the same to the requester (that address gets a heads-up instead of a link).
- **Two-factor authentication** (TOTP, RFC 6238, implemented with `node:crypto`) is set up on `/settings/security`: the user adds the key to an authenticator app (setup key or `otpauth://` link; there is no QR code, to avoid a rendering dependency), confirms with a first code and receives 10 one-time recovery codes, stored only as SHA-256 hashes. The TOTP seed is encrypted at rest with AES-256-GCM under `TWO_FACTOR_ENCRYPTION_KEY`. With 2FA on, a correct password only opens a second sign-in step (a 10-minute, single-use challenge in an HTTP-only cookie, not a session); a password reset also ends at that step. Codes are accepted once per time step, after 5 failed attempts per account each further attempt must wait 30 seconds, doubling up to an hour, and enabling, disabling, failed codes, step-ups and recovery-code use are audit-logged. Turning 2FA on or off needs the password and a code.
- **Staff** (moderators and admins) must have 2FA on and must have entered a code in the last 15 minutes (at sign-in or on `/moderation/verify`) to use moderation tools or see content only staff can see; until then the console redirects to enrolment or to the step-up page, and the services refuse with `STEP_UP_REQUIRED`.
- **First admin.** `npm run admin:bootstrap -- <email>` promotes an existing account (signed up, email verified, active) to `ADMIN`, only while no admin exists (suspended or deactivated admins count). It is audited as `moderation.role_changed` with no actor (`system`, metadata `via: bootstrap`) and signs the account out everywhere. Afterwards admins manage staff on `/moderation/staff` (the **Staff** tab, admins only). Never use `db:seed` for this: it refuses to run in production.
- Usernames (the `/u/…` address) are generated from the name at signup and share one namespace with organization and project handles.
- Each account records the Terms and Privacy Policy versions it accepted, and when (`src/lib/legal.ts`); after a version bump members are asked to accept again.
- Deleting an account deactivates it at once and erases it after `ACCOUNT_DELETION_GRACE_DAYS` (default 14); signing in or the emailed restore link cancels the deletion until then. See [docs/privacy/retention.md](docs/privacy/retention.md).

### Media
1. Uploads go to `POST /api/uploads` (same-origin check, rate limited). Images are decoded and re-encoded to WebP with **sharp**, and all metadata (EXIF, GPS) is removed.
2. **Pixel avatars saved with the former avatar studio** (removed; new ones can no longer be built) are not uploads: the chosen parts are stored as a short code in `avatarArt` (`custom:v1-…`), and `GET /api/avatars/<code>` still draws the 48 × 48 pixel portrait as SVG (`src/lib/avatar/`), cached for a year since the code fully determines the image. Profile photos uploaded while an automatic pixel filter existed keep their `.px.webp` keys and are still shown with crisp pixels.
3. Files are served by `GET /api/media/…`, which re-checks on every request that the viewer may see the image (profile visibility, project privacy, deleted posts, blocks).
4. Catalog illustrations are static files and are stored on profiles only as validated ids.

### Feed ranking
Candidate posts from the last 21 days (your network's newest posts, posts and open opportunities tagged with your profile tags, and a small trending and newest pool from the whole site) are scored with explainable signals (your own posts, connections, followed people, followed projects and organizations, your teams, opportunity posts matching your skills, shared tags, engagement) and multiplied by a recency decay with a 36-hour half-life. Weights live in `src/config/feed.ts`.

### Matching
Weights add up to 100 (required skills 40, availability 15, topics 10, interests 10, collaboration type 10, work mode 5, experience 5, location 5). Items appear in recommendations from a score of 35; publishing an opportunity notifies up to 50 members scoring 60 or more. See `src/config/matching.ts`. "Best match" sorting reads scores precomputed per member (`OpportunityMatchScore`, `src/server/match-scores.ts`): they are computed by a background job (`fill-match-scores`, one per member, deduplicated while it waits) that a match search queues when scores are missing (rate limit `matchScoreFill`), dropped when the profile or the opportunity changes (a profile change queues the member's refill), and recomputed automatically when the weights change. While a fill is pending the list shows the scores already computed and says so. The match sort pages with a keyset cursor on (score, publishedAt, id).

### Search
Text search uses PostgreSQL `ILIKE` backed by `pg_trgm` GIN indexes, combined with tag filters (AND of ORs) and visibility rules. Posts use full-text search instead: a trigger-maintained, weighted `tsvector` (tag names and slugs, then body) with a GIN index, queried with `websearch_to_tsquery` (whole words, `"phrases"`, `or`, `-exclude`). People use full-text search too: one trigger-maintained, weighted `tsvector` per profile (username and name, skill and interest tags, headline and bio) with a GIN index, where every word of the query must prefix-match a word of the profile ("pab" finds "pablo"). Tag pages read posts in order from a `PostTag (tagId, createdAt, postId)` index.

### Search engines
`robots.txt`, `sitemap.xml` and `manifest.webmanifest` are generated by `src/app/robots.ts`, `sitemap.ts` and `manifest.ts`. `robots.txt` keeps crawlers out of `/api`, settings, messages, moderation, `/dev`, the other member-only areas and the token links of account emails. The sitemap is built per request in batches by `src/server/seo.ts` and lists only what a signed-out visitor may see: members whose profile is public, who haven't opted out of search ("Show me in search and recommendations") and whose account is active with no deletion pending; public, active projects; active organizations; and open, publicly listed opportunities (capped at 50,000 URLs, one sitemap file). Profile, project, organization, opportunity and tag pages set a description, a canonical URL and Open Graph and Twitter tags, and `noindex` when an anonymous visitor couldn't see them, when the member opted out of search, or when a tag has no content. Projects and opportunities get a generated share image (`opengraph-image.tsx`, drawn from public data only); the others use the site card. `SITE_INDEXABLE=false` (staging) turns all of this into "do not index".

### Notifications and email
Services create notifications as side effects of actions. Emails are asynchronous (`src/server/mail/outbox.ts`): requesting one writes an `EmailOutbox` row (status `QUEUED`) and a `send-email` [background job](#background-jobs) in the transaction of the change that causes it, so no request waits on SMTP. The job renders and delivers the email and records the outcome:

- `SENT` only once the SMTP server accepted the message; `LOGGED` without a transport (no `SMTP_URL` in development, or `MAIL_TRANSPORT=log`), listed at `/dev/mailbox` in development (bodies only with `MAIL_STORE_BODIES=true`); `SUPPRESSED` for addresses on the suppression list; `CANCELLED` when the email no longer applied by the time it was sent (address changed, already verified, reset superseded by a password change, email change cancelled or superseded).
- A transport failure throws, so the queue retries it with backoff (up to 10 attempts, spanning up to about 1.5 hours); the row stays `QUEUED` with the sanitized error, and becomes `FAILED` when the job is `DEAD`. Delivery is at least once: a worker that dies between the SMTP send and recording it sends the email again.
- **Secrets.** Verification, reset and email-change tokens are issued by the job when it sends the email, not when it is requested, and only their SHA-256 is stored. The job payload is just the outbox id; the row holds the recipient and template until the email is sent; error text (`Job.lastError`, `EmailOutbox.error`), which staff can see, has addresses, URLs and token parameters stripped. The rendered body is never written to the database unless `MAIL_STORE_BODIES=true`, a local-development switch (off by default, refused in production) that keeps it once the email is finished, for `/dev/mailbox` and the integration tests. Bodies stored before this rule were redacted by the `20261204000000_redact_outbox_token_links` migration; deleting old outbox rows is the retention purge (#16). Rows written while `MAIL_STORE_BODIES` was on keep their links until that purge removes them. A token issued for an attempt that failed is deleted.

**Digests.** The `notification-digest` [scheduled task](#scheduled-tasks) runs every hour and queues one `send-email` job per recipient (`npm run notifications:email` runs it by hand; `POST /api/cron/notification-emails` still works). Each digest claims its notifications (`Notification.emailOutboxId`) with `SELECT ... FOR UPDATE SKIP LOCKED` in the transaction that writes the job, so concurrent runs never put a notification in two digests. The job moves the notifications to the email's status: `SENT` (or `LOGGED`) only after delivery, `FAILED` once the job is dead. If the address changed or the member is no longer verified when the digest is sent, its notifications are released (still `QUEUED`, unclaimed) for the next digest run to re-evaluate. A run walks the unclaimed queued notifications oldest first in batches of 500 (one short transaction each, up to 100 batches per run; the rest waits for the next run) with a keyset cursor over the partial index `Notification_email_queued_idx`, and a batch also takes up to 5,000 more unclaimed notifications of each of its recipients, so a member normally gets one digest per run.

See [Production email](#production-email) for deployment. Expired rate-limit counters are deleted every hour by the `purge-rate-limits` scheduled task.

### Background jobs

Work that need not finish before the response runs in the background: every email (verification, password reset, security alerts, notification digests), follower fan-out when an organization or project posts (every follower, in pages of 500), mention notifications, opportunity match notifications and erasing the files of deleted accounts. Jobs live in the Postgres `Job` table (`src/server/jobs`), so there is no extra infrastructure:

- **Outbox.** Services call `enqueue(type, payload, { tx })` inside the transaction of the change that causes the job, so a job exists if and only if the change committed. An optional `dedupeKey` makes enqueueing idempotent.
- **Workers** claim due jobs with `SELECT ... FOR UPDATE SKIP LOCKED`, so any number of workers can run without sharing a job. A failed job is retried with exponential backoff and jitter (10 s, 20 s, 40 s, ... up to 1 h) and becomes `DEAD` after `maxAttempts` (default 5). Jobs left `RUNNING` by a crashed worker are released after 5 minutes (checked on every scheduler tick); `DONE` jobs are deleted after 7 days (the `purge-jobs` scheduled task). Handlers are idempotent (a retried notification job skips members already notified).
- **Running them.** Run `npm run worker` as a separate long-running process next to the app (the `worker` service in `docker compose`; it stops cleanly on SIGTERM after its current batch). Hosts that cannot run a second process can instead call `POST /api/cron/run-jobs` with `Authorization: Bearer $CRON_SECRET` every minute; each call is a scheduler tick (it releases stuck jobs and enqueues the due [scheduled tasks](#scheduled-tasks)) followed by up to 100 due jobs. Without either, no email is sent and notifications from posts, mentions and matching are never delivered.
- **Failures** are logged (`job.failed`, `job.dead`) and shown to moderators and admins on `/moderation?tab=jobs` (counts by status and the latest dead jobs). `lastError` is stored with URLs, addresses and token parameters stripped. A job type can register a hook in `jobDeadHandlers` that records the final failure in the domain (the `send-email` hook marks the email `FAILED`).
- **Adding a job type:** add its payload to `JobPayloads` in `src/server/jobs/types.ts` and its handler to `src/server/jobs/registry.ts`. Payloads are visible to staff: reference rows by id, never put addresses, message bodies or tokens in them.

### Scheduled tasks

Recurring work runs through the same job queue; there is no separate cron daemon. The schedule is a table in code, `src/server/jobs/schedule.ts`:

| Task | Every | What it does |
| --- | --- | --- |
| `notification-digest` | hour | Queues notification email digests (`queueNotificationDigests`) |
| `purge-rate-limits` | hour | Deletes expired rate-limit counters |
| `purge-jobs` | hour | Deletes `DONE` jobs older than 7 days and dead `scheduled-task` jobs older than 30 days |
| `reconcile-post-counters` | hour | Recounts the like, comment and share counters of posts touched (`updatedAt`) in the last 2 hours and fixes any that drifted (posts another transaction holds locked are skipped until the next run) |
| `reconcile-all-post-counters` | day | The same for every post, in chunks of 500, for drift no service touched the post for (moderation, cascades) |
| `purge-expired-auth` | day | Deletes sessions that expired, and verification or reset tokens that expired or were used, more than 24 hours ago (nothing still usable) |
| `reconcile-tag-usage` | day | Recounts every tag's `usageCount` from its links, in chunks of 500, and fixes the counts that drifted (writes update counts by delta after their transaction commits, so a lost update or a cascade such as account deletion can leave them off; tags another transaction holds locked are skipped until the next run) |
| `purge-email-outbox` | day | Deletes finished outbox emails queued more than 30 days ago (see [Data retention](#data-retention)) |
| `purge-read-notifications` | day | Deletes notifications read more than 180 days ago |
| `purge-audit-log` | day | Deletes audit log entries older than `AUDIT_LOG_RETENTION_DAYS` (365 by default, 183 to 3650; 0 keeps them forever) |
| `purge-resolved-reports` | day | Deletes reports actioned or dismissed more than 365 days ago |
| `purge-handled-support-requests` | day | Deletes contact form requests handled more than 365 days ago |
| `purge-expired-invitations` | day | Deletes pending team invitations that expired (14 days after they were sent, `INVITATION_EXPIRY_DAYS`) more than 30 days ago |
| `purge-report-evidence` | day | Clears the copy of reported content kept on a report (`Report.evidence`) 180 days after the report was resolved, ahead of `purge-resolved-reports` deleting the report itself at 365 days; open reports keep it. Account erasure clears the copies of the erased member's content (PRIV-02) |
| `clear-audit-log-ips` | day | Clears the IP address of audit log entries older than 183 days (the entries follow `purge-audit-log`) |
| `erase-deleted-accounts` | hour | Erases accounts whose deletion grace period (`ACCOUNT_DELETION_GRACE_DAYS`) has ended |
| `purge-orphan-media` | hour | Deletes uploads that nothing has shown for 24 hours, with their files (see [Media storage](#media-storage)) |

- **Ticks.** The worker is the scheduler: every 30 seconds it releases stuck jobs and, for each task, enqueues a `scheduled-task` job for the current slot (`slot start = floor(now / interval) * interval`, aligned to UTC, so hourly tasks are due at every full hour and daily ones at 00:00 UTC). Without a worker, `POST /api/cron/run-jobs` every minute does the same tick and then runs the jobs: **it is the only cron entry a host needs**. The older `notification-emails` and `purge-rate-limits` cron routes still work but are no longer needed.
- **Locking.** The job's dedupe key `schedule:<task>:<slot start>` is unique, so a slot gets exactly one job however many workers or cron calls tick at once. The job runs the task while holding a session-level advisory lock on its name (`pg_try_advisory_lock`, on a dedicated connection), held for the task's whole run and released when it ends, successfully or not. The lock is only as durable as that connection (opened with TCP keep-alive): if it drops mid-run, Postgres frees the lock, the next heartbeat logs `scheduled_task.lock_lost` at error level, and another run could overlap. A run that finds the lock taken (a slow run spilling into the next slot, or a retry) is skipped (logged as `scheduled_task.skipped`, not a failure). While the task runs, a heartbeat refreshes its job's lock every minute, so the 5-minute stuck-job reclaim never hands a live long run to another worker. If the worker crashes, its connection closes and Postgres frees the lock; the job is reclaimed after the lock timeout and retried. Missed slots (no worker running) are not backfilled; the next tick runs the task once.
- **Failures.** A failing task logs `scheduled_task.failed` with the task name and is retried by the queue with backoff; when it is out of attempts its `DEAD` hook logs `scheduled_task.dead` at error level, and the next slot runs it again. `/moderation?tab=jobs` shows each task's interval, last success and, when newer than that success, last failure (derived from its `Job` rows). Failures and dead jobs are also handed to the error reporter and exposed as metrics, with alert rules in [docs/OBSERVABILITY.md](docs/OBSERVABILITY.md).
- **Adding a task:** one entry in `SCHEDULE` (name, interval, description and the function it runs). Tasks must be idempotent (a crash mid-run is retried from the start) and should work in bounded chunks rather than one long statement.

### Data retention

Data that is no longer needed is deleted by the daily scheduled tasks above (the full table, with legal bases and the account deletion flow, is [docs/privacy/retention.md](docs/privacy/retention.md)). Each purge is idempotent and deletes in batches of 1,000 rows (one short statement each), and logs `retention.purged` with the table, the retention and the number of rows deleted; the scheduler also logs each task's result (`scheduled_task.done`). The periods are named constants in `src/server/retention.ts` (and `src/server/auth/purge.ts`, `src/server/jobs/constants.ts`), except the audit log's, which is a deployment policy:

| Data | Kept | Then |
| --- | --- | --- |
| Expired sessions, expired or used sign-in tokens | 24 hours after expiry or use | `purge-expired-auth` |
| Rate-limit counters | until their longest window ends | `purge-rate-limits` |
| `EmailOutbox` rows | 30 days after they were queued, once finished (`SENT`, `LOGGED`, `FAILED`, `SUPPRESSED`, `CANCELLED`). A `QUEUED` row is never deleted while its `send-email` job is pending, running or due for a retry; when an old one whose job is gone or dead is deleted, its still-queued notifications are released for the next digest | `purge-email-outbox` |
| Notifications | unread: kept; read: 180 days after they were read (not while their digest email is still queued) | `purge-read-notifications` |
| Audit log | `AUDIT_LOG_RETENTION_DAYS` days (default 365; `0` keeps it forever; otherwise 183 to 3650, see below); `moderation.*` entries about an account that is still suspended are kept while the suspension lasts | `purge-audit-log` |
| Audit log IP addresses | 183 days (the legal floor below), then cleared; the entry itself follows the row above | `clear-audit-log-ips` |
| Reports | open: kept; actioned or dismissed: 365 days after resolution | `purge-resolved-reports` |
| Contact form requests | open: kept; handled: 365 days after staff marked them handled | `purge-handled-support-requests` |
| Team invitations | pending: expire 14 days after they were sent (`INVITATION_EXPIRY_DAYS`) and are deleted 30 days after that (`EXPIRED_INVITATION_RETENTION_DAYS`); accepted, declined or cancelled: kept as membership history | `purge-expired-invitations` |
| Accounts pending deletion | `ACCOUNT_DELETION_GRACE_DAYS` (default 14) after the request, then erased (none of the purges above touches the account itself) | `erase-deleted-accounts` |
| Background jobs | `DONE`: 7 days; dead `scheduled-task` jobs: 30 days | `purge-jobs` |

**Audit log legal floor.** The audit log is the only lasting record of access to the application (sign-ins and sign-ups, with IP address). Brazil's Marco Civil da Internet (Lei 12.965/2014, art. 15) requires application providers to keep access logs for at least 6 months, so `AUDIT_LOG_RETENTION_DAYS` must be `0` or at least 183: the app refuses to start with a shorter period. Keeping entries longer for evidence or under a legal hold (for example after a report or a court order) is not handled yet: that is MOD-02. Until then, raise the period or set `0` while a hold applies.

### Observability
- **Request ids.** The proxy gives every page and server action request an `x-request-id` (reusing a well-formed one from a load balancer) and echoes it on the response; route handlers get theirs in `handleApi`. Log lines written while handling the request carry it as `requestId` (AsyncLocalStorage, `src/server/observability/context.ts`); log lines of background jobs carry `jobId` and `jobType`.
- **Errors.** Unhandled errors in route handlers, server actions, rendering (`onRequestError` in `src/instrumentation.ts`), jobs, scheduled tasks and the worker are logged and handed to a pluggable error reporter, scrubbed (URLs, addresses and tokens stripped; no headers, cookies or bodies). Browser errors (uncaught errors, unhandled rejections, error boundaries) are sent by `src/instrumentation-client.ts` to the same-origin, rate-limited `POST /api/client-errors`. The built-in reporter (`ERROR_REPORTER=otel`, the default) logs `error.reported`, records the exception on the active OpenTelemetry span and counts `beehub_error_reports_total`; `none` turns it off, and a vendor tracker plugs in with a few lines (docs/OBSERVABILITY.md). No vendor SDK is installed.
- **Tracing.** Opt-in OpenTelemetry: with `OTEL_EXPORTER_OTLP_ENDPOINT` set, `src/instrumentation.ts` starts `@vercel/otel` and Next.js's spans (requests, renders, route handlers, fetches) are exported over OTLP; log lines then carry `traceId`.
- **Metrics.** `GET /api/metrics` (Bearer `METRICS_TOKEN`) serves Prometheus text: request counts and latency, errors by source, job outcomes and durations, DB query time, and queue gauges read from the database (jobs by status, queue lag, each scheduled task's last success).

See [docs/OBSERVABILITY.md](docs/OBSERVABILITY.md) for the log fields, metrics, dashboards, alert rules and how to plug in an error tracker.

### Protection
A nonce-based Content Security Policy (no inline scripts without the per-request nonce) and security headers on every response, same-origin checks on mutating endpoints, user content never rendered as HTML, rate limits stored in Postgres (so they hold across instances), stricter limits and link/mention caps for new or unverified accounts, duplicate-post detection and automatic spam reports to the moderation queue, blocking, reports and an audit log. See `docs/security/`.

Log lines are redacted before they are written (`src/server/security/log-redact.ts`): values under keys such as `email`, `ip`, `password`, `*token*`, `cookie`, `name`, `note`, `body` or `content` become `[redacted]` at any depth, and every other string has email addresses (also percent-encoded), URLs, `token`/`code`/`sig`/`key` parameters, bearer tokens, JWTs and public IP addresses stripped. Errors keep their name, code, message and stack (capped at 2 KB), scrubbed the same way. Add a key to the denylist there when a new log field can carry personal data.

---

## Technology

| Layer | Choice |
| --- | --- |
| Framework | **Next.js 16** (App Router, Cache Components, Server Actions, `proxy.ts`), **React 19**, **TypeScript** |
| Data | **PostgreSQL 16**, **Prisma 7** with the `pg` driver adapter; SQL migrations with CHECK constraints, `citext` and `pg_trgm` |
| Validation | **Zod 4**, shared by forms, actions and services |
| UI | **Tailwind CSS 4** with semantic design tokens; Colmeia components in `src/styles/colmeia.css`; **IBM Plex Sans** for text and **Pixelify Sans** for short headings (self-hosted with `next/font`); pixel-art SVG glyphs plus `lucide-react` icons |
| Images | **sharp**: validation, re-encoding and metadata removal; avatars are drawn as SVG pixel art in code |
| Email | **nodemailer** over SMTP with a database outbox |
| Observability | JSON logs with request ids, Prometheus metrics at `/api/metrics`, opt-in **OpenTelemetry** tracing (`@vercel/otel`), pluggable error reporter |
| Tests | **Vitest** (unit and integration against a real Postgres), **Playwright** (end-to-end, mobile, accessibility with **axe-core**) |
| Delivery | Docker (standalone Next.js output), Docker Compose, GitHub Actions |

---

## Getting started

**Requirements:** Node.js 22+ and PostgreSQL 16+ (the `citext` and `pg_trgm` extensions ship with Postgres).

```bash
cp .env.example .env            # adjust DATABASE_URL if needed
npm install                     # also generates the Prisma client (no .env or database needed)
npm run db:migrate              # apply migrations
npm run db:seed                 # optional: demo data
npm run dev                     # http://localhost:3000
npm run worker                  # second terminal: background jobs (emails, follower, mention and match notifications)
```

### Environment variables

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string (the app role in production) |
| `MIGRATION_DATABASE_URL` | Connection string for `prisma migrate` (the migration role); falls back to `DATABASE_URL`. See [Database connections, roles and shutdown](#database-connections-roles-and-shutdown) |
| `DATABASE_POOL_MAX` / `DATABASE_*_TIMEOUT_MS` | Pool size and connect, statement and idle-in-transaction timeouts per process |
| `APP_URL` | Public base URL (links in emails, metadata). Must be `https://` in production (plain http only on localhost). Its origin is the only one cookie-authenticated API mutations (`/api/uploads`) accept, so it must match the address users browse |
| `ALLOWED_ORIGINS` | Optional comma-separated extra origins accepted by that check, e.g. preview deployments (`https://pr-7.preview.example.com`). Like `APP_URL`, each must be `https://` in production (plain http only on localhost) |
| `SITE_INDEXABLE` | Whether search engines may index this deployment (`true` or `false`; unset or empty means `true`). Set `false` on staging and previews: `robots.txt` then disallows everything, `sitemap.xml` is empty and every page answers `X-Robots-Tag: noindex, nofollow`. See [Search engines](#search-engines) |
| `REQUIRE_EMAIL_VERIFICATION` | Require a confirmed email to publish, apply, connect, message and upload images |
| `SESSION_TTL_DAYS` | Absolute session lifetime (default 30): a session never outlives it, however active |
| `SESSION_IDLE_DAYS` | Idle timeout (default 7): a session unused this long expires; activity slides it forward, up to `SESSION_TTL_DAYS` |
| `TWO_FACTOR_ENCRYPTION_KEY` | 32-byte key (base64 or 64 hex characters, e.g. `openssl rand -base64 32`) that encrypts TOTP secrets at rest. Required in production; development and test use a fixed public key when unset. Never just replace it (existing authenticator enrolments would become unreadable): rotate it as in [docs/PRODUCTION.md](docs/PRODUCTION.md#rotating-two_factor_encryption_key) |
| `TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS` | Only during a key rotation: the old key, still read (never written with) until `npm run security:reencrypt-2fa` has re-encrypted every TOTP secret under the new one. Empty otherwise |
| `ACCOUNT_DELETION_GRACE_DAYS` | Days (1 to 30, default 14) a deleted account can be restored before it is erased; see [docs/privacy/retention.md](docs/privacy/retention.md) |
| `TRUSTED_PROXY_HOPS` | Number of reverse proxies that append to `X-Forwarded-For`; 0 ignores the header (only per-account and site-wide limits apply). Required in production |
| `SUPPORT_EMAIL` | Where people reach you: shown on `/contact` and in security emails, and where the contact form forwards messages. Required in production unless `MAIL_TRANSPORT=log`; must be a real address |
| `ABUSE_EMAIL` / `PRIVACY_EMAIL` / `SECURITY_EMAIL` | Optional team addresses for abuse and takedown notices, LGPD requests and vulnerability reports; each falls back to `SUPPORT_EMAIL` |
| `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile bot challenge on sign-up, password-reset requests and after 3 failed sign-ins for one account from one address, verified server-side (fails closed). Off unless both are set; when on, the CSP also allows `https://challenges.cloudflare.com` |
| `PWNED_PASSWORDS_CHECK` | Reject new passwords found in Have I Been Pwned (k-anonymity range lookup, 2.5 s timeout, fails open). Default `true`; the e2e suite sets `false` |
| `SMTP_URL` / `MAIL_FROM` | Email delivery. Required in production (`MAIL_FROM` must be a real address, not the example default); leave `SMTP_URL` empty in development to use the dev mailbox |
| `MAIL_TRANSPORT` | `log` records emails in the outbox without sending. The only way to run in production without SMTP; for test environments only |
| `MAIL_STORE_BODIES` | `true` keeps sent email bodies, live links included, in the outbox for `/dev/mailbox`. Local development only: off by default, and production refuses to start with it |
| `EMAIL_WEBHOOK_SECRET` | Bearer token for `POST /api/webhooks/email-events` and basic-auth password for `/api/webhooks/email-events/postmark`; empty disables both. In production, at least 32 characters and not a placeholder |
| `EMAIL_WEBHOOK_SIGNING_SECRET` | Provider signing secret (`whsec_...`, Standard Webhooks / Svix) for `POST /api/webhooks/email-events/resend`; empty disables it. A malformed value stops start-up |
| `SUPPORT_EMAIL` | Address members can write to: the `Reply-To` of every email and the "contact support" address in emails and pages. Required in production (a real address, not `*.local` or `example.com`) unless `MAIL_TRANSPORT=log` |
| `UNSUBSCRIBE_SECRET` | HMAC key for the signed one-click unsubscribe links in notification digests (RFC 8058). Required in production unless `MAIL_TRANSPORT=log`: at least 32 characters, not a placeholder. Development uses a fixed public key when empty. Rotating it breaks the links in digests already sent |
| `UPLOAD_DIR` / `UPLOAD_MAX_MB` | Where uploads are stored and their size limit (larger request bodies are rejected with 413 before they are parsed) |
| `UPLOAD_QUOTA_MB` / `UPLOAD_QUOTA_FILES` | Image storage and number of images per member (defaults 200 MB and 1000; `0` disables either); see [Media storage](#media-storage) |
| `STORAGE_DRIVER` / `S3_*` | `local` (default, files under `UPLOAD_DIR`) or `s3` (S3-compatible bucket); see [Media storage](#media-storage). In production, `S3_SECRET_ACCESS_KEY` must not be a placeholder such as `minioadmin` |
| `LOG_LEVEL` | Structured log level |
| `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_*` | Opt-in OpenTelemetry tracing: an OTLP collector URL turns it on; the standard `OTEL_*` variables set protocol, headers, service name and sampling. See [docs/OBSERVABILITY.md](docs/OBSERVABILITY.md#tracing-opentelemetry) |
| `METRICS_TOKEN` | Bearer token for `GET /api/metrics` (Prometheus text); empty disables the endpoint and DB query timing. In production, at least 32 characters and not a placeholder. See [docs/OBSERVABILITY.md](docs/OBSERVABILITY.md) |
| `AUDIT_LOG_RETENTION_DAYS` | Days audit log entries are kept before the daily purge deletes them (default 365; `0` keeps them forever; otherwise 183 to 3650, the minimum being the 6-month legal floor for access logs under Marco Civil art. 15); see [Data retention](#data-retention) |
| `CRON_SECRET` | Protects the cron endpoints (`/api/cron/run-jobs`, the only one hosts without a worker need; the older notification-email and rate-limit routes); empty disables them. In production, at least 32 characters and not a placeholder |
| `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` | Stable Server Actions key for several instances; base64 of 16, 24 or 32 bytes, read at **build** time (see [docs/PRODUCTION.md](docs/PRODUCTION.md)) |
| `WORKER_SHUTDOWN_TIMEOUT_MS` | Longest the worker waits for its current batch on SIGTERM (default 25000) |
| `WORKER_HEARTBEAT_FILE` | File the worker touches on every loop iteration, for a container health check (the worker image sets `/tmp/worker-heartbeat` and is unhealthy after 5 minutes without a touch); unset writes nothing |
| `JOBS_INLINE` | Test environments only (set by the e2e suite): run background jobs in the request right after they are enqueued, so no worker is needed |
| `CSP_REPORT_ONLY` | `true` sends the CSP as report-only (staged rollout); enforced by default. Production refuses any value other than `true`, `false` or empty |

**Rolling out the Content Security Policy** (a manual step for the first production deploy): deploy with `CSP_REPORT_ONLY=true` and let real traffic run. Browsers send every violation to `POST /api/csp-report` (via `report-to csp` and the `Reporting-Endpoints` header), which logs a scrubbed `csp.violation` line (directive, blocked host, route pattern, disposition) and increments `beehub_csp_violations_total{directive,disposition}` on `/api/metrics`. Watch that counter (for example `sum by (directive) (increase(beehub_csp_violations_total{disposition="report"}[1h]))`) and the `csp.violation` log lines, fix what shows up, then remove the variable (or set it to `false`) to enforce the policy; keep watching `disposition="enforce"` afterwards. Browser extensions also trigger reports (blocked host `chrome-extension`, `moz-extension`, ...): ignore those. See `docs/ARCHITECTURE.md`, *Content Security Policy*, and `docs/OBSERVABILITY.md`.

In production (`NODE_ENV=production`) the app and the worker **exit at start-up** on a missing or unsafe setting: an http `APP_URL`, a placeholder or short secret, missing email delivery or `SUPPORT_EMAIL`, an unset `TRUSTED_PROXY_HOPS`, `MAIL_STORE_BODIES`, incomplete S3 settings, an ambiguous `CSP_REPORT_ONLY`. [docs/PRODUCTION.md](docs/PRODUCTION.md) lists every check, where secrets belong and a deployment checklist.

> In development, browse the app at the exact `APP_URL` (default `http://localhost:3000`). Opening it via `127.0.0.1` or a LAN IP sends a different `Origin`, so uploads fail with 403 unless that address is `APP_URL` or listed in `ALLOWED_ORIGINS` (e.g. `ALLOWED_ORIGINS=http://192.168.1.20:3000`).

### Production email

In production the app **refuses to start** unless `SMTP_URL` is set and `MAIL_FROM` is a real address (not `example.com`, `*.local`, `*.test`, ...). Checklist:

1. Choose a transactional provider (Amazon SES, Postmark, Resend, ...) and verify your sending domain.
2. Publish the provider's **SPF** and **DKIM** records and a **DMARC** record (start with `p=none` and read the reports, then tighten).
3. Set `MAIL_FROM` to an address on the verified domain, for example `BeeHub <no-reply@mail.yourdomain.com>`.
4. Set `SMTP_URL` to the provider's SMTP credentials: `smtps://USER:PASSWORD@host:465` (implicit TLS) or `smtp://USER:PASSWORD@host:587` (STARTTLS). URL-encode special characters.
5. Configure the provider to report bounces and complaints (below).
6. Set `SUPPORT_EMAIL` (a mailbox someone reads) and `UNSUBSCRIBE_SECRET` (`openssl rand -base64 32`). Make sure the provider's DKIM signature covers the `List-Unsubscribe` and `List-Unsubscribe-Post` headers (most providers sign them by default), which Gmail and Yahoo require for one-click unsubscribe.
7. `MAIL_TRANSPORT=log` is **only for test environments** (the e2e suite and the local `docker compose` stack set it). It records mail in the outbox and sends nothing, so verification and reset links never reach members.

Production outbox rows keep no email body. Emails are sent by the `send-email` background job, so the **worker (or the `run-jobs` cron) must run** in production, or verification and reset emails stay `QUEUED`. Watch for `FAILED` rows and `send-email` dead jobs on `/moderation?tab=jobs`: they mean the provider refused or was unreachable through every retry (up to about 1.5 hours).

**Unsubscribe (RFC 8058).** Notification digests, the only bulk mail, carry `List-Unsubscribe: <APP_URL/api/email/unsubscribe?token=...>` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`, plus unsubscribe links in the body (one for all notification emails, one per category in the digest). The token is signed with `UNSUBSCRIBE_SECRET` (HMAC-SHA256), names one member and one scope, expires after a year and can only turn email off, so neither the mailbox provider's `POST` nor the `/unsubscribe` page needs a session; `GET` never changes anything, so link scanners cannot unsubscribe anyone. Unsubscribing is idempotent, turns the scope's email preferences off, cancels notifications still waiting for a digest and is audit-logged (`notifications.email_unsubscribed`). Transactional mail (verification, password reset, email change, security notices, account deletion) has no unsubscribe, as the rules allow. Every email has `Reply-To: SUPPORT_EMAIL`.

**Suppression list.** Addresses in `EmailSuppression` (reason `BOUNCE`, `COMPLAINT` or `MANUAL`) are never sent to. This includes transactional security mail (verification, password reset, failed-login alerts): mailing a hard-bounced or complaining address harms the domain's reputation, and the member cannot read it anyway. Skipped mail is recorded in `EmailOutbox` with status `SUPPRESSED`. To lift a suppression after the member fixes their mailbox, delete the row; to block an address by hand, insert it with reason `MANUAL`.

**Bounce and complaint webhooks.** Every endpoint below suppresses permanent bounces and complaints, acknowledges soft bounces and other notifications (opens, deliveries, ...) with `200` without suppressing, and answers `401` without credentials, `403` for wrong ones or when its secret is not configured, `400` for a body it cannot read and `413` above 256 KB. Suppression is idempotent, so provider retries are harmless.

*Generic endpoint (any provider, through a relay).* `POST /api/webhooks/email-events` with `Authorization: Bearer $EMAIL_WEBHOOK_SECRET`:

```json
{ "events": [ { "type": "bounce", "email": "a@b.com", "permanent": true }, { "type": "complaint", "email": "c@d.com" } ] }
```

Only `permanent: true` bounces suppress. Use it for a provider without a native endpoint, for example **Amazon SES**: an SNS topic for bounce and complaint notifications subscribed to a small Lambda that maps `notificationType: "Bounce"` with `bounce.bounceType === "Permanent"` (never `Transient` or `Undetermined`) and each `bounce.bouncedRecipients[].emailAddress` to `bounce` events with `permanent: true`, and `notificationType: "Complaint"` with each `complaint.complainedRecipients[].emailAddress` to `complaint` events.

*Native endpoints (no relay).* `POST /api/webhooks/email-events/<provider>` verifies the provider's own credentials and maps its payload; the mappings live in `src/server/mail/webhook-adapters.ts`, which needs no provider SDK. Adding a provider means adding one adapter there: a verifier (bearer, basic auth or Standard Webhooks signature are provided) and a mapping function, with fixture tests.

- **Postmark** (`/api/webhooks/email-events/postmark`, HTTP basic auth):
  1. Generate `EMAIL_WEBHOOK_SECRET` (`openssl rand -base64 32`), set it on the app and restart.
  2. In Postmark, open the sending server, *Webhooks* > *Add webhook*, and enter `https://<your domain>/api/webhooks/email-events/postmark`.
  3. Under *Basic auth credentials*, enter any username (for example `beehub`) and `EMAIL_WEBHOOK_SECRET` as the password.
  4. Tick the *Bounce* and *Spam complaint* events (others are acknowledged and ignored) and save. *Send test* should get `200`.
  
  Mapping: `RecordType: "Bounce"` with `Type` `HardBounce` or `BadEmailAddress` is a permanent bounce (not `Blocked`, which usually means the receiving server refused the sender, not that the address is dead); `RecordType: "SpamComplaint"` is a complaint; the address is `Email`.
- **Resend** (`/api/webhooks/email-events/resend`, Standard Webhooks / Svix signature):
  1. In Resend, *Webhooks* > *Add endpoint*, enter `https://<your domain>/api/webhooks/email-events/resend` and select `email.bounced` and `email.complained`.
  2. Copy the endpoint's *Signing secret* (`whsec_...`) into `EMAIL_WEBHOOK_SIGNING_SECRET` and restart the app.
  3. The app checks the `svix-signature` (or `webhook-signature`) HMAC over the exact body and refuses timestamps more than 5 minutes from its clock, so keep the server clock synchronised (NTP).

  Mapping: `email.bounced` with `data.bounce.type === "Permanent"` is a permanent bounce; `email.complained` is a complaint; recipients are in `data.to[]`.

Another provider that signs with Standard Webhooks can reuse the `resend` verifier with its own mapping.

### Media storage

Uploaded images (photos, covers, logos, gallery and post images) are written through a small storage interface (`src/server/storage/`: `put`, `get`, `delete`, `stat`). Whatever the driver, they are only ever served by `GET /api/media/…`, which checks `canReadMedia` **before** fetching the object and then streams it; the bucket stays private and no public or signed bucket URL is handed out.

When a member deletes their account, their uploads are erased through the same interface: the `MediaAsset` rows go in the deletion transaction, which also writes `erase-media` [background jobs](#background-jobs) that delete the files, so a storage outage is retried with backoff (for about 10 hours) instead of failing the deletion. A dead `erase-media` job (logged as `media.erase_dead`) keeps the keys of the files still to delete. Once the storage is back, queue the dead jobs again (deleting a file that is already gone is not an error):

```sql
UPDATE "Job" SET status = 'PENDING', attempts = 0, "runAt" = now(), "lastError" = NULL, "updatedAt" = now()
WHERE type = 'erase-media' AND status = 'DEAD';
```

Images an organization or project still shows (logos, covers, gallery images, images of its posts) stay, without an owner.

| `STORAGE_DRIVER` | Where files go | Use it for |
| --- | --- | --- |
| `local` (default) | `UPLOAD_DIR` on the instance's disk | Development, and **single-instance** deployments with a persistent volume (the Docker image uses `/app/storage/uploads`; mount a volume there or uploads are lost on redeploy) |
| `s3` | A private S3-compatible bucket | **Several instances**, or hosts without persistent disks: every instance sees every file and redeploys lose nothing |

S3 settings (production refuses to start with `STORAGE_DRIVER=s3` and no bucket or region):

| Variable | Purpose |
| --- | --- |
| `S3_BUCKET` / `S3_REGION` | Bucket and region (required for `s3`) |
| `S3_ENDPOINT` | Custom endpoint for S3-compatible services; empty for AWS S3 |
| `S3_FORCE_PATH_STYLE` | `true` for `endpoint/bucket/key` URLs (MinIO usually needs it) |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | Static credentials; leave both empty to use the AWS SDK's default chain (IAM role, `AWS_*` variables, profile) |

- **AWS S3**: `S3_REGION` is your bucket's region, no endpoint; grant the app `s3:GetObject`, `s3:PutObject` and `s3:DeleteObject` on `arn:aws:s3:::<bucket>/*` **and `s3:ListBucket` on `arn:aws:s3:::<bucket>`**, and keep Block Public Access on. Without `ListBucket`, S3 answers 403 instead of 404 for missing keys: the migration then fails on every key not yet copied (even with `--dry-run`) and missing media becomes a server error instead of a 404. R2 and MinIO keys with read/write access on the bucket cover this.
- **Cloudflare R2**: `S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com`, `S3_REGION=auto`, and an R2 API token's access key pair.
- **MinIO**: `S3_ENDPOINT=http://minio:9000`, `S3_REGION=us-east-1`, `S3_FORCE_PATH_STYLE=true`.

**Unused uploads and quota.** An image is uploaded before the form that uses it is saved, so some uploads never get attached, and replaced images stop being shown. The hourly `purge-orphan-media` task deletes every `MediaAsset` row older than 24 hours that no profile, organization, project, gallery image, post image or pixel portrait (`sourceKey`) references, then its file and its private original. Attaching an image restarts its 24 hours (and locks its row while the form is saved), so an image is never swept while it is being attached. If a file cannot be deleted, its row is put back and the next run retries it. A deleted account's uploads are not left to the sweep: the deletion erases them at once (see above), and the sweep only picks up the images it kept for an organization or project (now without an owner) once those stop showing them. Both delete a file only when no `MediaAsset` row uses it, and deleting a file that is already gone is not an error, so they never conflict. Every column that stores an upload key must be listed in `src/server/storage/orphans.ts`, or its images are swept. Each member's uploads (attached or not) count against `UPLOAD_QUOTA_MB` and `UPLOAD_QUOTA_FILES`; an upload that would exceed either is rejected with a message, and unused images stop counting once they are swept.

**Moving existing files to S3.** Set the `S3_*` variables (keep `STORAGE_DRIVER=local` for now) and run `npm run storage:migrate -- --dry-run`, then `npm run storage:migrate`. It copies every file referenced by a `MediaAsset` row from `UPLOAD_DIR` to the bucket, skips objects already there with the same size (so it is safe to re-run), and prints a summary (`copied`, `skipped`, `missing`, `failed`; exit code 1 on failures; `--verbose` lists every key). Then switch to `STORAGE_DRIVER=s3`, restart, and run it once more to pick up uploads made in between. Keep the local files until you have checked the site.

### Database connections, roles and shutdown

**Pool and timeouts.** Each process (app server or worker) opens one bounded `pg` pool (`src/server/db.ts`), and every pooled session gets server-side limits, so one slow query or an abandoned transaction cannot hold a connection and its locks forever:

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATABASE_POOL_MAX` | `10` | Most connections one process opens. Keep (app instances + workers) × this below the server's `max_connections`, leaving room for migrations and admin sessions |
| `DATABASE_CONNECT_TIMEOUT_MS` | `5000` | A connection attempt fails after this instead of hanging |
| `DATABASE_STATEMENT_TIMEOUT_MS` | `15000` | `statement_timeout`: Postgres cancels a statement that runs longer (error `57014`) |
| `DATABASE_IDLE_TX_TIMEOUT_MS` | `10000` | `idle_in_transaction_session_timeout`: Postgres ends a session that sits idle inside an open transaction |

For the two session timeouts, `0` = don't set it (the server/role default applies, e.g. the `ALTER ROLE ... SET` values below); `DATABASE_CONNECT_TIMEOUT_MS=0` waits indefinitely. The worker reads the same variables; give it a longer `DATABASE_STATEMENT_TIMEOUT_MS` only if a job really needs one (scheduled tasks should work in bounded chunks instead). Migrations run through the Prisma CLI on their own connection and are not affected.

**Roles.** Run migrations and the app as different database roles: the migration role owns the schema and can change it; the app role can only read and write rows. Point `MIGRATION_DATABASE_URL` at the migration role (it is used by `prisma migrate` and the other Prisma CLI commands, see `prisma.config.ts`) and `DATABASE_URL` at the app role. Without `MIGRATION_DATABASE_URL` the CLI falls back to `DATABASE_URL`, which is what local development and `docker compose` do (both use the `hub` superuser). Create the roles once, as a superuser, on the production database (here `collab_hub`; use your own passwords and database name):

```sql
-- Migration role: owns the database and the public schema, so it can create tables and the
-- citext / pg_trgm extensions (trusted extensions, no superuser needed).
CREATE ROLE beehub_migrator LOGIN PASSWORD 'change-me';
-- App role: rows only. The connection limit is a backstop for DATABASE_POOL_MAX across instances.
CREATE ROLE beehub_app LOGIN PASSWORD 'change-me' CONNECTION LIMIT 100;

ALTER DATABASE collab_hub OWNER TO beehub_migrator;
REVOKE ALL ON DATABASE collab_hub FROM PUBLIC;
GRANT CONNECT ON DATABASE collab_hub TO beehub_app;

\connect collab_hub
ALTER SCHEMA public OWNER TO beehub_migrator;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO beehub_app;

-- Tables and sequences the migration role creates from now on.
ALTER DEFAULT PRIVILEGES FOR ROLE beehub_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO beehub_app;
ALTER DEFAULT PRIVILEGES FOR ROLE beehub_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO beehub_app;

-- An existing database migrated by another role: hand its objects over, then grant on them.
-- REASSIGN OWNED BY hub TO beehub_migrator;   -- run as a superuser, once per old owner
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO beehub_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO beehub_app;
-- The app never reads Prisma's migration history.
REVOKE ALL ON TABLE public."_prisma_migrations" FROM beehub_app;  -- skip on an empty database

-- Defence in depth: the same limits as the app's defaults, even for a client that does not set them.
ALTER ROLE beehub_app SET statement_timeout = '15s';
ALTER ROLE beehub_app SET idle_in_transaction_session_timeout = '10s';
```

Then deploy with `MIGRATION_DATABASE_URL=postgresql://beehub_migrator:…@host/collab_hub` for the migration step only, and `DATABASE_URL=postgresql://beehub_app:…@host/collab_hub` for the app and the worker. Run migrations as `beehub_migrator` from then on, so the default privileges cover every new table. Advisory locks (scheduled tasks) and `pg_trgm` search need no extra grants. Check the split with `psql "$DATABASE_URL" -c 'CREATE TABLE t (id int)'`, which must fail with `permission denied for schema public`.

**Graceful shutdown.** On SIGTERM or SIGINT:

- **App server** (`node server.js` or `next start`): Next.js stops accepting connections and finishes in-flight requests and pending `after()` callbacks. Meanwhile the readiness probe (`/api/health/ready` and its alias `/api/health`) answers `503 {"status":"stopping"}` while liveness (`/api/health/live`) stays 200, so load balancers stop routing to the instance. Once requests have drained, the database pool is closed (`$disconnect`, at most 5 s; `src/server/shutdown.ts`, installed by `src/instrumentation.ts`) and the process exits. Give the platform a grace period of 10 to 30 s before it kills the process (`stop_grace_period` in `docker-compose.yml`, `terminationGracePeriodSeconds` on Kubernetes).
- **Worker** (`npm run worker`): claims no new jobs, finishes the current batch, closes the pool and exits. A batch still running after `WORKER_SHUTDOWN_TIMEOUT_MS` (default 25 s; keep it below the grace period) is abandoned with exit code 1; its `RUNNING` jobs are released by the stuck-job reclaim and retried.

### Demo data

`npm run db:seed` creates demo members, organizations, projects, opportunities, applications, posts, connections and partnerships. All demo accounts use the password `collab-demo-2026`: `ana@demo.collabhub.local` (project and organization owner), `bruno@…` (student), `carla@…`, `diogo@…`, `elena@…`, `farid@…`, `grace@…`, and `morgan@…` (admin; `/moderation` first asks to set up two-factor authentication). The seed is for local development only: it exits with an error unless `DATABASE_URL` points at `localhost`, `127.0.0.1` or `::1`, and also when `NODE_ENV=production` unless `ALLOW_DEMO_SEED=1` (`prisma/seed-guard.ts`).

To review the product with a fuller community around an existing account, run `npm run db:placeholders -- you@example.com`. It fills that account's profile in every field and adds fictitious people, organizations, public and private projects, galleries, opportunities, applications, connections, follows, posts, comments, shares, partnerships, invitations and conversations, all through the service layer. It runs once per database and refuses to run in production.

---

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Development server |
| `npm run build` / `npm start` | Production build / server |
| `npm run start:standalone` | Copies `public` and `.next/static` into `.next/standalone` and runs its `server.js`, the server the Docker image ships (set `PORT`; run `npm run build` first) |
| `npm run typecheck` | Route types + `tsc` |
| `npm run lint` | ESLint |
| `npm test` | Unit and integration tests (uses the database in `.env.test`, or `TEST_DATABASE_URL` when set) |
| `npm run test:coverage` | The same tests with V8 coverage of `src/server` and `src/lib`; fails below the thresholds in `vitest.config.mts` (CI runs it and uploads `coverage/`) |
| `npm run test:e2e` | Playwright end-to-end tests against the standalone production server (`.next/standalone/server.js`, as in Docker) on port 3100 (run `npm run build` first; uses `collab_hub_e2e`) |
| `npm run test:smoke` | Playwright smoke test (`tests/smoke`: home, signup, login, `/api/health`) against an already running production image at `SMOKE_BASE_URL` (default `http://localhost:3000`, e.g. `docker compose up --build`); starts no server and touches no database |
| `E2E_CROSS_BROWSER=1 npx playwright test --project firefox --project webkit` | The account-flow, feed and phone specs on Firefox and WebKit (iPhone 14). CI runs it nightly (`.github/workflows/cross-browser.yml`, or start it by hand from the Actions tab); pull requests stay on Chromium. Needs `npx playwright install firefox webkit` |
| `npm run db:migrate` / `db:migrate:dev` | Apply / create migrations (the partial and trigram indexes exist only in the SQL migrations; if `migrate dev` generates a `DROP INDEX` for one of them, delete that line) |
| `npm run db:seed` / `db:reset` | Demo data (local databases only) / reset the database |
| `npm run admin:bootstrap -- <email>` | Promote an existing, verified account to the first `ADMIN` (refused once any admin exists). In production it runs from the worker image as `node --conditions=react-server dist/admin-bootstrap.cjs <email>` ([docs/deploy/vps.md](docs/deploy/vps.md#9-create-the-first-admin)) |
| `npm run db:placeholders -- <email>` | Fill an account and its surroundings with fictitious data (local only) |
| `npm run notifications:email` | Queue notification email digests now (the scheduler also does it hourly; the worker sends them) |
| `npm run worker` | Background job worker and scheduler (long-running; `JOBS_POLL_MS`, `JOBS_BATCH_SIZE`, `WORKER_SHUTDOWN_TIMEOUT_MS` tune it) |
| `npm run build:worker` | Bundle the worker into `dist/worker.cjs`, and the operator commands into `dist/admin-bootstrap.cjs`, `dist/sign-out-everyone.cjs` and `dist/reencrypt-two-factor.cjs`, for the Docker `worker` image (`node --conditions=react-server dist/worker.cjs`) |
| `npm run storage:migrate [-- --dry-run]` | Copy uploaded files from `UPLOAD_DIR` to the S3 bucket (idempotent; see [Media storage](#media-storage)) |
| `npm run security:sign-out-everyone -- --reason "..." --operator "..." --yes` | Incident response: delete every session (staff included) and audit it; `--dry-run` only counts (see the [incident response runbook](docs/ops/incident-response.md#sign-out-everyone)). In production: `dist/sign-out-everyone.cjs` in the worker image |
| `npm run security:reencrypt-2fa [-- --dry-run]` | Re-encrypt every stored TOTP secret under `TWO_FACTOR_ENCRYPTION_KEY` during a key rotation (idempotent; see [docs/PRODUCTION.md](docs/PRODUCTION.md#rotating-two_factor_encryption_key)). In production: `dist/reencrypt-two-factor.cjs` in the worker image |
| `npm run perf:seed` / `perf:services` / `perf:http` | Large synthetic dataset and performance measurements |
| `npm run perf:summary` | Markdown tables from the `--json` output of `perf:http` / `perf:services` |
| `npm run a11y:audit` / `a11y:summary` | Full accessibility sweep (`docs/audit/a11y`, against a running server with the demo seed) / its summary |
| `node scripts/design/build-pixel-covers.mjs` | Regenerate the procedural pixel-art covers and their catalog entries |
| `scripts/db/backup.sh` / `restore.sh` / `verify-restore.sh` | Back up a database, restore it into an empty one, and check the result (see the [backup runbook](docs/ops/backup-restore-runbook.md)) |

---

## Testing

- **Unit** (`tests/unit`): validation, tags, slugs, matching, the avatar renderer, position and vocabulary catalogs and other pure logic.
- **Integration** (`tests/integration`): services against a real Postgres: auth, social graph, collaboration flows, media access, profile images, the job queue and the scheduler.
- **End-to-end** (`tests/e2e`): signup and email confirmation, profile editing, catalog art and photo upload, posting with images, connections, applications, partnerships, mobile layout, security and accessibility.
- **Accessibility** (`tests/e2e/a11y.spec.ts`, every PR): axe with the WCAG 2.0/2.1 A and AA and 2.2 AA tags on the signed-out pages and on feed, profile, project, messages, a conversation, notifications, settings and search, each in the day and night themes. Serious and critical violations fail the run. A known failure that an open PR fixes may be skipped for that page and rule only, with a TODO naming the issue.
- **Nightly** (`.github/workflows/nightly.yml`, daily and on demand): the full a11y harness (every route, desktop and 360 px, both themes, keyboard and ARIA checks) on the demo seed, and the performance harness on the large dataset (`perf:seed`). Results are uploaded as artifacts and summarized on the run page. Neither harness has thresholds yet, so the job reports findings without failing on them; it fails only when a harness breaks.

Create the `collab_hub_test` and `collab_hub_e2e` databases once (owned by the app user); the test runners apply migrations automatically. End-to-end tests run against the standalone build that ships in the Docker image, where the real rate limits apply; the e2e helpers reset only the signup counter in the e2e database between signups. Integration tests run background jobs explicitly with the `drainJobs()` helper (that is also when emails are sent and their links can be read from the outbox); the e2e server sets `JOBS_INLINE=1` so notifications and emails are processed as soon as the action returns. The e2e build runs in production mode, where outbox rows keep no body, so the e2e signup helper checks that the verification email was queued and confirms the address with a token it issues itself, then signs in.

`npm test` reads `.env.test`, whose default database is `postgresql://hub:hub@localhost:5432/collab_hub_test`. To use another server, port or database without editing that file, set `TEST_DATABASE_URL`; it takes precedence over the `DATABASE_URL` in `.env.test`. End-to-end tests have the matching `E2E_DATABASE_URL`.

```bash
TEST_DATABASE_URL=postgresql://hub:hub@localhost:5434/my_test_db npm test
```

---

## Project structure

```
prisma/                 schema, migrations (constraints, search indexes), demo seed
public/brand/           Bia artwork and the Colmeia catalog (covers, avatars, manifest)
src/app/                routes
  (site)/               landing, terms, privacy
  (auth)/               sign in, sign up, password reset, email confirmation
  (app)/                the product: feed, discover, opportunities, network, messages,
                        notifications, profiles (/u), projects (/p), organizations (/o),
                        management pages, settings, saved, analytics, moderation
  actions/              server actions (session → validate → service → refresh)
  api/                  uploads, media, tag and mention autocomplete, message stream + polling,
                        data export, health, cron
src/server/             domain services: auth, authz, profiles, organizations, projects,
                        opportunities, applications, posts, feed, search, matching,
                        messaging, notifications, partnerships, invitations, moderation,
                        uploads and media
src/lib/                isomorphic code: validation, labels, tags, text, matching engine,
                        art catalog, avatar renderer (avatar/), positions, vocabularies
src/config/             tunable feed, matching and promotion settings
src/components/         shared UI: ui/ primitives, shell (header, rail, theme), colmeia/
                        (pixel glyphs, apiary, blocks), cards, composer, post actions
src/styles/colmeia.css  Colmeia visual language (frames, buttons, portraits, layout)
scripts/                notification emails, performance tools, brand assets, demo data,
                        database backup and restore (db/)
tests/                  unit, integration (Vitest) and e2e (Playwright)
docs/                   architecture, phases, audit, security, operations and design references
```

---

## Deployment and CI

- `TWO_FACTOR_ENCRYPTION_KEY=$(openssl rand -base64 32) docker compose up --build` (or put the key in `.env`, and keep it) starts Postgres, runs migrations once, serves the app on port 3000 (standalone Next.js output, non-root user, container health check on `/api/health/live`) and starts the background job `worker`. Each service uses the Dockerfile target that CI publishes: `runner` (web), `migrate` and `worker`.
- Health probes: `GET /api/health/live` (process up, no database access) for container liveness/restart checks; `GET /api/health/ready` (database reachable and no unfinished migration, answering `{"status":"ok","version":"<git sha>"}` where `version` comes from the web image's `GIT_SHA` build arg, `unknown` outside the image; otherwise 503 with `{"status":"error","db":"unavailable"}` or `{"status":"error","migrations":"pending"}`) for load balancer, uptime and post-deploy smoke checks. `/api/health` is an alias of `ready`.
- Each release publishes three images with one `sha-` tag: `ghcr.io/<owner>/beehub` (web), `beehub-worker` and `beehub-migrate`, all non-root with production dependencies only ([docs/deploy.md](docs/deploy.md#release-images)).
- Deployments must run the worker (the `beehub-worker` image, or `npm run worker`; same environment as the app) or schedule `POST /api/cron/run-jobs` every minute (`Authorization: Bearer $CRON_SECRET`). Either one also runs the [scheduled tasks](#scheduled-tasks); no other cron entry is needed.
- Before the first deploy, follow the checklist in [docs/PRODUCTION.md](docs/PRODUCTION.md). Secrets come from the environment or a git-ignored `.env`, never from `docker-compose.yml`. `deploy/.env.production.example` lists every variable the app validates (a unit test keeps it complete).
- Production database: run migrations as a separate migration role (`MIGRATION_DATABASE_URL`) and the app and worker as a least-privilege app role, and size `DATABASE_POOL_MAX` for the number of processes; see [Database connections, roles and shutdown](#database-connections-roles-and-shutdown). Allow a 10 to 30 s stop grace period for the graceful shutdown.
- For multiple instances: build the image with `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` (a build secret; see docs/PRODUCTION.md), configure `SMTP_URL`, store uploads in a bucket (`STORAGE_DRIVER=s3`, see [Media storage](#media-storage)) or on a volume shared by every instance.
- Backups, point-in-time recovery, restore procedures and drills: [docs/ops/backup-restore-runbook.md](docs/ops/backup-restore-runbook.md). The provider and its PITR settings are not chosen yet.
- Per environment: set `SITE_INDEXABLE=false` on staging and previews so search engines skip them ([Search engines](#search-engines)); roll out the Content Security Policy with `CSP_REPORT_ONLY=true` first and watch the reports sent to `POST /api/csp-report` before enforcing it; and set `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` to turn on the bot challenge on sign-up, password resets and repeated failed sign-ins (see [Environment variables](#environment-variables)).
- Incidents and personal data breaches (LGPD art. 48, ANPD communication): [docs/ops/incident-response.md](docs/ops/incident-response.md).
- GitHub Actions (`.github/workflows/ci.yml`) runs typecheck, lint, unit and integration tests (including the storage contract tests against a MinIO container), the production build and the end-to-end suite on every push to `main` and on pull requests. Its `Migration guard` job (`scripts/ci/check-migrations.mjs`) rejects destructive statements in new migrations unless marked `-- allow-destructive: <reason>`, and edits to migrations already on `main`. Its `worker-image` job builds the worker and migrate images, migrates a throwaway Postgres with one and starts the other. Its `image-smoke` job (`Production image smoke`) builds the web image, migrates a throwaway Postgres with the migrate image, starts the web image in production mode and runs `npm run test:smoke` against it.
- `.github/workflows/nightly.yml` runs the full accessibility sweep and the performance baseline every night and on demand (report only; not a pull request check).
- `.github/workflows/security.yml` gates high and critical npm advisories (with a time-boxed allowlist), reviews new dependencies on pull requests, scans commits for secrets (gitleaks), runs CodeQL, scans the Docker images (web, worker, migrate) with Trivy and attaches SBOMs to each release. Dependabot opens weekly update PRs. Policy, allowlist and the install-scripts decision: [docs/security/supply-chain.md](docs/security/supply-chain.md).
- CI and Security also run on `merge_group`, so a merge queue tests each pull request against the latest `main` before it lands. The checks to mark as required, and the intended branch protection, are listed in [CONTRIBUTING.md](CONTRIBUTING.md#required-checks).
- `.github/workflows/deploy.yml` builds and pushes the images to GHCR after CI passes on `main`, then deploys them to the `staging` environment and, after a reviewer approves, to `production` (the reusable `deploy-environment.yml`, one job per GitHub environment with its own secrets; staging is never indexed and catches all e-mail in a sandbox): over SSH to a VPS running Docker Compose (`deploy/docker-compose.prod.yml` with Caddy for HTTPS, `scripts/deploy/deploy.sh` migrates, health-checks and rolls back; [docs/deploy/vps.md](docs/deploy/vps.md)), and/or through a PaaS deploy hook. Its `deploy-blueprint` CI job renders the production compose file and its staging variant, validates the Caddyfile, checks the staging noindex switch on a running Caddy and runs shellcheck on the deploy scripts. See the [deploy and rollback runbook](docs/deploy.md).

---

## Further documentation

| Document | Contents |
| --- | --- |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Setup, test databases, migration rules, pull request checklist, required checks |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Design decisions |
| [docs/deploy.md](docs/deploy.md) | Deploy pipeline, secrets, rollback and human checklist |
| [docs/deploy/vps.md](docs/deploy/vps.md) | VPS with Docker Compose: provisioning Ubuntu 24.04, first deploy, backups, log retention, rollback |
| [docs/PHASES.md](docs/PHASES.md) | What each delivery phase added |
| [docs/PRODUCTION.md](docs/PRODUCTION.md) | Production configuration: start-up checks, secrets, deployment checklist |
| [docs/AUDIT.md](docs/AUDIT.md) | Production-readiness audit and prioritized gaps |
| [docs/OBSERVABILITY.md](docs/OBSERVABILITY.md) | Request ids, tracing, error reporting, metrics, dashboards and alerts |
| [SECURITY.md](SECURITY.md) | How to report a vulnerability; also served as `/.well-known/security.txt` |
| [docs/security/](docs/security/) | Threat model, authorization matrix, security review, supply-chain scanning |
| [docs/privacy/retention.md](docs/privacy/retention.md) | Retention period of each data category, deletion grace period, terms acceptance records |
| [docs/privacy/ropa.md](docs/privacy/ropa.md) | Record of processing activities (GDPR Art. 30), draft |
| [docs/ops/backup-restore-runbook.md](docs/ops/backup-restore-runbook.md) | Backup and restore runbook, RPO/RTO targets, restore drills |
| [docs/ops/account-recovery.md](docs/ops/account-recovery.md) | Support requests and staff-assisted account recovery: identity verification, what staff may change, audit trail |
| [docs/ops/incident-response.md](docs/ops/incident-response.md) | Incident response and breach notification (LGPD art. 48): severity, roles, first hour, evidence, secret rotation, ANPD and member notices, post-mortem |
| [docs/design/colmeia/README.md](docs/design/colmeia/README.md) | Colmeia visual direction, catalog and implementation notes |
