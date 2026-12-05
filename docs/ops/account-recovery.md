# Support requests and account recovery runbook

Status: introduced by LAUNCH-10 (#176). Audience: staff who answer the team mailboxes, and the administrators who run account recoveries.

This runbook covers:

- where requests arrive;
- how to verify the identity of someone who can no longer sign in;
- what staff may and may not change;
- how to run the recovery tool;
- what the audit trail records.

**The core rule: a human verifies identity out of band, and only then does the tool execute the reset.** The tool never decides who someone is. It has no "verified" shortcut: no security questions, no codes sent by staff, no matching on a name or a profile detail. If you are not sure, the answer is no.

## 1. Where requests arrive

| Channel | Where | Notes |
| --- | --- | --- |
| Contact form | `/contact`, forwarded by email to the address of its category, and listed for staff at `/moderation/support` | Anyone can write, member or not. Rate-limited per client address and per sender address. Bot protection: honeypot today; the challenge from PR #155 plugs into `src/server/security/bot-check.ts`. |
| Support | `SUPPORT_EMAIL` | General help and account recovery. Required in production. |
| Abuse and takedown | `ABUSE_EMAIL` (falls back to `SUPPORT_EMAIL`) | Notices from non-members (Marco Civil da Internet art. 19 and 21). Members also use the in-app **Report** button, which feeds `/moderation`. |
| Privacy | `PRIVACY_EMAIL` (falls back to `SUPPORT_EMAIL`) | LGPD art. 18 requests; the DPO named in the Privacy Policy (art. 41). |
| Security | `SECURITY_EMAIL` (falls back to `SUPPORT_EMAIL`) | Vulnerability reports. |

Each message gets a short reference (the last 8 characters of its id, shown to the sender and in the forwarded subject). Reply from the team mailbox, never from a personal one. After replying, mark the request **handled** at `/moderation/support`. Handled requests are deleted 365 days later (`purge-handled-support-requests`); the copy in the team mailbox follows that mailbox's own retention.

The app never emails the address a sender typed: a form that mails arbitrary addresses would be a spam relay. The first message the sender receives is your reply.

## 2. Which path fits

| Situation | What to do | Staff tool needed? |
| --- | --- | --- |
| Forgot the password, still has the email inbox | Point them to `/forgot-password`. | No |
| Lost the authenticator, still has recovery codes | Point them to "Use a recovery code" on the sign-in page, then Settings → Security to enrol again. | No |
| Lost the authenticator **and** every recovery code, still has the email inbox | Verify identity (section 3), then **turn off two-factor** with the tool. | Yes |
| Lost access to the email inbox (left a job, deleted address, inbox hijacked) | Verify identity (section 3) with extra care, then **replace the email address** with the tool. If they also lost the second factor, do both in one recovery. | Yes |
| Someone changed the account's email without the owner's consent, within the last 7 days | The owner uses the "this wasn't me" link in the notice sent to the previous address. That link restores the address, signs everyone out and turns two-factor off. | Only if the link expired |
| Suspended account | Not a recovery case. Moderation decides; a suspended account can't be recovered. | No |
| The requester is an administrator asking about their own account | Another administrator handles it. The tool refuses to run on your own account. | Yes, by someone else |

## 3. Identity verification

Verify **before** opening the recovery tool. The requester cannot sign in, so everything they tell you is a claim. Account takeover by social engineering of support staff is the attack this section exists for.

### 3.1 What counts as evidence

Collect **at least two independent signals**. At least one of them must come from a channel the requester did not choose.

1. **Control of the address on file.** The strongest signal. If the requester still has the account's email inbox (the lost-second-factor case), ask them to write to you **from that address**. Better still, reply to the address on file, never to a new one they give you, and ask them to answer that reply. A message arriving *from* an address can be spoofed; an answer to a message you sent *to* it cannot easily be.
2. **Facts only the owner would know**, that are **not visible** to other members or the public, and that you check against the database yourself:
   - roughly when the account was created and when it was last used;
   - the names of private projects or organizations they belong to;
   - people they messaged recently;
   - the approximate date they turned on two-factor authentication.

   Never read these facts out. Ask open questions and compare the answers.
3. **A known relationship.** An organization admin on the platform, whom you contact yourself through the platform or a channel you already know, confirms the requester is the person they work with. Do not accept a contact the requester hands you.
4. **For high-value accounts** (staff, organization owners, accounts with many members or private data): a live video call, with the requester shown alongside public material that matches the profile, plus one of the signals above. Record that the call happened, not the recording itself.

### 3.2 What never counts

- Knowledge of public profile data (name, headline, photo, projects, posts).
- A message sent from a new address, a social network account or a phone number not already linked to the person.
- Urgency, anger, threats, a claimed title ("I'm the CEO"), or a story that discourages checks.
- Screenshots of the account, or of emails "from" the platform. These are trivial to fake.
- A request relayed by a third party, unless section 3.1 point 3 applies.

### 3.3 Red flags: stop and escalate to a second administrator

- The account was recovered before. The tool lists earlier recoveries with their reasons.
- A recent email change, password change or many failed sign-ins (the audit log tab of `/moderation`).
- The requester wants the address changed to a free webmail address that has no connection to them.
- Pressure to skip steps, or to act outside working hours "right now".
- The requester asks you for a password, a code or a recovery code, or offers theirs.

### 3.4 What you must never do

- Ask for, or accept, the member's password, an authentication code or a recovery code.
- Set, choose or tell anyone a password. The member sets their own from the emailed link.
- Send the reset link yourself, or to any channel other than the account's address.
- Recover your own account, or an account you have a personal stake in.
- Copy identity documents into tickets, chat or the reason field. If a document had to be shown, write "ID checked on a video call", not its number. LGPD data minimization applies.

## 4. Running the recovery

Requires an `ADMIN` account with two-factor authentication on. Moderators can read support requests, but they can't open the recovery tool.

1. Open `/moderation/recovery`. It also asks for a step-up code if your last one is older than 15 minutes.
2. Find the account by **exact** username or email. There is no partial search.
3. Review the account panel:
   - status;
   - whether two-factor is on;
   - sessions and last sign-in;
   - pending email change;
   - **earlier recoveries**.
4. Choose what to recover:
   - **Turn off two-factor authentication**: lost authenticator and codes;
   - **Replace the email address**: lost inbox. Enter only an address you have confirmed belongs to the requester, ideally one from which they answered your message;
   - both.
5. Write the **reason**, at least 20 characters. Include:
   - the ticket reference;
   - the path from section 2;
   - which signals from section 3.1 you checked, and when.

   Example: `Ticket #4F2A91C3. Lost device and codes. Replied to address on file, owner answered 2026-12-05; confirmed private org name and creation month.`
6. Type the member's username to confirm the target. Tick the identity confirmation.
7. Enter a **fresh code** from your authenticator, or one of your recovery codes. Each recovery needs its own code, checked and audited as a step-up before anything changes.
8. Submit. Then reply to the requester: tell them a link to set a new password was sent to the account's address, that it expires in 1 hour, and that they can request a new one from `/forgot-password`.

### What the tool does, every time

Implementation: `recoverAccount` in `src/server/auth/recovery.ts`. All of these steps happen in one transaction, under the account's lock:

- Deletes **every session** of the member: they are signed out everywhere. Pending second-factor sign-ins are deleted with the links below.
- Deletes **every emailed link** of the member:
  - verification links;
  - password reset links;
  - email change and revert links;
  - restore links.

  It also cancels such emails that were not sent yet, and drops any pending email change.
- **Clears the password.** Nobody, staff included, can sign in with the old one.
- With **turn off two-factor**: deletes the authenticator secret and every recovery code. The member can enrol again after signing in. Staff accounts must enrol again before using staff tools.
- With **replace the email**: sets the new address as unverified. Using the reset link verifies it.
- Queues a **password reset link** to the account's address. That is the new address when it was replaced.
- **Notifies the member on every channel the account has:**
  - an "account recovered" email to the current address;
  - the same email to the **previous** address when it was replaced. It does not reveal the new address, and carries no undo link: an inbox the owner lost may now be someone else's;
  - a mandatory in-app notice (`ACCOUNT_SECURITY`). No preference turns it off; the member sees it when they sign back in.
- Lifts sign-in and code backoff on the account, so the member can start over at once.

### What staff may not change

The tool changes only:

- the second factor;
- the email address;
- the sign-in state (sessions, links, password).

It does **not** touch:

- the username;
- the profile;
- content, memberships and messages;
- the site role;
- a suspension;
- a pending account deletion.

There is no screen for those, and staff must not edit them in the database to "help" a recovery.

Refused by the server, whatever the UI shows:

- non-admins;
- a step-up older than 5 minutes;
- your own account;
- suspended or deleted accounts;
- an address that belongs to, or is reserved for, another account;
- a missing reason;
- more than 10 recoveries per administrator per hour.

## 5. Audit trail

Every recovery writes, in the append-only audit log (`src/server/audit.ts`):

- `auth.two_factor_step_up`: the administrator's fresh code, with their IP and user agent.
- `staff.account_recovered`, on the member's user id, written by the administrator, with their IP, user agent and request id. Its metadata holds:
  - the **reason**, verbatim;
  - `twoFactorReset`, `emailReplaced` and the number of sessions revoked;
  - when the address changed, SHA-256 hashes of the previous and new address. No address is stored in clear.
- `auth.two_factor_disabled` with `metadata.reason = "staff_recovery"` when two-factor was turned off.
- The emails appear in the outbox (`account-recovered`, `password-reset`). The member's own later actions (`auth.password_reset`, `auth.two_factor_enabled`) follow as usual.

Handling a support request writes `support.request_handled` or `support.request_reopened`.

The recovery tool shows each account's last 10 recoveries, with the administrator and the reason. Reasons are never shown to the member. The general audit log tab lists the entries without their metadata.

Entries follow `AUDIT_LOG_RETENTION_DAYS`. If a recovery is disputed, raise the retention, or set `0` while the dispute lasts (README, *Data retention*).

## 6. If a recovery was wrong

If the real owner reports that someone else recovered their account:

1. Treat it as an incident.
2. Suspend the account from `/moderation`. Suspension signs out every session and blocks password resets.
3. Run section 3 again **with the person reporting**. Use a second administrator.
4. Once you have established the real owner, lift the suspension and recover the account again, to the owner's verified address.
5. Review the original recovery's reason and evidence with the administrator who ran it.
6. Notify the DPO if personal data was exposed (LGPD art. 48).

## 7. When no administrator can sign in

If the last administrator lost their second factor, the tool can't help: it refuses to run on your own account. An operator with database access must run the same steps by hand:

- delete the `TwoFactor` and `RecoveryCode` rows;
- delete the `Session` and `AuthToken` rows;
- clear `passwordHash`;
- trigger a reset from `/forgot-password`.

Record the reason in the incident log. Do this only after the operator has verified that person's identity as described in section 3. Then promote a second administrator, so that this never happens again.
