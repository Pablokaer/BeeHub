"use client";

import type { Profile } from "@/generated/prisma/client";
import { enumKeys } from "@/lib/constants";
import type { Messages } from "@/lib/i18n/messages/en";
import { updateProfileAction } from "@/app/actions/settings";
import { ActionForm, ChoiceChips, Field, FormActions, Input, Select, SubmitButton, Textarea } from "@/components/ui/form";
import { TagInput } from "@/components/ui/tag-input";
import { INTEREST_PRESETS, LANGUAGE_PRESETS, SKILL_PRESETS } from "@/lib/profile-presets";
import { ProfileImageField } from "./profile-image-field";
import { ProfileLinksEditor } from "@/components/profile-links-editor";

type Data = { profile: Profile; links: { label: string; url: string }[]; skills: string[]; interests: string[] };
type ProfileMessages = Messages["profiles"];

function Section({ id, title, description, children }: { id?: string; title: string; description?: string; children: React.ReactNode }) {
  return (
    <section id={id} className="grid gap-4 border-b border-line py-6 first:pt-0 md:grid-cols-[200px_1fr]">
      <div>
        <h2 className="text-sm font-semibold">{title}</h2>
        {description && <p className="mt-1 text-xs text-muted">{description}</p>}
      </div>
      <div className="flex flex-col gap-4">{children}</div>
    </section>
  );
}

export function ProfileForm({ data, username, t: edit, labels }: { data: Data; username: string; t: ProfileMessages["edit"]; labels: ProfileMessages["labels"] }) {
  const p = data.profile;
  const t = edit.form;
  return (
    <ActionForm action={updateProfileAction} className="panel p-5 sm:p-6">
      <Section title={t.basics}>
        <ProfileImageField kind="avatar" seed={username} initial={{ key: p.avatarKey, art: p.avatarArt }} t={edit.image} />
        <ProfileImageField kind="cover" seed={username} initial={{ key: p.coverKey, art: p.coverArt }} t={edit.image} />
        <Field label={t.name} name="displayName">
          <Input name="displayName" defaultValue={p.displayName} required maxLength={80} />
        </Field>
        <Field label={t.headline} name="headline" optional hint={t.headlineHint}>
          <Input name="headline" defaultValue={p.headline ?? ""} maxLength={120} />
        </Field>
        <Field label={t.location} name="location" optional hint={t.locationHint}>
          <Input name="location" defaultValue={p.location ?? ""} maxLength={80} />
        </Field>
        <Field label={t.about} name="bio" optional>
          <Textarea name="bio" defaultValue={p.bio ?? ""} rows={5} maxLength={2000} />
        </Field>
      </Section>

      <Section id="skills" title={t.skillsSection} description={t.skillsDescription}>
        <TagInput name="skills" label={t.skills} defaultValue={data.skills} max={30} presets={SKILL_PRESETS} hint={t.skillsHint} />
        <TagInput name="interests" label={t.interests} defaultValue={data.interests} max={20} presets={INTEREST_PRESETS} hint={t.interestsHint} />
        <TagInput name="languages" label={t.languages} defaultValue={p.languages} max={10} suggest={false} presets={LANGUAGE_PRESETS} placeholder={t.languagesPlaceholder} />
      </Section>

      <Section id="availability" title={t.availability} description={t.availabilityDescription}>
        <ChoiceChips name="availability" legend={t.availabilityLegend} options={enumKeys(labels.availability).map((v) => ({ value: v, label: labels.availability[v] }))} defaultValue={p.availability} />
      </Section>

      <Section title={t.workPreferences}>
        <Field label={t.experienceLevel} name="experienceLevel" optional>
          <Select name="experienceLevel" defaultValue={p.experienceLevel ?? ""}>
            <option value="">{t.preferNotToSay}</option>
            {enumKeys(labels.experience).map((v) => (
              <option key={v} value={v}>
                {labels.experience[v]}
              </option>
            ))}
          </Select>
        </Field>
        <ChoiceChips name="preferredWorkModes" legend={t.workMode} options={enumKeys(labels.workMode).map((v) => ({ value: v, label: labels.workMode[v] }))} defaultValue={p.preferredWorkModes} />
        <ChoiceChips name="preferredCollabs" legend={t.collaborations} options={enumKeys(labels.collaboration).map((v) => ({ value: v, label: labels.collaboration[v] }))} defaultValue={p.preferredCollabs} />
      </Section>

      <Section id="links" title={t.links} description={t.linksDescription}>
        <ProfileLinksEditor initialLinks={data.links} t={edit.links} />
      </Section>

      <FormActions className="border-0 pt-6">
        <SubmitButton pendingLabel={t.saving}>{t.save}</SubmitButton>
      </FormActions>
    </ActionForm>
  );
}
