import type { Metadata } from "next";

export const metadata: Metadata = { title: "Privacy Policy" };

export default function PrivacyPage() {
  return (
    <article className="mx-auto max-w-2xl px-4 py-12 text-[15px] leading-relaxed text-ink-2">
      <p className="eyebrow">Template · review with legal counsel before launch</p>
      <h1 className="mt-2 text-3xl font-semibold text-ink">Privacy Policy</h1>
      <h2 className="mt-8 text-lg font-semibold text-ink">What we collect</h2>
      <p className="mt-2">Account data (email, username, password hash), the profile information you choose to add, content you publish, your connections and follows, messages you send, and security logs (sign-ins, IP address, device) used to protect your account.</p>
      <h2 className="mt-6 text-lg font-semibold text-ink">How we use it</h2>
      <p className="mt-2">To run the service: show your profile and content, deliver messages and notifications, and recommend relevant people and opportunities. Recommendations use only professional signals you provide (skills, interests, availability, collaboration preferences) and never sensitive personal attributes.</p>
      <h2 className="mt-6 text-lg font-semibold text-ink">Your controls</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li>Choose who sees your profile, location and connections, who can message you and whether you appear in search.</li>
        <li>Block members and report content.</li>
        <li>Download a copy of your data (Settings → Your data).</li>
        <li>Deactivate or permanently delete your account, which erases your personal data and content.</li>
      </ul>
      <h2 className="mt-6 text-lg font-semibold text-ink">Your data export</h2>
      <p className="mt-2">Settings → Your data downloads one JSON file with everything we hold about you:</p>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li>Your account (email, username, role, status, sign-up and last sign-in dates), profile, skills and interests, experience, education, linked sign-in providers and notification preferences.</li>
        <li>Projects, organizations and opportunities you created, your memberships, invitations you sent and received, partnerships you requested or answered, applications you made with their status history, and the status changes and notes you recorded on applications you reviewed.</li>
        <li>Your posts (with images and tags), comments, reactions, saved posts and the posts that mention you.</li>
        <li>Who you follow and who follows you, your connections and connection requests, members you blocked, and the conversations you are in with every message in them, sent and received.</li>
        <li>Notifications you received, reports you filed, and the emails we sent you (type, address, subject and status).</li>
        <li>Security history: your sessions, sign-ins and failed sign-in attempts with their IP address, and device for sessions; moderation actions on your account are listed with the date only.</li>
        <li>Every image you uploaded, with its size and type and a download link. The link works while you are signed in to your account.</li>
      </ul>
      <p className="mt-2">It leaves out your password hash and the secret parts of sign-in and reset links, and other members&apos; private data: who blocked you, reports others filed, and reviewers&apos; private notes on your applications.</p>
      <h2 className="mt-6 text-lg font-semibold text-ink">Legal basis (GDPR)</h2>
      <p className="mt-2">We process data to perform our contract with you, for our legitimate interest in keeping the platform safe, and with your consent where required. You can exercise your rights of access, rectification, erasure, restriction, portability and objection at any time.</p>
    </article>
  );
}
