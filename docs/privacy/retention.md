# Data retention

How long BeeHub keeps each category of data, and what deletes it. Every period below is enforced by code; none relies on someone remembering to clean up. The scheduled tasks are listed in `src/server/jobs/schedule.ts` and run by the worker (or `POST /api/cron/run-jobs`); their last success and failure are on `/moderation?tab=jobs`.

> **Status:** proposed periods, to be confirmed by the controller and legal counsel before launch. Changing a period means changing the constant named in the table and this document together.

## Retention table

| Category | Data | Kept for | Enforced by |
| --- | --- | --- | --- |
| Account | `User` (email, username, password hash, status, last sign-in, accepted terms versions) | Until the member deletes the account, plus the deletion grace period | `erase-deleted-accounts` (hourly), `eraseAccount` in `src/server/auth/service.ts` |
| Account pending deletion | Everything the account holds, hidden (status `DEACTIVATED`) | `ACCOUNT_DELETION_GRACE_DAYS` (default 14, at most 30) after the request | `erase-deleted-accounts` (hourly) |
| Deleted account tombstone | `User` row with no personal data (placeholder email and username, no password, no terms records), kept so other members' history keeps valid references | Indefinitely | None needed |
| Profile and CV | `Profile`, `Experience`, `Education`, `UserTag`, `Handle`, notification preferences | Until the member removes it or deletes the account | Account erasure |
| Content | Posts, comments, reactions, saved posts, applications, messages sent | Until the member deletes it or deletes the account | Member actions; account erasure |
| Relationships | Follows, connections, blocks, memberships, invitations received | Until removed or the account is deleted | Member actions; account erasure |
| Sessions | `Session` (IP, user agent, timestamps) | Session lifetime (`SESSION_TTL_DAYS`, default 30) plus 24 hours | `purge-expired-auth` (daily), `src/server/auth/purge.ts` |
| Sign-in tokens | `AuthToken` (verification, reset and restore links, hashed) | Until used or expired, plus 24 hours | `purge-expired-auth` (daily) |
| Email records | `EmailOutbox` rows that are finished (sent, logged, suppressed, cancelled or failed): recipient, subject, status | 30 days after they were queued (`EMAIL_OUTBOX_RETENTION_DAYS`); a queued row is kept while its send job may still run | `purge-email-outbox` (daily), `src/server/retention.ts` |
| Product measurement | `FunnelEvent` (step and date the member first reached it) | Until the account is deleted | Account erasure |
| Notifications | `Notification` | Read: 180 days after they were read (`READ_NOTIFICATION_RETENTION_DAYS`); unread ones, and those waiting on their digest email, are kept | `purge-read-notifications` (daily) |
| Security log IPs | `AuditLog.ip` | 183 days (`AUDIT_LOG_IP_RETENTION_DAYS`, the 6-month floor for access logs under Marco Civil art. 15), then cleared | `clear-audit-log-ips` (daily) |
| Security and moderation log | `AuditLog` entries | `AUDIT_LOG_RETENTION_DAYS` (default 365; `0` keeps them forever; otherwise at least 183); `moderation.*` entries about an account that is still suspended are kept until the suspension ends. The table is append-only: younger than 180 days, an entry can't be deleted, only redacted | `purge-audit-log` (daily) |
| Reports | `Report` once actioned or dismissed | 365 days after resolution (`RESOLVED_REPORT_RETENTION_DAYS`); open reports until resolved | `purge-resolved-reports` (daily) |
| Contact form requests | `SupportRequest` (name, email, message, link sent through `/contact`) | Open: until staff mark them handled; handled: 365 days after that (`HANDLED_SUPPORT_REQUEST_RETENTION_DAYS`). The copy forwarded to the team mailbox follows the mailbox's own retention | `purge-handled-support-requests` (daily) |
| Expired team invitations | `Invitation` still pending past its expiry (invitee, inviter, role, title, message) | Expire 14 days after they were sent (`INVITATION_EXPIRY_DAYS`), then deleted 30 days later (`EXPIRED_INVITATION_RETENTION_DAYS`); answered or cancelled ones follow "Relationships" | `purge-expired-invitations` (daily), `src/server/retention.ts` |
| Appeals | `Appeal` (the member's message, outcome and reviewer's note) and the suspension reason on `User` | Until the account is deleted (no scheduled purge yet: see open items) | Account erasure (`eraseTraces`) |
| Moderation evidence | `Report.evidence`: staff-only copy of the reported content (author, text, creation time, status), taken when the report is filed (MOD-02). Survives the content's deletion or removal; cleared when the author's account is erased (PRIV-02) | Open reports until resolved; then 180 days after resolution (`REPORT_EVIDENCE_RETENTION_DAYS`, never longer than the report itself) | `purge-report-evidence` (daily), `src/server/retention.ts` |
| Rate-limit counters | `RateLimit` (keys may contain an IP or email) | Until their window ends | `purge-rate-limits` (hourly) |
| Background jobs | `Job` rows (payloads reference rows by id only) | `DONE`: 7 days; dead scheduled tasks: 30 days | `purge-jobs` (hourly) |
| Suppressed addresses | `EmailSuppression` (bounced or complaining addresses) | Indefinitely, so we never mail them again; deleted by hand on request | Manual |
| Uploaded media | `MediaAsset` rows and files | Until the content or account they belong to is deleted; uploads nothing shows are deleted after 24 hours. Images an organization or project still shows stay with it after their uploader's account is erased | `purge-orphan-media` (hourly), `eraseMedia` in `src/server/auth/erasure.ts` |

## Deletion grace period

1. A member deletes their account from **Settings → Your data**, confirming with their password.
2. The account is deactivated at once (hidden everywhere, all sessions signed out) and `User.deletionScheduledFor` is set `ACCOUNT_DELETION_GRACE_DAYS` ahead. An email with a restore link (`/restore-account?token=…`, valid until that time) is queued.
3. Until then, the member keeps the account by using the link or simply signing in (`auth.deletion_cancelled` in the audit log). Each runs as one transaction under the account's row lock that re-checks the account is not erased: the link's token is consumed, the schedule cleared and the account reactivated together, or nothing changes. A sign-in that cancels a deletion also emails the member (`deletion-cancelled`), in case it was not them.
4. Once the time passes, the hourly `erase-deleted-accounts` task erases the account (`auth.account_deleted`), so erasure happens up to an hour after the scheduled time. The restore link expires exactly at the scheduled time, but signing in still keeps the account until the task has actually erased it: a sign-in in that window cancels the deletion like one during the grace period. The erasure takes the same lock and re-checks the schedule, so whichever of a sign-in (or restore) and the erasure locks first wins; a sign-in that loses fails like a wrong password, and a link that loses reports itself expired.
5. None of the retention purges touches an account, pending deletion or not: they only delete finished emails, read notifications, resolved reports, old audit entries and spent sessions and tokens. A restore token expires at the scheduled time, so `purge-expired-auth` removes it only after the grace period; the deletion email's outbox row is kept 30 days, so it cannot vanish before its job sends it.
6. During the grace period the account counts as unavailable everywhere else: in a conversation the other member sees "Unavailable member" and can't send messages. Once the account is erased, its participant rows are removed and the conversation stays readable to the other member as "Deleted member", read-only. Restoring the account makes it available again with its conversations intact.
7. Requesting the deletion drops any pending email change (its confirmation link stops working), so the restore link and the erasure always concern the address the account had when the deletion was requested. A "this wasn't me" link from an earlier email change still works during the grace period, as it secures the account.
8. A moderator lifting a suspension from an account whose deletion is pending returns it to `DEACTIVATED`, not `ACTIVE`; the deletion goes ahead unless the member restores it.

## Terms acceptance records

`User.termsVersion` / `termsAcceptedAt` and `privacyVersion` / `privacyAcceptedAt` record the versions of the Terms of Service and Privacy Policy each member accepted, and when. The current versions are `TERMS_VERSION` and `PRIVACY_VERSION` in `src/lib/legal.ts`, shown on `/terms` and `/privacy`.

- Signing up records the current versions (the sign-up form states that creating an account accepts them).
- When a version is bumped, or for accounts created before these records existed, signed-in members see a notice under the top bar until they accept (`auth.terms_accepted` in the audit log, with the versions).
- Signing up also records the age attestation (LAUNCH-11): `ageConfirmedAt` (same time as the acceptance) and `ageConfirmedMinimum` (`MINIMUM_AGE` at the time). Accounts created before it have nulls.
- Erasure clears the records along with the rest of the account.

## Open items

- Moderation evidence (`Report.evidence`) is cleared on erasure; whether to keep it after erasure on legitimate-interest grounds, and its 180-day period, await legal review.
- Every period in the table awaits confirmation by the controller and counsel (see the status note above); the Privacy Policy shows them as `[TO CONFIRM: …]` placeholders in `RETENTION` (`src/lib/legal.ts`) until then.
- A scheduled purge for resolved appeals (like `purge-resolved-reports`).
- Backups: database and bucket backups keep deleted data until the backup itself expires. Set the backup retention (suggested: 30 days) and record it here.
