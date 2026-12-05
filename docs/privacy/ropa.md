# Record of processing activities (GDPR Art. 30)

> **Status:** draft prepared from the code. The controller must fill in the placeholders (marked `TODO`), and legal counsel should review the legal bases before launch. Keep it in step with the code: a new kind of personal data, a new processor or a new purpose means a new or updated entry here and in [retention.md](retention.md).

## Controller

| Field | Value |
| --- | --- |
| Controller | `TODO`: legal name, address, registration number |
| Contact for privacy requests | `TODO`: address members write to (also shown on `/privacy`) |
| Data protection officer | `TODO`: name and contact, or "not required" with the reason |
| EU representative (Art. 27) | `TODO`: if the controller is outside the EU, otherwise "not applicable" |

## Processors and recipients

| Recipient | Role | Data | Location / transfer safeguard |
| --- | --- | --- | --- |
| Hosting provider (app, worker, PostgreSQL) | Processor | All data below | `TODO`: provider, region, DPA, SCCs if outside the EEA |
| Object storage (`STORAGE_DRIVER=s3`) | Processor | Uploaded images | `TODO`: provider, region, DPA |
| Transactional email provider (`SMTP_URL`) | Processor | Recipient address, email content | `TODO`: provider, region, DPA |
| Other members | Recipients | What the member publishes, within the visibility they choose | Not a transfer |
| Staff (moderators, admins) | Internal | Reports, audit log, job and email status, activation funnel totals | Access limited by role (`docs/security/authz-matrix.md`) |

No data is sold or used for advertising. No third-party analytics or tracking scripts are loaded.

## Processing activities

Retention periods for every activity are in [retention.md](retention.md).

### 1. Accounts and authentication

| Field | Value |
| --- | --- |
| Purpose | Create and secure member accounts; sign-in, sessions, email verification, password reset |
| Legal basis | Contract (Art. 6(1)(b)); legitimate interest in account security (Art. 6(1)(f)) for sessions and sign-in throttling |
| Data subjects | Members |
| Data | Email, username, password hash (scrypt), status, last sign-in, sessions (IP, user agent), hashed one-time tokens, sign-in rate-limit counters (keyed by email and IP) |
| Source | The member; the request (IP, user agent) |
| Recipients | Hosting provider; email provider (verification and reset emails) |

### 2. Terms and policy acceptance

| Field | Value |
| --- | --- |
| Purpose | Prove which version of the Terms of Service and Privacy Policy each member accepted, and when, and that they confirmed the minimum age at signup |
| Legal basis | Legal obligation and legitimate interest in demonstrating the contract's terms (Art. 6(1)(c), 6(1)(f)) |
| Data subjects | Members |
| Data | `termsVersion`, `termsAcceptedAt`, `privacyVersion`, `privacyAcceptedAt`, `ageConfirmedAt`, `ageConfirmedMinimum` on the account; `auth.terms_accepted` audit entries |
| Recipients | Hosting provider |

### 3. Profiles and professional matching

| Field | Value |
| --- | --- |
| Purpose | Show member profiles; recommend people, projects and opportunities from professional signals |
| Legal basis | Contract (Art. 6(1)(b)) |
| Data subjects | Members |
| Data | Display name, headline, bio, location (optional), links, skills, interests, availability, collaboration preferences, experience, education, avatar or photo, visibility settings |
| Notes | Matching uses only the professional signals listed; no special-category data (Art. 9) is requested or inferred |
| Recipients | Other members, within the member's visibility settings; hosting and storage providers |

### 4. Content, messaging and collaboration

| Field | Value |
| --- | --- |
| Purpose | Posts, comments, reactions, direct messages, projects, organizations, opportunities and applications |
| Legal basis | Contract (Art. 6(1)(b)) |
| Data subjects | Members; people mentioned in content |
| Data | Content the member writes or uploads (images re-encoded with metadata such as GPS removed), memberships, applications and their status history |
| Recipients | The audience the member chooses (public, members, connections, conversation participants, project or organization admins) |

### 5. Notifications and email

| Field | Value |
| --- | --- |
| Purpose | In-app notifications and optional email digests; transactional security emails |
| Legal basis | Contract (Art. 6(1)(b)); digests follow the member's per-type email preferences |
| Data subjects | Members |
| Data | Notification text and links, email address, email status, suppression list entries (bounced or complaining addresses) |
| Recipients | Email provider |

### 6. Safety, moderation and security logging

| Field | Value |
| --- | --- |
| Purpose | Keep the platform safe: reports, moderation decisions, blocks, rate limits, audit log of sensitive actions |
| Legal basis | Legitimate interest in safety and security (Art. 6(1)(f)); legal obligations where content must be acted on |
| Data subjects | Members; reported members |
| Data | Reports (reason, details, resolution), audit entries (actor, action, target, IP for 183 days), blocks |
| Recipients | Staff |

### 7. Account deletion and data rights

| Field | Value |
| --- | --- |
| Purpose | Honour access, portability and erasure requests |
| Legal basis | Legal obligation (Art. 6(1)(c); Arts. 15, 17, 20) |
| Data subjects | Members |
| Data | Data export (JSON from Settings → Your data); deletion schedule (`deletionScheduledFor`), restore token, deletion email |
| Notes | Deletion deactivates the account at once and erases it after `ACCOUNT_DELETION_GRACE_DAYS` (default 14); the member can cancel until then |

### 8. Product measurement (activation funnel)

| Field | Value |
| --- | --- |
| Purpose | Measure how many members go from signup to a completed profile, a project or opportunity, an application and an acceptance (PROD-01) |
| Legal basis | Legitimate interest in improving the service (Art. 6(1)(f)) |
| Data subjects | Members |
| Data | `FunnelEvent`: the first time each member reached each step (step and date only; no IP, user agent or content). First-party; no third-party trackers |
| Recipients | Staff, as weekly signup-cohort totals at `/admin/funnel` |
| Notes | Included in the data export; erased with the account |

### 9. Contact form, support and account recovery

| Field | Value |
| --- | --- |
| Purpose | Answer support questions, abuse reports and takedown notices, privacy and security reports; recover accounts whose owners lost their email or second factor (`docs/ops/account-recovery.md`) |
| Legal basis | Legitimate interest in answering people who contact us and in keeping accounts safe (Art. 6(1)(f)); legal obligation for data-rights requests and takedown notices (Art. 6(1)(c)) |
| Data subjects | Anyone who writes, members or not; people named in a takedown notice |
| Data | `SupportRequest`: name, email, subject, message, link to the content concerned (no IP stored; rate-limit counters keyed by IP and email expire within a day). Recoveries: audit entry with the administrator, their IP, the reason and hashes of the old and new address |
| Recipients | Staff; email provider (the request is forwarded to the team mailbox) |
| Retention | Open requests until handled, then 365 days (`purge-handled-support-requests`); the team mailbox follows its own retention; recovery audit entries follow `AUDIT_LOG_RETENTION_DAYS` |

## Security measures (Art. 32)

Summarized from `docs/security/`: passwords hashed with scrypt; session and one-time tokens stored only as SHA-256; HTTP-only, `SameSite=Lax`, `Secure` cookies; TLS in production; Content Security Policy and security headers; same-origin checks on mutating endpoints; authorization checked in every service; rate limits stored in Postgres; uploads re-encoded and served only after an access check; production email bodies never stored; staff-visible error text stripped of addresses, URLs and tokens.

## Review

| Date | Change | By |
| --- | --- | --- |
| 2026-12-04 | First draft from the code (PRIV-03) | `TODO` |
