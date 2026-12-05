# Incident response and breach notification runbook

What to do when something breaks badly or personal data may have leaked: who decides, the first hour, how to keep evidence, how to rotate each secret, and how to tell members and the ANPD. BeeHub runs on one VPS with Docker Compose ([deploy/vps.md](../deploy/vps.md)): `caddy`, `web`, `worker`, the one-off `migrate` and, if bundled, `db`, from `/opt/beehub`. Adapt the commands if the stack moves.

Every host command below assumes you are in `/opt/beehub` with the `dc` alias from [deploy/vps.md, Day-to-day commands](../deploy/vps.md#day-to-day-commands):

```bash
cd /opt/beehub
alias dc='IMAGE_TAG=$(cat state/current-tag) docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env.production'
```

> **Status: draft, written by an engineer, not a lawyer.** The legal parts (LGPD art. 48, Resolução CD/ANPD nº 15/2024, Marco Civil da Internet) summarise our reading of the texts. Every item marked **[COUNSEL]** must be confirmed by counsel before launch, and re-checked when the ANPD changes its rules. Where this document and counsel disagree, counsel wins. Nothing here is legal advice.

## Contents

- [Contacts](#contacts)
- [Severity levels](#severity-levels)
- [Roles](#roles)
- [First hour checklist](#first-hour-checklist)
- [Evidence preservation](#evidence-preservation)
- [Containment: secret rotation](#containment-secret-rotation)
- [Sign out everyone](#sign-out-everyone)
- [Is it a personal data incident? (LGPD triage)](#is-it-a-personal-data-incident-lgpd-triage)
- [Communication plan](#communication-plan)
- [Incident record](#incident-record)
- [Post-mortem template](#post-mortem-template)
- [Known gaps](#known-gaps)

Related: [OBSERVABILITY.md](../OBSERVABILITY.md) (alerts, logs, request ids), [backup and restore runbook](backup-restore-runbook.md), [deploy and rollback runbook](../deploy.md), [VPS deploy](../deploy/vps.md) (deploy, rollback, first admin, log retention), [PRODUCTION.md](../PRODUCTION.md) (where secrets live), [threat model](../security/threat-model.md), [legal texts](../legal/README.md), [retention](../privacy/retention.md), [record of processing](../privacy/ropa.md).

**The promise this runbook keeps.** The privacy policy (`/privacy#security`, source `src/app/(site)/privacy/page.tsx`, *Security* section) says: *"If a security incident may create a relevant risk or damage to you, we will notify you and the ANPD as required by LGPD art. 48."* If this procedure changes in a way that makes that sentence inaccurate, change the policy too (and bump `PRIVACY_VERSION`, see [docs/legal/README.md](../legal/README.md)).

## Contacts

Fill this table before launch, and keep a copy outside the VPS and outside GitHub (a password manager entry or a printed sheet): during an incident either may be unavailable.

| Role | Name | Phone | Email | Backup |
| --- | --- | --- | --- | --- |
| Incident lead (owner) | `[TO FILL]` | `[TO FILL]` | `[TO FILL]` | `[TO FILL]` |
| Encarregado / DPO (LGPD art. 41) | `[DPO NAME]` (same as `src/lib/legal.ts`) | `[TO FILL]` | `[DPO EMAIL]` | `[TO FILL]` |
| Legal counsel | `[TO FILL]` **[COUNSEL]** | `[TO FILL]` | `[TO FILL]` | — |
| VPS provider support | `[HOSTING PROVIDER]` | — | `[support URL / ticket channel]` | — |
| Email provider (SMTP) support | `[EMAIL PROVIDER]` | — | `[TO FILL]` | — |
| Object storage support (if S3 is used) | `[FILE STORAGE PROVIDER]` | — | `[TO FILL]` | — |
| DNS / domain registrar | `[TO FILL]` | — | `[TO FILL]` | — |
| ANPD channel | Electronic form on gov.br/anpd **[COUNSEL: confirm the current URL, login (gov.br account level) and who may file for the company]** | — | — | — |

Members reach us at `[PRIVACY CONTACT EMAIL]` / `[DPO EMAIL]`; someone must read that mailbox daily during an incident.

## Severity levels

Pick the highest level that fits; raise it as you learn more, never lower it before the facts are in.

| Level | Meaning | Examples | Response |
| --- | --- | --- | --- |
| **SEV-1** | Personal data confirmed or likely exposed, or an attacker has (had) access to the host, the database, a secret or a staff account | Database dump leaked; `.env` committed or exposed; admin account taken over; RCE on the app | Incident lead now, day or night. Counsel and DPO the same day. **The ANPD clock may already be running** (see [triage](#is-it-a-personal-data-incident-lgpd-triage)). |
| **SEV-2** | Service down or badly degraded for everyone, or data lost or corrupted, with no sign of exposure | `BeehubDown`; failed migration; database corruption needing a restore; email sending everything twice | Incident lead within 1 hour. Status updates to members if visible to them. |
| **SEV-3** | Partial degradation or a security weakness with no evidence of exploitation | `BeehubQueueStalled`; one feature broken; a vulnerability reported privately | Next working day; ticket. Re-classify as SEV-1 if logs show exploitation. |

Alerts with `severity: page` in [OBSERVABILITY.md](../OBSERVABILITY.md#alerts) start at SEV-2; `severity: ticket` alerts start at SEV-3. A security report, a member saying "someone got into my account" or a leaked secret found by gitleaks starts at SEV-1 until ruled out.

## Roles

A small team will have one person in several roles. Write down who holds each one in the [incident record](#incident-record).

- **Incident lead**: owns the incident until it is closed. Decides severity, containment and when to escalate. Keeps the timeline.
- **Operator**: runs commands on the host. Records each command and its time in the timeline. Does not destroy evidence (see below) without the lead's go-ahead.
- **Communications**: drafts member notices and status updates; nothing goes out without the lead (and, for SEV-1, counsel) approving it.
- **DPO / encarregado**: assesses the LGPD risk with counsel, owns the ANPD communication and the data-subject notice (LGPD art. 41 §2 makes the encarregado the ANPD's contact).
- **Counsel**: decides whether and when to notify, and reviews the wording. **[COUNSEL]**

Escalation: operator or on-call → incident lead → DPO and counsel (SEV-1 always) → providers (VPS, email, storage) when their systems are involved. Until an on-call rotation exists, the incident lead is the owner and the backup in the contacts table.

## First hour checklist

Work through it in order. Write everything in the timeline, with UTC times.

1. **Open an incident record** (copy the [template](#incident-record)): ID `INC-YYYY-NNN`, who noticed, when, how. Note the time someone at the company first had reason to believe personal data was affected: it may start the ANPD deadline. **[COUNSEL]**
2. **Classify** (SEV-1/2/3) and name the roles.
3. **Stop the bleeding without wiping evidence.**
   - Data leaking through a bug: disable auto-deploy first (step 6), then roll back to the previous release on the server ([deploy/vps.md, Rollback](../deploy/vps.md#12-rollback)):
     ```bash
     scripts/deploy/deploy.sh --rollback              # the tag in state/previous-tag, no migration
     scripts/deploy/deploy.sh --skip-migrate sha-1234abc   # or any known good tag
     ```
     If no earlier release is safe, stop the app instead: `dc stop web` (Caddy then answers 502; the worker can keep running unless it is involved, otherwise `dc stop worker` too).
   - Host compromise suspected: snapshot the VPS disk through the provider **before** changing anything ([evidence](#evidence-preservation)), then cut network access (provider firewall) rather than deleting files.
   - Compromised staff account: demote it (`setSiteRole`, from another admin) or suspend it; both revoke its sessions. If the only admin account is the compromised one, [sign out everyone](#sign-out-everyone), take the account back (password reset through its verified email, re-enrol two-factor) or demote it in the database with the incident lead's approval and an audit note, then create a clean admin with the first-admin procedure in [deploy/vps.md, Create the first admin](../deploy/vps.md#9-create-the-first-admin) (the bootstrap, bundled in the worker image as `dist/admin-bootstrap.cjs`, refuses while any admin exists, so demote the compromised account first).
4. **Preserve evidence** (next section): logs, audit log, database snapshot, request ids.
5. **Rotate the secrets that may have leaked** ([table](#containment-secret-rotation)), then [sign out everyone](#sign-out-everyone) if sessions could be abused.
6. **Disable auto-deploy** (Actions > Deploy > Disable workflow) so a merge does not undo containment or a rollback. Re-enable it only after the fix is on `main`.
7. **Check the site is in the state you think it is**: `curl -s https://DOMAIN/api/health/ready` answers 200 with the `version` (short sha) you rolled back or deployed to, and `tail state/deploy-history.log` on the server shows that tag. When a fix ships, the Deploy workflow's smoke check verifies the same readiness and version, then `/`, `/login` and `/terms` with their CSP header ([deploy.md, Pipeline](../deploy.md#pipeline)); a deploy by hand with `scripts/deploy/deploy.sh sha-<short>` checks readiness and version from inside the server and rolls itself back on failure.
8. **SEV-1: call the DPO and counsel**, give them the facts so far, and start the [LGPD triage](#is-it-a-personal-data-incident-lgpd-triage). Do not wait for the investigation to finish.
9. **Status update** to members if they can see the problem (see [communication plan](#communication-plan)).
10. Book the next check-in (every 1 to 2 hours for SEV-1 until contained).

## Evidence preservation

Keep evidence before fixing, as far as containment allows. What you delete cannot be shown to the ANPD, a court or the police.

- **Container logs.** The app and worker write JSON lines to stdout; Docker keeps only 5 x 20 MB per container and drops them when the container is recreated, which every deploy and rollback does. Copy them now, **before** rolling back if containment allows:
  ```bash
  mkdir -p ~/incident/INC-YYYY-NNN
  dc logs --no-color --timestamps web    > ~/incident/INC-YYYY-NNN/web.log
  dc logs --no-color --timestamps worker > ~/incident/INC-YYYY-NNN/worker.log
  dc logs --no-color --timestamps caddy  > ~/incident/INC-YYYY-NNN/caddy-stdout.log
  cp state/deploy-history.log ~/incident/INC-YYYY-NNN/   # which release ran when
  (cd ~/incident/INC-YYYY-NNN && sha256sum * > SHA256SUMS)
  ```
  If logs are shipped to a log store, export the window there too. Filter on `requestId`, `jobId`, `event` ([OBSERVABILITY.md](../OBSERVABILITY.md#request-ids-and-log-context)). Remember a client can choose its own `x-request-id` on `/api/*`: it is a lookup key, not proof.
- **HTTP access logs.** Caddy writes JSON access logs (IP, time, method, path, status) to the `caddy_logs` volume, kept 200 days and mirrored off-site nightly by `scripts/deploy/backup.sh` ([deploy/vps.md, Log retention](../deploy/vps.md#11-log-retention)). Copy the window now, since rotation keeps deleting the oldest files: `docker run --rm -v beehub_caddy_logs:/logs:ro -v ~/incident/INC-YYYY-NNN:/out alpine cp -r /logs /out/caddy-logs` (check the volume name with `docker volume ls`).
- **Host logs** (`/var/log/auth.log`, `journalctl`, the provider's console and firewall logs): copy them the same way.
- **Audit log.** `AuditLog` holds sign-ins, failed sign-ins, role changes, moderation, exports and staff views of personal data, with IP, user agent and `requestId`. Staff see entries at `/moderation`; admins see IPs (that view is itself audited). For the investigation, export the window with SQL as the app role (with the bundled database: `dc exec db psql -U postgres collab_hub`; with a managed one, its console or `psql` with the `DATABASE_URL` from `deploy/.env.production`):
  ```sql
  \copy (SELECT * FROM "AuditLog" WHERE "createdAt" >= now() - interval '30 days' ORDER BY "createdAt") TO 'auditlog.csv' CSV HEADER
  ```
- **Database snapshot.** Run `scripts/deploy/backup.sh` on the server now (dump, uploads, Caddy logs, copied off-site; [deploy/vps.md, Backups](../deploy/vps.md#10-backups-and-the-restore-drill)), or `scripts/db/backup.sh` alone ([backup runbook](backup-restore-runbook.md#the-scripts)), and, where the provider offers it, a disk or instance snapshot. Store it encrypted, off the VPS, with restricted access: it is full of personal data.
- **Stop the retention jobs from deleting evidence.** The worker purges old audit entries (`purge-audit-log`) and clears IPs older than 183 days (`clear-audit-log-ips`) every day ([retention](../privacy/retention.md)). If the incident reaches back near those limits, set `AUDIT_LOG_RETENTION_DAYS=0` (keep forever) in `deploy/.env.production` and run `dc up -d` (Compose recreates the services whose environment changed), and export the older rows now; the IP clearing has no switch, so the export is the only way to keep those IPs. Put the setting back when the incident is closed, and record both changes. **[COUNSEL]**: Marco Civil art. 15 requires keeping application access logs for 6 months and allows a longer preservation on request of the police, the public prosecutor or the ANPD (§2); counsel decides how long incident evidence is kept and on what legal basis.
- **Chain of custody.** For each artefact note who collected it, when, from where, and its SHA-256. Do not edit the originals; work on copies.
- **Access logs are confidential.** Marco Civil art. 10 limits disclosure of connection and access logs: hand them to third parties (including the police) only through counsel or a court order. **[COUNSEL]**

## Containment: secret rotation

Where each secret lives: [PRODUCTION.md, Where secrets live](../PRODUCTION.md#where-secrets-live). On the VPS that is `/opt/beehub/deploy/`: `.env.production` (app and worker, mode 600), `.env.migrate` (the migration role, read only by the `migrate` service) and, with the bundled database, `.env.postgres`. Deploys never overwrite them. The GitHub `production` environment holds the deploy secrets (`VPS_SSH_KEY`, `VPS_HOST`, `VPS_KNOWN_HOSTS`, `VPS_USER`, and `MIGRATION_DATABASE_URL`/`DATABASE_URL` when the workflow migrates). Generate new values with `openssl rand -base64 32`. After changing `.env.production`, recreate both services so they read it: `dc up -d --force-recreate web worker` (they share one environment). The start-up checks refuse placeholders and short values, so a bad new value stops the service with a clear error rather than running insecurely.

Rotate everything the attacker could have read: a leaked `deploy/.env.*` file means every row below.

| Secret | Where | How to rotate | Side effects | Then |
| --- | --- | --- | --- | --- |
| Database passwords (`DATABASE_URL`, `MIGRATION_DATABASE_URL`, bundled `POSTGRES_PASSWORD`) | `deploy/.env.production` (app role), `deploy/.env.migrate` (migration role), `deploy/.env.postgres` (bundled superuser); GitHub secrets if the Deploy workflow migrates | `ALTER ROLE beehub_app WITH PASSWORD '<new>';` and the same for `beehub_migrator` (managed: the provider's console; bundled: `dc exec db psql -U postgres`); update the files and GitHub; recreate web and worker. The `BEEHUB_*_PASSWORD` values in `.env.postgres` are only read when the volume is first created, so update them for the record, not as the change | Brief downtime between the ALTER and the restart | Check `pg_stat_activity` for unknown clients; if the database port was public, close it at the firewall |
| SMTP credentials (`SMTP_URL`) | `deploy/.env.production` | Create new credentials in the email provider's console, update `SMTP_URL`, recreate the worker (it sends the mail), revoke the old ones | Emails queue (`EmailOutbox`) until the worker has the new value; nothing is lost | Check the provider's sending log for mail we did not send (phishing from our domain) |
| S3 keys (`S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`) | `deploy/.env.production` | Issue a new key pair for the bucket, update both, recreate web and worker, delete the old pair | None if done in that order | Review the bucket's access logs for reads or listings by the old key; with `STORAGE_DRIVER=local` there is no key, but the `uploads` volume is on the host |
| `CRON_SECRET` | `deploy/.env.production` | New value, recreate web, update the caller (if a host cron calls `/api/cron/run-jobs`) | Cron calls with the old value get 401 | Empty disables the endpoint, which is fine when the worker runs |
| `EMAIL_WEBHOOK_SECRET` | `deploy/.env.production` and the email provider's webhook settings | New value in both, recreate web | Bounce/complaint events with the old value are refused until the provider is updated | — |
| `METRICS_TOKEN` | `deploy/.env.production` and the Prometheus scrape config | New value in both, recreate web | Scrapes fail until Prometheus is updated (`up` drops, which can fire `BeehubDown`; silence it) | — |
| `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` | Build secret (embedded in the image) and, if set, `deploy/.env.production` | Rebuild the image with a new key ([PRODUCTION.md](../PRODUCTION.md#where-secrets-live)) and redeploy; update or remove the runtime value | Open pages fail their next Server Action ("Failed to find Server Action") until reloaded | Treat old images as containing the old key; delete them from the registry if they leaked |
| `TWO_FACTOR_ENCRYPTION_KEY` | `deploy/.env.production` | Follow [Rotating `TWO_FACTOR_ENCRYPTION_KEY`](../PRODUCTION.md#rotating-two_factor_encryption_key): deploy the new key with the old one as `TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS`, run `security:reencrypt-2fa` (`dist/reencrypt-two-factor.cjs` in the worker image), then remove the previous key | None for members while both keys are deployed; never put the old key back once rows use the new one | The key alone is useless without the `User` table, and the table alone is useless without the key. If **both** leaked, rotation does not change the TOTP seeds: treat them as known and tell affected members to re-enrol two-factor; destroy the retired key's copies once the rotation is done |
| Sessions (`ch_session` cookies) | `Session` table (only SHA-256 hashes) | [Sign out everyone](#sign-out-everyone) | Every member must sign in again | Hashes are not usable as cookies, so a database leak alone does not hand over sessions; sign everyone out when the host, the app or a staff account was compromised, or when in doubt |
| GitHub tokens (`DEPLOY_HOOK_URL`, the GHCR `read:packages` PAT in `~/.docker/config.json` on the server, other PATs) | GitHub environment secrets, VPS | Regenerate in GitHub / the host, update where used (`docker login ghcr.io` again on the server) | Deploys fail until updated | Check the repository's audit log and recent workflow runs; the workflow logs the server in with a short-lived token per deploy, which expires on its own |
| Deploy SSH key (`VPS_SSH_KEY`) | GitHub `production` environment, the deploy user's `~/.ssh/authorized_keys` | New key pair; public key into `authorized_keys`, private key into the secret; remove the old public key | Deploys fail until both sides match | Anyone with this key can run `deploy.sh` with any tag: check `state/deploy-history.log` for deploys nobody ran |
| VPS access (SSH keys, provider console password) | Provider, `~/.ssh/authorized_keys` | Replace keys and passwords, remove unknown keys, enable 2FA on the provider account | — | If root access is suspected, rebuild the VPS from a clean image rather than cleaning it |

Passwords: member passwords are stored as scrypt hashes. A database leak does not reveal them directly, but weak ones can be cracked offline. There is no tool to force a password reset for everyone yet ([known gaps](#known-gaps)); the member notice should tell people to change their password here and anywhere they reused it.

## Sign out everyone

Deletes every session, staff included, and writes one `auth.sessions_revoked_all` audit entry with the count, the reason and the operator (`revokeAllSessions` in `src/server/auth/service.ts`). It is a CLI command on purpose: it must work when the app's own admin pages are not trusted.

The `web` and `worker` images have no sources or `tsx`, but the worker image ships this command bundled as `dist/sign-out-everyone.cjs` (`scripts/build-worker.mjs`, like the first-admin bootstrap). Run it on the server as a one-off container of the **deployed** worker image, with the app's environment ([deploy/vps.md, Operator commands](../deploy/vps.md#operator-commands-in-the-worker-image)):

```bash
cd /opt/beehub
signout() { IMAGE_TAG=$(cat state/current-tag) docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env.production \
  run --rm --no-deps worker node --conditions=react-server dist/sign-out-everyone.cjs "$@"; }

# Count first
signout --dry-run

# Then sign everyone out
signout --reason "INC-YYYY-NNN: <short reason>" --operator "<your name>" --yes
```

It needs no clone, no `npm ci` and no network access beyond the database. On another host, the same is `docker run --rm --env-file <app env file> ghcr.io/<owner>/beehub-worker:sha-<short> node --conditions=react-server dist/sign-out-everyone.cjs ...`. From a laptop checkout that can reach the database, the same is `npm run security:sign-out-everyone -- ...` with the production `DATABASE_URL`, but that puts the production credentials on another machine: prefer the server.

Members can sign in again straight away, so rotate the leaked credential **first**; otherwise the attacker signs in again too. It does not reset passwords or two-factor enrolments.

## Is it a personal data incident? (LGPD triage)

Do this with the DPO and counsel as soon as a SEV-1 is open. Record the reasoning and the decision in the incident record either way: a decision **not** to notify must be documented too.

1. **Was personal data involved?** BeeHub holds names, emails, usernames, profile data (location, skills, links), posts, private messages, uploaded images, IPs and user agents, password and TOTP material (hashed/encrypted), session hashes. See the [record of processing](../privacy/ropa.md).
2. **Was there a security incident?** Any confirmed adverse event affecting confidentiality, integrity, availability or authenticity of that data (unauthorised access, leak, loss, corruption, being unavailable). **[COUNSEL: confirm against the definition in Resolução CD/ANPD nº 15/2024]**
3. **Can it cause relevant risk or damage to the data subjects?** LGPD art. 48 requires communication to the ANPD and to the data subjects when it can. Our reading of Resolução CD/ANPD nº 15/2024 is that an incident is likely to be relevant when it can significantly affect data subjects' interests and fundamental rights **and** involves at least one of: sensitive data, data of children, adolescents or elderly people, financial data, **authentication data** (passwords, two-factor secrets, session tokens), data protected by legal, judicial or professional secrecy, or data at large scale. **[COUNSEL: confirm the criteria and how they apply; note that a leaked `User` table contains authentication data]**
4. **Decide**: notify ANPD and members / notify members only / record internally only. **[COUNSEL]** decides. The internal record is kept in every case.

### Deadlines (all [COUNSEL])

These are our reading; counsel confirms each one and how working days are counted (holidays, from which moment).

| What | Deadline as we read it | Source |
| --- | --- | --- |
| Communication to the ANPD | 3 working days from when the controller becomes aware that the incident affected personal data **and** may cause relevant risk or damage | Resolução CD/ANPD nº 15/2024; LGPD art. 48 ("prazo razoável") |
| Communication to the data subjects | 3 working days, same starting point | Resolução CD/ANPD nº 15/2024 |
| Complementing the ANPD communication with information not available at first | 20 working days from the communication | Resolução CD/ANPD nº 15/2024 |
| Small processing agents (*agentes de tratamento de pequeno porte*) | Possibly double the deadlines | Resolução CD/ANPD nº 2/2022 and nº 15/2024. **[COUNSEL: does the company qualify? Do not rely on it without confirmation]** |
| Keeping the incident record | At least 5 years, including incidents not communicated | Resolução CD/ANPD nº 15/2024 |

If the facts are incomplete when the deadline arrives, communicate what is known and complement later; do not miss the deadline waiting for certainty. **[COUNSEL]**

## Communication plan

Nothing is sent without the incident lead's approval; anything about a personal data incident also needs counsel and the DPO. Keep a copy of every message sent, with its time and recipients, in the incident record.

### Status updates (SEV-1 and SEV-2 visible to members)

There is no status page yet ([known gaps](#known-gaps)). Until one exists, post on the channels members use (`[TO FILL: e.g. a banner or the official social accounts]`). Say what is affected, since when, what members should do (usually nothing), and when the next update comes. Do not speculate about causes or blame a provider before the facts are in.

> **[Status] Investigating**: some members cannot sign in to BeeHub since 14:10 (Brasília time). We are working on it and will update here by 15:00.

### Communication to the ANPD

Filed by the DPO (or someone counsel authorises) through the ANPD's electronic form. **[COUNSEL: confirm the current form, the fields, who files, and whether a power of attorney is needed.]** LGPD art. 48 §1 lists the minimum content, so gather it early:

- the nature of the personal data affected;
- information about the data subjects involved (categories, approximate number);
- the technical and security measures used to protect the data (hashing, encryption, access control; the privacy policy's *Security* section and [ARCHITECTURE.md](../ARCHITECTURE.md) describe them), respecting trade secrets;
- the risks related to the incident;
- if the communication was not immediate, the reasons for the delay;
- the measures adopted, or to be adopted, to reverse or mitigate the effects.

Resolução CD/ANPD nº 15/2024 asks for more detail (for example the dates of the incident and of awareness, the controller's and encarregado's identification, how the incident happened, whether data subjects were told). **[COUNSEL: provide the current checklist of fields.]** Useful sources from this repo: the incident timeline, the audit log export, the [record of processing](../privacy/ropa.md) and [retention](../privacy/retention.md).

### Communication to members (data subjects)

Email each affected member individually where possible (the worker's mail queue can send to many members; a one-off send needs a small script or the email provider's bulk tool **[TO DECIDE]**). If individual contact is not possible, publish a notice. Write it in plain Portuguese (and English, since the UI is English). **[COUNSEL: confirm the minimum content and language.]** Our reading is that it should include:

- what happened and when, in plain words;
- which of their data was affected;
- the risks to them, and what they should do (change the password here and anywhere it was reused, watch for phishing that uses BeeHub's name, re-enrol two-factor if TOTP secrets were exposed);
- what we did and are doing about it;
- the encarregado's contact (`[DPO NAME]`, `[DPO EMAIL]`).

Draft (Portuguese first; counsel reviews before use):

> **Assunto: Aviso de incidente de segurança na BeeHub**
>
> Olá, [nome]. Em [data], identificamos [descrição simples do incidente]. Os dados afetados da sua conta são: [lista]. [Não há indícios de que / É possível que] [risco]. Já [medidas tomadas: encerramos todas as sessões, trocamos as credenciais, corrigimos a falha]. Recomendamos que você [altere sua senha na BeeHub e em outros serviços onde usou a mesma senha; desconfie de mensagens que peçam sua senha]. Comunicamos o incidente à Autoridade Nacional de Proteção de Dados (ANPD). Dúvidas: [nome do encarregado], [e-mail do encarregado].
>
> **Subject: Security incident notice from BeeHub** — Hi [name]. On [date] we found [plain description]. The data affected in your account: [list]. [Risk]. We have [measures]. We recommend that you [actions]. We have reported the incident to Brazil's data protection authority (ANPD). Questions: [DPO name], [DPO email].

### Others

- **Providers** (VPS, email, storage): open a ticket when their systems are involved or when you need their logs.
- **Police / public prosecutor**: only through counsel. Requests for access logs need a court order (Marco Civil arts. 10 and 22). **[COUNSEL]**
- **Press and social media**: one spokesperson (the incident lead), statements approved by counsel.

## Incident record

One file per incident, kept for at least 5 years **[COUNSEL]**, outside the repository (it may contain personal data). Copy this template:

```markdown
# INC-YYYY-NNN: <short title>

- Severity: SEV-? (history: ...)
- Roles: lead ..., operator ..., communications ..., DPO ..., counsel ...
- Detected: <UTC time>, by <who/what alert>
- Awareness that personal data was affected: <UTC time and how> (starts the ANPD clock, per counsel)
- Status: open / contained / resolved / closed

## Timeline (UTC)
- hh:mm  <what happened / what was done, by whom, command run>

## Data and people affected
- Categories of personal data:
- Number of members (estimate and how it was computed):
- Sensitive, children's, financial or authentication data? yes/no, which:

## LGPD decision
- Relevant risk or damage? yes/no, reasoning:
- Decision: notify ANPD + members / members only / internal record only
- Decided by: <DPO, counsel>, on <date>
- ANPD communication: filed <date/time>, protocol number ..., complement due <date>
- Member notice: sent <date/time>, how, to how many

## Evidence
| Artefact | Collected by | When | Location | SHA-256 |

## Containment and recovery
- Secrets rotated (which, when):
- Sessions revoked (audit entry id):
- Code fix / PR:
```

## Post-mortem template

Write it within 5 working days of closing a SEV-1 or SEV-2. Blameless: describe what the system and the process allowed, not who to blame.

```markdown
# Post-mortem: INC-YYYY-NNN <title>

## Summary
Two or three sentences: what happened, impact, duration.

## Impact
- Members affected, features affected, duration
- Data exposed, lost or corrupted (if any)
- Notifications made (ANPD, members) and when

## Timeline (UTC)
Detection, escalation, containment, recovery, communications.

## Root cause and contributing factors

## What went well / what went badly / where we got lucky

## Action items
| Action | Owner | Issue | Due |

## Runbook changes
What in this document was wrong, missing or slow.
```

## Known gaps

- No on-call rotation or paging tool: alert routing is left to the operator ([OBSERVABILITY.md](../OBSERVABILITY.md#left-to-the-operator)). The contacts table is the escalation path until there is one.
- No public status page.
- No "force password reset for everyone" tool, and no built-in way to email all affected members a one-off notice.
- No staff-assisted account recovery for members locked out after an incident ([#176, LAUNCH-10](https://github.com/Pablokaer/BeeHub/issues/176)).
- The published images run only the maintenance scripts bundled into the worker image (`dist/admin-bootstrap.cjs`, `dist/sign-out-everyone.cjs`, `dist/reencrypt-two-factor.cjs`; [deploy/vps.md](../deploy/vps.md#operator-commands-in-the-worker-image)). Any other script needs a checkout of the deployed commit and `npm ci`.

## Human steps before launch

1. Fill the [contacts](#contacts) table and keep an offline copy.
2. Counsel reviews every **[COUNSEL]** item: the relevance criteria, the deadlines and how they are counted, small-agent status, the ANPD form and who files it, the member notice wording, evidence retention, and requests from authorities.
3. Decide the status update channel.
4. Run a tabletop drill (for example "the database dump is on a public bucket"): walk the first hour checklist, do the `--dry-run` of sign out everyone and a `scripts/deploy/deploy.sh --rollback` on staging ([deploy/vps.md, Staging](../deploy/vps.md#staging)), time them, and fix this document.
