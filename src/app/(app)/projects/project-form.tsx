"use client";

import { useState } from "react";
import { enumKeys } from "@/lib/constants";
import { fill } from "@/lib/i18n/text";
import type { ProjectsMessages } from "@/lib/i18n/messages/projects";
import { slugify } from "@/lib/slug";
import type { ActionState } from "@/lib/action-state";
import { ActionForm, Checkbox, Field, FormActions, Input, Select, SubmitButton, Textarea } from "@/components/ui/form";
import { TagInput } from "@/components/ui/tag-input";
import { localizedGroups, TECH_GROUPS, TECH_QUICK_PICKS, TOPIC_GROUPS, TOPIC_QUICK_PICKS } from "@/lib/project-vocabulary";
import { ImageUpload } from "@/components/ui/image-upload";

export type ProjectFormValues = {
  id?: string;
  name: string;
  slug: string;
  summary: string;
  description: string | null;
  goals: string | null;
  needs: string | null;
  category: string;
  stage: string;
  visibility: string;
  websiteUrl: string | null;
  repoUrl: string | null;
  isOpenSource: boolean;
  acceptsBeginners: boolean;
  organizationId: string | null;
  logoKey: string | null;
  coverKey: string | null;
  tech: string[];
  topics: string[];
};

export function ProjectForm({
  action,
  values,
  orgs,
  submitLabel,
  canChangeSlug = true,
  t,
}: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  values?: ProjectFormValues | undefined;
  orgs: { id: string; name: string }[];
  submitLabel: string;
  canChangeSlug?: boolean;
  /** Catalog strings (I18N-04): this form's, the area's common ones and the enum labels. */
  t: Pick<ProjectsMessages, "projectForm" | "common" | "labels">;
}) {
  const f = t.projectForm;
  const common = t.common;
  const { projectCategory: categoryLabels, projectStage: stageLabels } = t.labels;
  const [slug, setSlug] = useState(values?.slug ?? "");
  const [slugTouched, setSlugTouched] = useState(!!values?.id);
  return (
    <ActionForm action={action} className="panel flex flex-col gap-5 p-5">
      {values?.id && <input type="hidden" name="projectId" value={values.id} />}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={f.name} name="name">
          <Input
            name="name"
            defaultValue={values?.name}
            required
            maxLength={100}
            onChange={(e) => {
              if (!slugTouched) setSlug(slugify(e.target.value));
            }}
          />
        </Field>
        <Field label={f.url} name="slug" hint={fill(f.urlHint, { slug: slug || f.slugExample })}>
          <Input
            name="slug"
            value={slug}
            readOnly={!canChangeSlug}
            onChange={(e) => {
              setSlugTouched(true);
              setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""));
            }}
            required
          />
        </Field>
      </div>
      <Field label={f.summary} name="summary" hint={f.summaryHint}>
        <Input name="summary" defaultValue={values?.summary} required maxLength={200} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={common.category} name="category">
          <Select name="category" defaultValue={values?.category ?? "WEB"}>
            {enumKeys(categoryLabels).map((c) => (
              <option key={c} value={c}>
                {categoryLabels[c]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={f.stage} name="stage">
          <Select name="stage" defaultValue={values?.stage ?? "IDEA"}>
            {enumKeys(stageLabels).map((c) => (
              <option key={c} value={c}>
                {stageLabels[c]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={f.visibility} name="visibility" hint={f.visibilityHint}>
          <Select name="visibility" defaultValue={values?.visibility ?? "PUBLIC"}>
            <option value="PUBLIC">{f.public}</option>
            <option value="PRIVATE">{f.private}</option>
          </Select>
        </Field>
      </div>
      {orgs.length > 0 && (
        <Field label={f.organization} name="organizationId" optional hint={f.organizationHint}>
          <Select name="organizationId" defaultValue={values?.organizationId ?? ""}>
            <option value="">{f.personal}</option>
            {orgs.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <TagInput name="tech" label={common.technologies} defaultValue={values?.tech} max={20} presets={TECH_QUICK_PICKS} vocabulary={localizedGroups(TECH_GROUPS, t.labels.vocabularyGroups)} hint={f.techHint} />
        <TagInput name="topics" label={common.topics} defaultValue={values?.topics} max={15} presets={TOPIC_QUICK_PICKS} vocabulary={localizedGroups(TOPIC_GROUPS, t.labels.vocabularyGroups)} hint={f.topicsHint} />
      </div>
      <Field label={common.description} name="description" optional>
        <Textarea name="description" defaultValue={values?.description ?? ""} rows={6} maxLength={10000} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={f.goals} name="goals" optional>
          <Textarea name="goals" defaultValue={values?.goals ?? ""} rows={4} maxLength={3000} />
        </Field>
        <Field label={f.needs} name="needs" optional hint={f.needsHint}>
          <Textarea name="needs" defaultValue={values?.needs ?? ""} rows={4} maxLength={3000} />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={common.website} name="websiteUrl" optional>
          <Input name="websiteUrl" type="url" defaultValue={values?.websiteUrl ?? ""} placeholder="https://" />
        </Field>
        <Field label={common.repository} name="repoUrl" optional>
          <Input name="repoUrl" type="url" defaultValue={values?.repoUrl ?? ""} placeholder="https://github.com/…" />
        </Field>
      </div>
      <div className="flex flex-col gap-3">
        <Checkbox name="isOpenSource" label={f.openSource} defaultChecked={values?.isOpenSource} />
        <Checkbox name="acceptsBeginners" label={f.beginners} description={f.beginnersDescription} defaultChecked={values?.acceptsBeginners} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <ImageUpload name="logoKey" label={common.logo} purpose="logo" defaultKey={values?.logoKey} />
        <ImageUpload name="coverKey" label={common.coverImage} purpose="cover" shape="wide" defaultKey={values?.coverKey} />
      </div>
      <FormActions>
        <SubmitButton pendingLabel={common.saving}>{submitLabel}</SubmitButton>
      </FormActions>
    </ActionForm>
  );
}
