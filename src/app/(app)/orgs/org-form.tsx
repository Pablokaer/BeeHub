"use client";

import { useState } from "react";
import type { ActionState } from "@/lib/action-state";
import { enumKeys } from "@/lib/constants";
import { fill } from "@/lib/i18n/text";
import type { ProjectsMessages } from "@/lib/i18n/messages/projects";
import { slugify } from "@/lib/slug";
import { ActionForm, Field, FormActions, Input, Select, SubmitButton, Textarea } from "@/components/ui/form";
import { TagInput } from "@/components/ui/tag-input";
import { ImageUpload } from "@/components/ui/image-upload";

export type OrgFormValues = {
  id?: string;
  name: string;
  slug: string;
  type: string;
  tagline: string | null;
  description: string | null;
  industry: string | null;
  website: string | null;
  location: string | null;
  size: string | null;
  logoKey: string | null;
  coverKey: string | null;
  tags: string[];
};

export function OrgForm({
  action,
  values,
  submitLabel,
  canChangeSlug = true,
  t,
}: {
  action: (p: ActionState, f: FormData) => Promise<ActionState>;
  values?: OrgFormValues;
  submitLabel: string;
  canChangeSlug?: boolean;
  /** Catalog strings (I18N-04): this form's, the area's common ones and the enum labels. */
  t: Pick<ProjectsMessages, "orgForm" | "common"> & { labels: Pick<ProjectsMessages["labels"], "orgType" | "orgSize"> };
}) {
  const f = t.orgForm;
  const common = t.common;
  const { orgType: typeLabels, orgSize: sizeLabels } = t.labels;
  const [slug, setSlug] = useState(values?.slug ?? "");
  const [touched, setTouched] = useState(!!values?.id);
  return (
    <ActionForm action={action} className="panel flex flex-col gap-5 p-5">
      {values?.id && <input type="hidden" name="organizationId" value={values.id} />}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={f.name} name="name">
          <Input name="name" defaultValue={values?.name} required maxLength={100} onChange={(e) => !touched && setSlug(slugify(e.target.value))} />
        </Field>
        <Field label={f.url} name="slug" hint={fill(f.urlHint, { slug: slug || f.slugExample })}>
          <Input
            name="slug"
            value={slug}
            readOnly={!canChangeSlug}
            onChange={(e) => {
              setTouched(true);
              setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""));
            }}
            required
          />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={f.type} name="type">
          <Select name="type" defaultValue={values?.type ?? "STARTUP"}>
            {enumKeys(typeLabels).map((v) => (
              <option key={v} value={v}>
                {typeLabels[v]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={f.sector} name="industry" optional>
          <Input name="industry" defaultValue={values?.industry ?? ""} maxLength={80} placeholder={f.sectorPlaceholder} />
        </Field>
        <Field label={f.size} name="size" optional>
          <Select name="size" defaultValue={values?.size ?? ""}>
            <option value="">{common.notSpecified}</option>
            {enumKeys(sizeLabels).map((v) => (
              <option key={v} value={v}>
                {sizeLabels[v]}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label={f.tagline} name="tagline" optional>
        <Input name="tagline" defaultValue={values?.tagline ?? ""} maxLength={140} />
      </Field>
      <Field label={common.description} name="description" optional>
        <Textarea name="description" defaultValue={values?.description ?? ""} rows={6} maxLength={5000} />
      </Field>
      <TagInput name="tags" label={f.tags} defaultValue={values?.tags} max={20} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={common.website} name="website" optional>
          <Input name="website" type="url" defaultValue={values?.website ?? ""} placeholder="https://" />
        </Field>
        <Field label={common.location} name="location" optional>
          <Input name="location" defaultValue={values?.location ?? ""} maxLength={80} />
        </Field>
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
