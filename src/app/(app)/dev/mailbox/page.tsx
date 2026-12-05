import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { db } from "@/server/db";
import { getViewer } from "@/server/auth/viewer";
import { env } from "@/server/env";
import { timeAgo } from "@/lib/format";
import { RichText } from "@/components/rich-text";
import { EmptyState, PageHeader, Panel } from "@/components/ui/misc";

export const metadata: Metadata = { title: "Dev mailbox", robots: { index: false } };

/**
 * Development-only view of the email outbox (verification, reset, digests). Disabled in production.
 * Bodies are only stored with MAIL_STORE_BODIES=true (local development); otherwise it lists the emails
 * and explains how to read their links.
 */
export default async function DevMailboxPage() {
  await connection();
  if (env().NODE_ENV === "production") notFound();
  const viewer = await getViewer();
  if (!viewer || viewer.role !== "ADMIN") notFound();
  const emails = await db.emailOutbox.findMany({ orderBy: { createdAt: "desc" }, take: 30 });
  const bodiesStored = env().MAIL_STORE_BODIES;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader eyebrow="Development only" title="Mailbox" description="Emails are stored here when no SMTP server is configured (SMTP_URL)." />
      {!bodiesStored && (
        <Panel as="div" className="mb-4 text-[13px]">
          <p className="font-semibold">Email bodies are not stored</p>
          <p className="mt-1 text-ink-2">
            Verification and reset links are bearer credentials, so the outbox keeps only the recipient, subject and status. To read links here on
            your own machine, set <code>MAIL_STORE_BODIES=true</code> in <code>.env</code> and restart the server and the worker. Never set it on a
            shared or deployed environment (production refuses to start with it).
          </p>
        </Panel>
      )}
      {emails.length === 0 ? (
        <EmptyState title="No emails yet" />
      ) : (
        <ul className="flex flex-col gap-3">
          {emails.map((e) => (
            <li key={e.id} className="panel p-4">
              <p className="text-sm font-semibold">{e.subject}</p>
              <p className="text-xs text-muted">
                to {e.to} · {e.kind} · {e.status} · {timeAgo(e.createdAt)}
              </p>
              <RichText text={e.text} className="mt-2 text-[13px] text-ink-2" />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
