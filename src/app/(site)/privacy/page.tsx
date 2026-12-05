import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { Email, Fact, H3, LegalDocument, List, type LegalSection } from "@/components/legal/legal-document";
import { LEGAL_DOCUMENTS, LEGAL_ENTITY as E, PROCESSORS as P, RETENTION as R } from "@/lib/legal";
import { siteConfig } from "@/lib/constants";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description: `What personal data ${siteConfig.name} collects, why, who can see it, how long it is kept and how to exercise your rights.`,
};

const name = siteConfig.name;

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-sm">
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h} scope="col" className="border-b border-line-strong py-2 pr-3 font-semibold text-ink">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((cells, i) => (
            <tr key={i} className="align-top">
              {cells.map((c, j) => (
                <td key={j} className="border-b border-line py-2 pr-3">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const sections: LegalSection[] = [
  {
    id: "controller",
    title: "Who we are and how to contact us",
    body: (
      <>
        <p>
          {name} is operated by <Fact value={E.legalName} />, CNPJ <Fact value={E.cnpj} />, with its registered office at <Fact value={E.address} /> (“{name}”, “we”, “us”). We are the
          controller (<i>controlador</i>) of the personal data described in this policy under the Brazilian General Data Protection Law (Law 13,709/2018, “LGPD”) and, where it
          applies, the EU General Data Protection Regulation (“GDPR”).
        </p>
        <p>
          Our data protection officer (<i>encarregado</i>) is <Fact value={E.dpoName} />, reachable at <Email value={E.dpoEmail} />. For any other privacy question, write to{" "}
          <Email value={E.privacyEmail} />.
        </p>
      </>
    ),
  },
  {
    id: "data",
    title: "The data we collect",
    body: (
      <>
        <p>We only collect what you give us, what you create on {name}, and the technical data needed to run and secure the service.</p>
        <H3>Account data</H3>
        <p>
          Your email address, username and password (stored only as a salted one-way hash, never in readable form), whether and when you verified your email, your account status
          and role, and when you created the account and last signed in.
        </p>
        <H3>Profile data you choose to add</H3>
        <p>
          Display name, headline, bio, location, avatar and cover image, languages, links, skills and interests, availability, experience level, preferred work modes and
          collaboration types, work experience and education. Only your display name is required. Please don’t add sensitive personal data (for example health, religion, political
          opinion or ethnic origin) to your profile — we don’t ask for it and don’t use it.
        </p>
        <H3>Content and activity</H3>
        <List>
          <li>Posts, comments, reposts, likes, saved posts and @mentions.</li>
          <li>Projects and organizations you create or join, your role and title in them, invitations and partnership requests.</li>
          <li>Opportunities you publish and applications you send or receive, including the application message, portfolio link and status history.</li>
          <li>Connections, connection requests (including the optional note), follows and the members you block.</li>
          <li>Private messages you send and receive, and when you last read a conversation.</li>
          <li>Reports you file (reason and details) and your notification preferences.</li>
          <li>Images you upload. We re-encode every image and strip its metadata, including camera details and GPS location, before storing it.</li>
        </List>
        <H3>Technical and security data</H3>
        <List>
          <li>For each signed-in session: when it started and was last used, the IP address and your browser’s user agent.</li>
          <li>
            A security log of important events (sign-ins, failed sign-ins, password and email changes, account deactivation and deletion, reports and moderation decisions), with
            the IP address where available.
          </li>
          <li>Counters used to limit abuse (for example sign-in attempts per email address and IP address).</li>
          <li>Records of the emails we send you (recipient, subject, type and delivery status).</li>
        </List>
        <H3>Product measurement</H3>
        <p>
          To learn whether {name} helps people get started, we record the first time your account reaches each of these steps, with the date: signing up, verifying your email,
          completing your profile, creating a project, publishing an opportunity, sending an application and having one accepted. We store no IP address, device details or
          content with these records, and only staff see them, as totals per signup week.
        </p>
        <p>We do not use advertising or third-party analytics tools, and we do not buy data about you from others.</p>
      </>
    ),
  },
  {
    id: "purposes",
    title: "How we use your data and our legal bases",
    body: (
      <>
        <p>
          We process personal data only for the purposes below, each with a legal basis under LGPD art. 7 (and, where the GDPR applies, the matching basis under GDPR art. 6).
        </p>
        <Table
          head={["Purpose", "Data", "Legal basis"]}
          rows={[
            [
              "Create and run your account, sign you in, keep you signed in, verify your email and let you reset your password",
              "Account data, sessions",
              "Performance of a contract (LGPD art. 7, V; GDPR art. 6(1)(b))",
            ],
            [
              "Show your profile, content, projects, organizations and opportunities to others according to your privacy settings",
              "Profile data, content",
              "Performance of a contract",
            ],
            [
              "Deliver messages, applications, invitations and in-app notifications; send the email notifications you turned on",
              "Content, messages, email address",
              "Performance of a contract",
            ],
            [
              "Recommend people, projects and opportunities and rank your “For you” feed (see section 4)",
              "Skills, interests, availability, preferences, experience level, location, connections, projects",
              "Legitimate interest in offering relevant matches (LGPD art. 7, IX; GDPR art. 6(1)(f)); you can opt out",
            ],
            [
              "Measure how many members reach each step of getting started (product measurement), shown to staff only as totals per signup week",
              "The date your account first reached each step",
              "Legitimate interest in improving the service (LGPD art. 7, IX; GDPR art. 6(1)(f))",
            ],
            [
              "Keep the platform safe: rate limits, fraud and abuse prevention, security logs, handling reports and moderation",
              "Technical and security data, reports, the reported content",
              "Legitimate interest in security and in protecting members; legal obligation where applicable",
            ],
            [
              "Keep access logs (IP address, date and time) as required by Brazilian law",
              "Technical and security data",
              "Legal obligation (LGPD art. 7, II; Marco Civil da Internet, Law 12,965/2014, art. 15)",
            ],
            [
              "Respond to your requests, enforce our Terms, and establish or defend legal claims",
              "Any relevant data",
              "Legal obligation; regular exercise of rights in legal proceedings (LGPD art. 7, VI); legitimate interest",
            ],
          ]}
        />
        <p>
          If we ever want to use your data for a purpose that needs your consent (for example marketing emails), we will ask first, and you can withdraw consent at any time.
        </p>
      </>
    ),
  },
  {
    id: "recommendations",
    title: "Recommendations and matching",
    body: (
      <>
        <p>
          {name} suggests people, projects and opportunities, ranks the “For you” feed, and notifies members when a new opportunity matches their profile. These suggestions are
          computed automatically from professional signals: your skills and interests, availability, preferred collaboration types and work modes, experience level, location, and
          your connections and projects. They never use sensitive personal data.
        </p>
        <p>
          Every match shows the reasons behind it. When an opportunity is not remote, your profile location is compared with the opportunity’s location — this can happen even if you
          hide your location from your profile, and a match explanation may then say that you are based near the opportunity’s location.
        </p>
        <p>
          Recommendations only suggest; they never decide anything about you. People decide whom to contact, accept or work with. You can stop appearing in search and
          recommendations at any time by turning off <i>Show me in search and recommendations</i> in{" "}
          <Link href="/settings/privacy" className="link">
            Settings → Privacy
          </Link>
          , and you can ask us to review any automated processing (LGPD art. 20).
        </p>
      </>
    ),
  },
  {
    id: "sharing",
    title: "Who can see your data",
    body: (
      <>
        <H3>Other members and visitors</H3>
        <p>What others see depends on what you publish and on your privacy settings:</p>
        <List>
          <li>
            Your profile is visible to everyone, including signed-out visitors and search engines, unless you limit it to signed-in members. Your location can be hidden, and
            your connections list can be shown to everyone, to your connections only, or to no one.
          </li>
          <li>Posts, public projects, organizations and open opportunities are visible according to their own visibility settings.</li>
          <li>Private messages are visible only to the people in the conversation.</li>
          <li>Applications are visible to you and to the people who manage the opportunity.</li>
        </List>
        <H3>Notifications</H3>
        <p>
          Notifications contain a short snapshot of what happened. A new-message notification only says who wrote to you: the message itself stays in the conversation and is
          never copied into notifications or notification emails. Notifications about comments, replies and mentions quote the start of that text, which anyone who can see the
          post can already read. If you turn on email notifications, these snapshots are sent to your email address. When you delete your account, notifications you caused that
          are already in other members’ inboxes may keep that snapshot for <Fact value={R.notifications} />.
        </p>
        <H3>Moderators</H3>
        <p>
          Our moderation team can see reported content and the reports themselves. If you report a private message, that message (and only that message) becomes visible to
          moderators. Authorised staff with database access may access the security log, including IP addresses, to investigate abuse.
        </p>
        <H3>Processors</H3>
        <p>We use service providers that process data on our behalf, under contracts that require them to protect it and use it only on our instructions:</p>
        <Table
          head={["Service", "Provider", "Data"]}
          rows={[
            ["Hosting and application servers", <Fact key="h" value={P.hosting} />, "All data processed by the service"],
            ["Database", <Fact key="d" value={P.database} />, "All stored data"],
            ["Image storage", <Fact key="s" value={P.storage} />, "Uploaded images"],
            ["Email delivery", <Fact key="e" value={P.email} />, "Email address, display name, email content (including notification snapshots)"],
            ["Content delivery / caching", <Fact key="c" value={P.cdn} />, "Public pages and images, IP address"],
            ["Logs and monitoring", <Fact key="l" value={P.logging} />, "Technical and security data"],
            ["Backups", <Fact key="b" value={P.backups} />, "All stored data"],
          ]}
        />
        <H3>Authorities and legal requests</H3>
        <p>
          We disclose data to public authorities only when required by law or a valid court order, or when necessary to protect the rights and safety of members or others. We
          do not sell personal data.
        </p>
        <H3>Business changes</H3>
        <p>If {name} is involved in a merger, acquisition or sale of assets, personal data may be transferred to the successor, which will remain bound by this policy.</p>
      </>
    ),
  },
  {
    id: "transfers",
    title: "International transfers",
    body: (
      <p>
        Our servers are located in <Fact value={P.hostingRegion} />. Some processors may store or access data outside Brazil. When that happens, we transfer data only under a
        mechanism allowed by LGPD art. 33 (and GDPR chapter V where it applies), namely <Fact value={P.transferMechanism} />. You can ask us for details at{" "}
        <Email value={E.dpoEmail} />.
      </p>
    ),
  },
  {
    id: "retention",
    title: "How long we keep data",
    body: (
      <>
        <p>We keep personal data only as long as needed for the purposes above or as required by law:</p>
        <Table
          head={["Data", "Retention"]}
          rows={[
            [
              "Account, profile and content",
              <>
                While your account exists. Most of it is erased when you delete your account, after a {R.deletionGracePeriod} grace period, with the exceptions listed under{" "}
                <a href="#after-deletion" className="link">
                  What happens when you delete your account
                </a>{" "}
                (uploaded images follow the “Uploaded images, after account deletion” row below).
              </>,
            ],
            ["Deactivated accounts", <Fact key="1" value={R.deactivated} />],
            ["Sign-in sessions", <>Expire after {R.session}; expired records are deleted after <Fact value={R.expiredSessions} />.</>],
            ["Email verification and password reset links", <>Valid for {R.emailVerificationLink} and {R.passwordResetLink} respectively, and single-use.</>],
            ["Security and access logs (including IP addresses)", <Fact key="2" value={R.securityLogs} />],
            ["Abuse-prevention counters", <Fact key="3" value={R.rateLimits} />],
            ["Email delivery records", <Fact key="4" value={R.emailRecords} />],
            ["Notifications", <Fact key="5" value={R.notifications} />],
            ["Product measurement records (the date you first reached each step)", "While your account exists; erased with it."],
            ["Reports and moderation decisions", <Fact key="6" value={R.moderation} />],
            ["Uploaded images, after account deletion", <Fact key="7" value={R.mediaAfterDeletion} />],
            ["Backups", <Fact key="8" value={R.backups} />],
          ]}
        />
        <h3 id="after-deletion" className="mt-5 scroll-mt-24 font-semibold text-ink">
          What happens when you delete your account
        </h3>
        <p>
          When you delete your account it is deactivated and you are signed out at once, and we email you a link to restore it. For {R.deletionGracePeriod} you can change
          your mind by following that link or simply signing in again. When the grace period ends, we permanently erase your profile, skills, experience and education, posts, comments, likes, saved posts, the messages you sent,
          your applications, connections, follows, blocks, team and organization memberships, notifications, product measurement records, sessions and preferences, and releases your username and email
          address. Projects and organizations you owned are handed over to another admin or, if there is none, archived (archived projects are also made private).
        </p>
        <p>
          Some data is not erased by account deletion:
        </p>
        <List>
          <li>
            Images you uploaded that an organization or project still shows (logos, covers, gallery images, images in its posts) stay with it, no longer linked to your
            profile. Your other uploads, such as your avatar, cover and post images, are deleted: <Fact value={R.mediaAfterDeletion} />.
          </li>
          <li>Opportunities you published stay with the project or organization they belong to, no longer linked to your profile.</li>
          <li>Projects and organizations handed over to another admin, including the content you added to them, stay under the new owner.</li>
          <li>Invitations and partnership requests you sent remain in the recipients’ history.</li>
        </List>
        <p>
          We also record which version of the Terms of Service and of this Privacy Policy you accepted, and when, and when you confirmed that you meet the minimum age; this
          record is erased with your account.
        </p>
        <p>
          We keep an anonymous placeholder record (with no email, username or password) so that other members’ history stays consistent, together with the records we must keep
          for security, legal or moderation reasons for the periods above — for example security log entries and reports you filed.
        </p>
      </>
    ),
  },
  {
    id: "rights",
    title: "Your rights and how to use them",
    body: (
      <>
        <p>
          Under LGPD art. 18 (and GDPR arts. 15–22 where they apply) you have the right to confirmation that we process your data; access; correction; anonymisation, blocking or
          deletion of unnecessary or unlawfully processed data; portability; deletion of data processed with your consent; information about whom we share data with; information
          about refusing consent and its consequences; withdrawal of consent; objection; and review of automated decisions.
        </p>
        <p>You can exercise most of them yourself, at any time:</p>
        <List>
          <li>
            <strong>Access and portability:</strong> download a machine-readable (JSON) copy of everything we hold about you in{" "}
            <Link href="/settings/data" className="link">
              Settings → Your data
            </Link>{" "}
            (see{" "}
            <a href="#data-export" className="link">
              Your data export
            </a>{" "}
            below).
          </li>
          <li>
            <strong>Correction:</strong> edit your profile at any time, and change your email or password in{" "}
            <Link href="/settings" className="link">
              Settings → Account
            </Link>
            , where you can also see and sign out your active sessions.
          </li>
          <li>
            <strong>Visibility and objection:</strong> choose who sees your profile and connections, who can message you, whether your location is shown, whether you appear in
            search and recommendations, and whether followers need approval in{" "}
            <Link href="/settings/privacy" className="link">
              Settings → Privacy
            </Link>
            ; choose which notifications reach you by email in{" "}
            <Link href="/settings/notifications" className="link">
              Settings → Notifications
            </Link>
            ; block members in{" "}
            <Link href="/settings/blocked" className="link">
              Settings → Blocked
            </Link>
            .
          </li>
          <li>
            <strong>Deletion:</strong> deactivate your account (hidden until you sign in again) or delete it permanently in{" "}
            <Link href="/settings/data" className="link">
              Settings → Your data
            </Link>
            .
          </li>
        </List>
        <h3 id="data-export" className="mt-5 scroll-mt-24 font-semibold text-ink">
          Your data export
        </h3>
        <p>Settings → Your data downloads one JSON file with everything we hold about you:</p>
        <List>
          <li>
            Your account (email and any new address waiting for confirmation, username, role, status, interface language, sign-up and last sign-in dates), profile, skills and interests, experience, education, linked sign-in providers and
            notification preferences.
          </li>
          <li>
            Projects, organizations and opportunities you created, your memberships, invitations you sent and received, partnerships you requested or answered, applications you
            made with their status history, and the status changes and notes you recorded on applications you reviewed.
          </li>
          <li>Your posts (with images and tags), comments, reactions, saved posts and the posts that mention you.</li>
          <li>
            Who you follow and who follows you, your connections and connection requests, members you blocked, and the conversations you are in with every message in them, sent
            and received.
          </li>
          <li>Notifications you received, reports you filed, and the emails we sent you (type, address, subject and status).</li>
          <li>
            Security history: your sessions, sign-ins and failed sign-in attempts with their IP address and device (browser), and whether two-factor authentication is on
            (since when, and how many recovery codes are left); moderation actions on your account are listed with the date only.
          </li>
          <li>Every image you uploaded, with its size and type and a download link. The link works while you are signed in to your account.</li>
        </List>
        <p>
          It leaves out your password hash, your two-factor secret key and recovery codes, the secret parts of sign-in and reset links, and other members’ private data: who blocked you, reports others filed, and
          reviewers’ private notes on your applications.
        </p>
        <p>
          For anything else — including a copy of data not in the export, or a question about this policy — email our data protection officer at <Email value={E.dpoEmail} />. We
          may need to confirm your identity first, and we will answer within the time limits set by law. You also have the right to complain to the Brazilian data protection
          authority (ANPD, <i>Autoridade Nacional de Proteção de Dados</i>) or, if the GDPR applies to you, to the supervisory authority where you live.
        </p>
      </>
    ),
  },
  {
    id: "cookies",
    title: "Cookies and local storage",
    body: (
      <>
        <p>We use only what is strictly necessary for the site to work. There are no advertising, analytics or third-party cookies.</p>
        <Table
          head={["Name", "Type", "Purpose", "Duration"]}
          rows={[
            ["ch_session", "Cookie (HTTP-only, secure)", "Keeps you signed in", `Until you sign out, or ${R.session}`],
            ["ch_flash", "Cookie", "Shows a one-time confirmation message after an action", "30 seconds"],
            ["locale", "Cookie", "Remembers the interface language you chose (English or Portuguese)", "1 year"],
            ["ch-theme", "Browser local storage", "Remembers whether you chose the light or dark theme", "Until you clear it"],
          ]}
        />
        <p>If we ever introduce non-essential cookies, we will update this policy and ask for your consent first.</p>
      </>
    ),
  },
  {
    id: "children",
    title: "Minimum age",
    // COUNSEL REVIEW (LAUNCH-11): the minimum age (MINIMUM_AGE in src/lib/legal.ts, default 18) and this wording.
    body: (
      <>
        <p>
          {name} is meant for people aged <Fact value={E.minimumAge} /> or older. We do not knowingly collect data from children or adolescents below that age. If you believe a
          younger person has created an account, contact <Email value={E.dpoEmail} /> and we will delete it.
        </p>
        <p>
          When you sign up you confirm that you are at least that age. We store when you confirmed it and the minimum age that applied at the time; we do not ask for your date
          of birth. This record is included in your data export and erased with your account.
        </p>
      </>
    ),
  },
  {
    id: "security",
    title: "Security",
    body: (
      <>
        <p>We protect your data with technical and organisational measures appropriate to the risk, including:</p>
        <List>
          <li>Passwords stored with a slow, salted hash (scrypt); session and one-time tokens stored only as hashes.</li>
          <li>Encrypted connections (HTTPS) and secure, HTTP-only session cookies.</li>
          <li>Access checks on every private page, message and image; uploaded images re-encoded and stripped of metadata.</li>
          <li>Rate limits against password guessing and spam, and a log of security-relevant events.</li>
          <li>Access to moderation tools restricted to staff.</li>
        </List>
        <p>
          No system is perfectly secure. If a security incident may create a relevant risk or damage to you, we will notify you and the ANPD as required by LGPD art. 48.
        </p>
      </>
    ),
  },
  {
    id: "changes",
    title: "Changes to this policy",
    body: (
      <p>
        We may update this policy as {name} evolves. Each version has a number and an effective date shown at the top of this page. If we make material changes we will tell you
        in the product or by email before they take effect and, where the law requires, ask for your consent again.
      </p>
    ),
  },
];

export default function PrivacyPage() {
  return (
    <LegalDocument
      meta={LEGAL_DOCUMENTS.privacy}
      intro={
        <p>
          This policy explains what personal data {name} collects, why, who can see it, how long we keep it and how you can control it. It applies to the {name} website and
          everything you do on it. Please read it together with our{" "}
          <Link href="/terms" className="link">
            Terms of Service
          </Link>
          .
        </p>
      }
      sections={sections}
    />
  );
}
