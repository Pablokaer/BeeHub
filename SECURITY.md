# Security policy

Thank you for helping keep BeeHub and its members safe. This policy covers how to report a vulnerability and what to expect after you do.

## Reporting a vulnerability

**Do not open a public issue, pull request or discussion for a security problem.** Report it privately, by either:

- **GitHub private vulnerability reporting**: [open a draft security advisory](https://github.com/Pablokaer/BeeHub/security/advisories/new) (preferred: the report stays private and we can work on the fix together); or
- **Email**: `security@<your-domain>` (the operator publishes the address before launch).

Please include:

- what the problem is and its impact (what an attacker can read, change or do);
- the affected URL, route, server action or file;
- steps to reproduce, or a proof of concept;
- any account, role or setting the issue needs (member, project admin, moderator, staff with 2FA).

Reports in English or Portuguese are welcome.

## What to expect

- We acknowledge your report within **3 business days**.
- We confirm or rule out the issue, and tell you how severe we think it is, within **10 business days**.
- We keep you updated until it is fixed, and agree a disclosure date with you. We aim to fix critical and high issues within 30 days, and others within 90.
- With your permission, we credit you in the advisory once it is published.

## Scope

In scope:

- the BeeHub application in this repository (the web app, its API routes, the background worker and the migration image);
- the production deployment that this repository builds.

Out of scope:

- findings from automated scanners with no demonstrated impact;
- missing best-practice headers or settings without a working exploit;
- denial of service by volume, spam, or social engineering of members or staff;
- physical attacks, or attacks needing a compromised device or browser;
- vulnerabilities in third-party services (hosting, email, storage providers); report those to the vendor;
- self-hosted deployments run by others, unless the problem is in this code.

## Safe harbor

We will not pursue or support legal action against you for research that follows this policy in good faith. In return:

- use only accounts you own or that the account owner allowed you to use;
- do not access, change or delete other members' data beyond the minimum needed to show the issue, and stop and report as soon as you reach personal data;
- do not degrade the service for others (no load testing, no spam);
- give us reasonable time to fix the issue before you disclose it.

## Supported versions

BeeHub is deployed continuously from `main`. Only the latest release (the current `main`) receives security fixes.

## Machine-readable contact

The disclosure contact is also published at [`/.well-known/security.txt`](public/.well-known/security.txt) ([RFC 9116](https://www.rfc-editor.org/rfc/rfc9116)). Its `Expires` field must be renewed before it passes, at least once a year.

## How we build securely

The threat model, authorization matrix, security review and supply-chain policy are in [docs/security/](docs/security/).
