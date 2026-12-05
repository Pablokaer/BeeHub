import type { Metadata } from "next";
import Link from "next/link";
import { Email, Fact, H3, LegalDocument, List, type LegalSection } from "@/components/legal/legal-document";
import { LEGAL_DOCUMENTS, LEGAL_ENTITY as E } from "@/lib/legal";
import { siteConfig } from "@/lib/constants";

export const metadata: Metadata = {
  title: "Terms of Service",
  description: `The rules for using ${siteConfig.name}: eligibility, accounts, content, community rules, opportunities, moderation and liability.`,
};

const name = siteConfig.name;

const sections: LegalSection[] = [
  {
    id: "about",
    title: "About these terms",
    body: (
      <>
        <p>
          These Terms of Service (“Terms”) are an agreement between you and <Fact value={E.legalName} />, CNPJ <Fact value={E.cnpj} />, with its registered office at{" "}
          <Fact value={E.address} /> (“{name}”, “we”, “us”). They govern your use of the {name} website and services (the “Service”).
        </p>
        <p>
          By creating an account or using the Service you accept these Terms. Our{" "}
          <Link href="/privacy" className="link">
            Privacy Policy
          </Link>{" "}
          explains how we handle personal data and forms part of this agreement. If you don’t agree, please don’t use the Service.
        </p>
      </>
    ),
  },
  {
    id: "service",
    title: `What ${name} is`,
    body: (
      <>
        <p>
          {name} is a platform where people, projects and organizations present their skills and needs, publish updates and opportunities, connect, message each other and form
          teams and partnerships. Recommendations and match scores are automated suggestions based on the information members provide; they are not endorsements or
          guarantees.
        </p>
        <p>
          The Service is currently offered free of charge. If we introduce paid features, we will present their prices and conditions before you buy anything. We may change, add
          or remove features as the Service evolves.
        </p>
      </>
    ),
  },
  {
    id: "eligibility",
    title: "Eligibility",
    body: (
      <>
        <p>To use {name} you must:</p>
        <List>
          {/* COUNSEL REVIEW (LAUNCH-11): the minimum age (MINIMUM_AGE in src/lib/legal.ts, default 18) and this wording. */}
          <li>
            be at least <Fact value={E.minimumAge} /> years old and legally able to enter into this agreement (you confirm your age when you create an account);
          </li>
          <li>not have been previously suspended or banned from the Service, unless we have agreed otherwise;</li>
          <li>not be prohibited from using the Service under the laws that apply to you.</li>
        </List>
        <p>
          If you act on behalf of a company or other organization (for example by creating an organization page or applying on its behalf), you confirm that you are authorised to
          bind it, and these Terms apply to it as well.
        </p>
      </>
    ),
  },
  {
    id: "account",
    title: "Your account",
    body: (
      <List>
        <li>Give accurate information when you sign up and keep your email address up to date; we use it for security and account messages.</li>
        <li>One person, one account. You may manage several projects and organizations from it, but don’t create accounts for someone else or share your account.</li>
        <li>Keep your password secret and use one you don’t use elsewhere. You are responsible for activity on your account.</li>
        <li>
          Tell us at <Email value={E.contactEmail} /> if you think someone else has accessed your account. You can see and sign out your active sessions in{" "}
          <Link href="/settings" className="link">
            Settings → Account
          </Link>
          .
        </li>
        <li>Your username is your public address on {name}. Don’t choose one that impersonates another person, brand or organization.</li>
      </List>
    ),
  },
  {
    id: "content",
    title: "Your content",
    body: (
      <>
        <p>
          “Your content” means everything you publish or send on {name}: profile information, posts, comments, images, projects, organization pages, opportunities, applications
          and messages.
        </p>
        <H3>You keep ownership</H3>
        <p>
          You keep all rights you have in your content. To operate the Service you grant {name} a non-exclusive, worldwide, royalty-free, non-transferable (except to a successor
          of the Service) licence to host, store, reproduce, adapt (for example resize and re-encode images or format text), display and distribute your content within the
          Service, to the audience allowed by your privacy and visibility settings. You can sublicense this only to the service providers that help us run {name}.
        </p>
        <p>
          The licence ends when you delete the content or your account, except for copies already shared by other members within the Service (for example in their
          notifications), content we must keep for legal or moderation reasons, and backups, which are kept only for the periods in our Privacy Policy.
        </p>
        <H3>You are responsible for it</H3>
        <p>
          You confirm that you have the rights needed to publish your content and that it complies with these Terms and the law. Don’t publish other people’s personal data without
          a lawful reason, or confidential information you are not allowed to share.
        </p>
      </>
    ),
  },
  {
    id: "rules",
    title: "Community rules and acceptable use",
    body: (
      <>
        <p>These rules match the categories members can report. Don’t use {name} to publish, send or do anything that is:</p>
        <List>
          <li>
            <strong>Spam:</strong> bulk or repetitive messages, connection requests or posts, unsolicited advertising, or misleading links.
          </li>
          <li>
            <strong>Harassment:</strong> threats, intimidation, stalking, bullying, sharing someone’s private information, or continuing to contact someone who has made clear
            they don’t want contact.
          </li>
          <li>
            <strong>Hate:</strong> attacks on or dehumanising content about people based on race, colour, ethnicity, nationality, religion, sex, gender identity, sexual orientation,
            disability, age or other protected characteristics.
          </li>
          <li>
            <strong>Misinformation:</strong> deliberately false or misleading claims that can cause harm, including false claims about yourself, your project or an opportunity.
          </li>
          <li>
            <strong>Inappropriate:</strong> sexual or graphically violent content, content that exploits minors, or anything else illegal or clearly unsuitable for a professional
            community.
          </li>
          <li>
            <strong>Impersonation:</strong> pretending to be another person or organization, or misrepresenting your affiliation with them.
          </li>
          <li>
            <strong>Scams:</strong> fraud, phishing, pyramid schemes, fake jobs or opportunities, requests for upfront payments from applicants, or attempts to obtain passwords or
            financial data.
          </li>
          <li>
            <strong>Infringing or unlawful:</strong> content that infringes copyright, trademarks or other rights, or that breaks any applicable law.
          </li>
        </List>
        <p>You also must not:</p>
        <List>
          <li>access accounts, messages or data that aren’t yours, or try to bypass privacy settings, blocks, rate limits or other security measures;</li>
          <li>scrape, crawl or harvest data from the Service, or use members’ data for purposes unrelated to collaborating on {name}, without our written permission;</li>
          <li>upload malicious files or code, or interfere with, overload or disrupt the Service;</li>
          <li>create accounts by automated means or to evade a suspension;</li>
          <li>misuse the reporting tools, for example by filing knowingly false reports.</li>
        </List>
      </>
    ),
  },
  {
    id: "opportunities",
    title: "Opportunities, applications and collaborations",
    body: (
      <>
        <p>
          {name} is a place to find and offer collaboration. It is not an employer, recruiter, staffing agency, broker or party to any agreement between members. In particular:
        </p>
        <List>
          <li>
            Opportunities are published by members, projects and organizations, who are solely responsible for their accuracy, legality (including labour, tax and
            anti-discrimination law) and for the selection of applicants.
          </li>
          <li>
            Any agreement between members — paid work, freelancing, volunteering, internships, equity, partnerships, co-founding or anything else — is made directly between them.
            We don’t guarantee that an opportunity is real, available or as described, that an applicant is qualified, or that any payment, result or collaboration will happen.
          </li>
          <li>Never pay to apply for an opportunity. Check who you are dealing with before sharing personal documents or financial information, and report anything suspicious.</li>
          <li>
            When you apply, your application message, portfolio link and profile are shared with the people who manage the opportunity, who can update its status (for example
            “in review”, “accepted” or “rejected”).
          </li>
        </List>
      </>
    ),
  },
  {
    id: "moderation",
    title: "Reporting and moderation",
    body: (
      <>
        <p>
          You can report a member, post, comment, project, organization, opportunity or a private message you received from the item itself; inside a conversation you can
          also report or block the other member. You can also block members at any time, which stops them from contacting you.
        </p>
        <p>Our moderators review reports and may, depending on the severity and the circumstances:</p>
        <List>
          <li>dismiss the report if no rule was broken;</li>
          <li>hide a post or comment, or remove a project, organization page or opportunity (open opportunities of a removed project are closed);</li>
          <li>permanently delete a reported private message;</li>
          <li>suspend an account, which signs it out everywhere and blocks access until the suspension is lifted;</li>
          <li>
            restore content or lift a suspension when a decision is reversed (a restored opportunity comes back closed; a deleted private message cannot be recovered).
          </li>
        </List>
        <p>
          We may also act without a report when we become aware of content or behaviour that breaks these Terms or the law, and we may preserve information and cooperate with
          authorities where the law requires. Every moderation decision is recorded.
        </p>
        <p>
          If you believe a decision about your content or account was wrong, write to <Email value={E.moderationEmail} /> explaining why. We will review it and reply.
        </p>
      </>
    ),
  },
  {
    id: "ending",
    title: "Suspension and ending your account",
    body: (
      <>
        <p>
          You can stop using {name} at any time. In{" "}
          <Link href="/settings/data" className="link">
            Settings → Your data
          </Link>{" "}
          you can download your data, deactivate your account (hidden until you sign in again) or delete it permanently. A deleted account is deactivated at once and erased after a grace period, during which you can still keep it by signing in, as described in our Privacy Policy.
        </p>
        <p>
          We may suspend or terminate your access if you seriously or repeatedly break these Terms, if we are required to by law or a court order, or if your use creates a risk
          for other members or for {name}. Where appropriate and lawful we will tell you the reason. We may also discontinue the Service as a whole with reasonable prior notice
          so you can export your data.
        </p>
        <p>Sections that by their nature should survive the end of this agreement (for example content licences already used, liability and governing law) continue to apply.</p>
      </>
    ),
  },
  {
    id: "ip",
    title: "Our intellectual property",
    body: (
      <p>
        The {name} name, logo, design, software and the Service itself belong to us or our licensors and are protected by law. These Terms don’t give you any right to use them
        except to use the Service as intended. If you send us feedback or suggestions, we may use them freely without obligation to you.
      </p>
    ),
  },
  {
    id: "liability",
    title: "Disclaimers and liability",
    body: (
      <>
        <p>
          We work to keep {name} available, secure and useful, but the Service is provided “as is” and “as available”. We don’t guarantee that it will be uninterrupted or
          error-free, or that content published by members is accurate, lawful or reliable.
        </p>
        <p>
          Content published by members is their responsibility. In line with the Brazilian Civil Rights Framework for the Internet (Marco Civil da Internet, Law 12,965/2014), we
          are not liable for it except as provided by law, and we remove it when required by a court order or when it breaks these Terms.
        </p>
        <p>
          To the extent permitted by law, we are not liable for indirect damages, lost profits or lost opportunities, or for the conduct of members on or off the Service,
          including the outcome of any collaboration or agreement between them. Nothing in these Terms limits liability that cannot be limited by law, including rights you have
          as a consumer under the Brazilian Consumer Protection Code (Law 8,078/1990).
        </p>
        <p>
          You agree to compensate {name} for losses and reasonable costs caused by your breach of these Terms or of the law, or by your content, to the extent permitted by law.
        </p>
      </>
    ),
  },
  {
    id: "changes",
    title: "Changes to these terms",
    body: (
      <p>
        We may update these Terms. Each version has a number and an effective date shown at the top of this page. If we make material changes we will tell you in the product or
        by email before they take effect and, where required, ask you to accept the new version. If you don’t agree with the changes, you can delete your account before they take
        effect.
      </p>
    ),
  },
  {
    id: "law",
    title: "Governing law and disputes",
    body: (
      <p>
        These Terms are governed by the laws of the Federative Republic of Brazil. Disputes will be resolved by the courts of <Fact value={E.forum} />, without prejudice to your
        right as a consumer to bring proceedings in the courts of your own domicile. Before going to court, please contact us so we can try to resolve the issue amicably.
      </p>
    ),
  },
  {
    id: "contact",
    title: "Contact",
    body: (
      <List>
        <li>
          General and legal questions: <Email value={E.contactEmail} />
        </li>
        <li>
          Moderation decisions and appeals: <Email value={E.moderationEmail} />
        </li>
        <li>
          Privacy and data protection (DPO): <Email value={E.dpoEmail} />
        </li>
        <li>
          Postal address: <Fact value={E.address} />
        </li>
      </List>
    ),
  },
];

export default function TermsPage() {
  return (
    <LegalDocument
      meta={LEGAL_DOCUMENTS.terms}
      intro={
        <p>
          Welcome to {name}. These terms explain the rules for using the platform: who can join, what you can publish, how we moderate and what we are — and aren’t — responsible
          for. Please read them carefully.
        </p>
      }
      sections={sections}
    />
  );
}
