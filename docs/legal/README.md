# Legal texts (Terms of Service, Privacy Policy)

Status: **draft, pending legal review** (issue #7, INFRA-05). The texts were drafted from the code as of `c32a53c` by an engineer, not a lawyer. They must not be treated as final until counsel signs off.

| Text | Page | Source |
| --- | --- | --- |
| Terms of Service | `/terms` | `src/app/(site)/terms/page.tsx` |
| Privacy Policy | `/privacy` | `src/app/(site)/privacy/page.tsx` |
| Versions, effective dates, review flag, all placeholders | — | `src/lib/legal.ts` |
| Layout (status line, version, table of contents) | — | `src/components/legal/legal-document.tsx` |

Placeholders render highlighted on both pages so reviewers can spot them. `tests/unit/legal.test.ts` fails if `LEGAL_REVIEWED` is set to `true` while any placeholder in `src/lib/legal.ts` is still unfilled.

## Placeholders to fill (all in `src/lib/legal.ts`)

**Operator / controller (`LEGAL_ENTITY`)**

- `[COMPANY LEGAL NAME]`, `[CNPJ]`, `[REGISTERED ADDRESS]`
- `[LEGAL CONTACT EMAIL]` — general/legal contact (Terms)
- `[PRIVACY CONTACT EMAIL]` — privacy questions (may be the same as the DPO email)
- `[DPO NAME]`, `[DPO EMAIL]` — encarregado (LGPD art. 41)
- `[MODERATION / APPEALS EMAIL]` — where users contest moderation decisions

The public `/contact` page and the emails do not read these placeholders: they read `SUPPORT_EMAIL`, `ABUSE_EMAIL`, `PRIVACY_EMAIL` and `SECURITY_EMAIL` from the environment (`src/lib/contact.ts`). When filling in the values above, set the matching environment variables to the same addresses, for example `PRIVACY_EMAIL` to the privacy or DPO address.
- `[FORUM CITY/STATE]` — court venue in the Terms
- **Minimum age** — `MINIMUM_AGE` (default `18`) with `MINIMUM_AGE_CONFIRMED = false`. 18 is recommended (paid work opportunities; avoids LGPD art. 14 parental-consent rules). Until counsel confirms the age and `MINIMUM_AGE_CONFIRMED` is set to `true`, the pages show `[MINIMUM AGE: 18 — pending counsel review]` and it counts as an unfilled placeholder. The signup checkbox uses `MINIMUM_AGE` either way.

**Processors (`PROCESSORS`)** — none chosen yet

- `[HOSTING PROVIDER]`, `[HOSTING REGION / COUNTRY]`
- `[DATABASE PROVIDER]`, `[FILE STORAGE PROVIDER]` (uploads live on the app server's disk, `UPLOAD_DIR`, or in an S3-compatible bucket, per `STORAGE_DRIVER`)
- `[EMAIL PROVIDER]` (SMTP, `SMTP_URL`)
- `[CDN PROVIDER, IF ANY]`, `[LOGGING / MONITORING PROVIDER, IF ANY]`, `[BACKUP PROVIDER]`
- `[TRANSFER MECHANISM — e.g. ANPD standard contractual clauses]` — only if any processor is outside Brazil

Remove rows from the processor table in the privacy page for services that are not used.

**Retention (`RETENTION`)** — pre-filled with the periods the retention jobs enforce today ([docs/privacy/retention.md](../privacy/retention.md)); each stays a bracketed `[TO CONFIRM: …]` placeholder until the owner and counsel confirm it. To publish a value, remove the brackets and the `TO CONFIRM:` prefix. To change a period, change its constant, `retention.md` and `RETENTION` together.

| Key | Pre-filled period | Enforced by |
| --- | --- | --- |
| `securityLogs` (`AuditLog`, incl. IP) | IPs 183 days (Marco Civil art. 15 floor); entries 365 days, longer while a related suspension is in force | `AUDIT_LOG_IP_RETENTION_DAYS`, `AUDIT_LOG_RETENTION_DAYS` (default 365) |
| `expiredSessions` (`Session`) | 24 hours after expiry | `purge-expired-auth` |
| `rateLimits` (`RateLimit`, keyed by email/IP) | Until the window ends | `purge-rate-limits` |
| `emailRecords` (`EmailOutbox`) | 30 days after queueing | `EMAIL_OUTBOX_RETENTION_DAYS` |
| `notifications` (`Notification`, incl. comment, reply and mention snippets left in other members' inboxes after a deletion; message notifications carry no excerpt) | 180 days after being read; unread kept | `READ_NOTIFICATION_RETENTION_DAYS` |
| `moderation` (`Report`, `Report.evidence`) | 365 days after resolution; evidence 180 days | `RESOLVED_REPORT_RETENTION_DAYS`, `REPORT_EVIDENCE_RETENTION_DAYS` |
| `deactivated` (accounts pending deletion) | The 14-day grace period, then erased | `ACCOUNT_DELETION_GRACE_DAYS` |
| `mediaAfterDeletion` (`MediaAsset` rows and files) | Deleted at erasure; images an organization or project still shows stay with it | `eraseMedia` (`src/server/auth/erasure.ts`) |
| `backups` | Not set yet (suggested 30 days) | The backup provider |

If a deployment overrides `AUDIT_LOG_RETENTION_DAYS` or `ACCOUNT_DELETION_GRACE_DAYS`, update the matching text.

Already enforced in code and stated as facts: session lifetime 30 days, verification link 48 h, password reset link 1 h, account deletion grace period 14 days (`ACCOUNT_DELETION_GRACE_DAYS`; update `RETENTION.deletionGracePeriod` if a deployment changes it). The session lifetime comes from the `SESSION_TTL_DAYS` env var (default 30): if a deployment sets another value, update `RETENTION.session` in `src/lib/legal.ts` to match.

## Statements that depend on open work

Done since the draft was written, and now stated in the texts: account deletion deletes uploaded images (PRIV-02, #24), the retention jobs run (PRIV-03 / DATA-01, #25), and Terms and Privacy acceptance is recorded with its version (#26).

The draft describes the product as it is, but some sentences only stay true if these items land (or the text is adjusted):

- **MOD-01** — the Terms promise that users can contest moderation decisions by email. There is no in-product appeal or author notification yet; make sure someone answers that mailbox.
- **Location in matching** — `src/server/matching.ts` uses the profile location for match scores even when *Show my location* is off, and the match reason ("Based near …") can reveal it to the opportunity's managers. The policy discloses this; consider changing the code instead and then removing that sentence.
- **Minimum age** (LAUNCH-11, #177) — signup requires a checkbox "I am at least `MINIMUM_AGE` years old" (no date of birth is collected), checked by `signupSchema` and again in `signup()`. The time and the age confirmed are stored on the User row (`ageConfirmedAt`, `ageConfirmedMinimum`), included in the data export and erased with the account. Counsel should confirm: the age itself; whether a checkbox is enough or a date of birth is needed; and what to do with accounts created before the checkbox existed (their `ageConfirmedAt` is null; nobody is asked to confirm after the fact today). The Terms "Eligibility" and Privacy "Minimum age" sections are marked `COUNSEL REVIEW (LAUNCH-11)` in the source.
- **Cookie notice** — only strictly necessary storage is used today (`ch_session`, `ch_flash`, `ch-theme`). Introducing any non-essential cookie requires a consent notice and an update to the cookie table.

## Human steps before launch

1. Legal counsel reviews both texts (LGPD, Marco Civil, CDC; GDPR if EU users are targeted) and the points above.
2. Fill every placeholder in `src/lib/legal.ts`; delete unused processor rows.
3. Set `TERMS_VERSION` / `PRIVACY_VERSION` (e.g. `1.0`) and the effective dates to the publication date.
4. Set `LEGAL_REVIEWED = true` — this removes the "Draft — pending legal review" line from both pages. Run `npm test`: it fails if any placeholder is left.
5. Consider publishing a Portuguese version (the UI is English today; Brazilian consumers may be entitled to terms in Portuguese — ask counsel).
6. The policy's breach-notification promise (*Security* section: "we will notify you and the ANPD as required by LGPD art. 48") is carried out by the [incident response runbook](../ops/incident-response.md). Counsel confirms its **[COUNSEL]** items (deadlines under Resolução CD/ANPD nº 15/2024, the ANPD form, the member notice) and the notification contacts; if the procedure changes, keep the policy sentence true.
7. For later changes: bump the version and effective date, and notify users of material changes. Signed-in members are asked to accept the new version automatically (see [Terms acceptance records](../privacy/retention.md#terms-acceptance-records)).
