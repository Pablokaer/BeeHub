import type { Metadata } from "next";
import Link from "next/link";
import { requireViewerPage } from "@/server/auth/viewer";
import { getProfileForEdit } from "@/server/profiles";
import { PageHeader } from "@/components/ui/misc";
import { FormAlert } from "@/components/ui/form";
import { ProfileForm } from "./profile-form";
import { EducationEditor, ExperienceEditor } from "./history-editors";
import { getI18n } from "@/server/i18n";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.profiles.edit.title };
}

export default async function EditProfilePage({ searchParams }: PageProps<"/profile/edit">) {
  const { welcome } = await searchParams;
  const viewer = await requireViewerPage("/profile/edit");
  const [data, { t: messages, locale }] = await Promise.all([getProfileForEdit(viewer), getI18n()]);
  const m = messages.profiles;
  const t = m.edit;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title={welcome ? t.setupTitle : t.title}
        description={t.description}
        actions={
          <Link href={`/u/${viewer.username}`} className="link text-sm">
            {t.viewProfile}
          </Link>
        }
      />
      {welcome && (
        <FormAlert kind="info">
          {t.welcome}
        </FormAlert>
      )}
      <ProfileForm data={data} username={viewer.username} t={t} labels={m.labels} />
      <ExperienceEditor items={data.experiences} t={t.history} locale={locale} />
      <EducationEditor items={data.educations} t={t.history} />
    </div>
  );
}
