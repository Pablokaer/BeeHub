import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getViewer } from "@/server/auth/viewer";
import { getI18n } from "@/server/i18n";
import { challengeSiteKey } from "@/server/security/turnstile";
import { SignupForm } from "./signup-form";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.auth.signup.title };
}

export default async function SignupPage() {
  if (await getViewer()) redirect("/feed");
  const { t } = await getI18n();
  const s = t.auth.signup;
  return (
    <div className="panel p-6">
      <h1 className="text-xl font-semibold">{s.heading}</h1>
      <p className="mt-1 text-sm text-muted">{s.lead}</p>
      <SignupForm challengeSiteKey={challengeSiteKey()} t={s} common={t.common} challenge={t.auth.challenge} />
      <p className="mt-5 text-center text-sm text-muted">
        {s.haveAccount}{" "}
        <Link href="/login" className="link font-medium">
          {t.common.signIn}
        </Link>
      </p>
    </div>
  );
}
