"use client";

import { useState } from "react";
import type { ActionState } from "@/lib/action-state";
import { enumKeys } from "@/lib/constants";
import { fill } from "@/lib/i18n/text";
import type { ProjectsMessages } from "@/lib/i18n/messages/projects";
import { ActionForm, Checkbox, Field, FormActions, Input, Select, SubmitButton, Textarea } from "@/components/ui/form";
import { TagInput } from "@/components/ui/tag-input";
import { localizedGroups, TOPIC_GROUPS, TOPIC_QUICK_PICKS } from "@/lib/project-vocabulary";
import { PositionPicker } from "@/components/position-picker";
import { isPositionLabel, positionCategory, positionLabelOf } from "@/lib/positions";
import { useLocale } from "@/components/i18n/client-i18n";

export type OpportunityFormValues = {
  id?: string;
  owner: string;
  position: string | null;
  title: string;
  description: string;
  category: string;
  collaborationType: string;
  workMode: string;
  location: string | null;
  experienceLevel: string | null;
  duration: string | null;
  commitment: string | null;
  compensationType: string;
  compensation: string | null;
  deadline: string;
  skills: string[];
  topics: string[];
  status?: string;
};

/** Catalog strings (I18N-04) the form needs, passed down by the server page. */
export type OpportunityFormText = Pick<ProjectsMessages, "opportunityForm" | "common"> & {
  labels: Pick<ProjectsMessages["labels"], "collaboration" | "opportunityCategory" | "workMode" | "experience" | "duration" | "commitment" | "compensation" | "vocabularyGroups">;
};

export function OpportunityForm({ action, owners, values, t }: { action: (p: ActionState, f: FormData) => Promise<ActionState>; owners: { value: string; label: string }[]; values?: OpportunityFormValues; t: OpportunityFormText }) {
  const f = t.opportunityForm;
  const common = t.common;
  const { collaboration: collaborationLabels, opportunityCategory: opportunityCategoryLabels, workMode: workModeLabels, experience: experienceLabels, duration: durationLabels, commitment: commitmentLabels, compensation: compensationLabels } = t.labels;
  const [workMode, setWorkMode] = useState(values?.workMode ?? "REMOTE");
  const [comp, setComp] = useState(values?.compensationType ?? "NONE");
  const [position, setPosition] = useState(values?.position ?? null);
  const [category, setCategory] = useState(values?.category ?? "ENGINEERING");
  const locale = useLocale();
  const positionLabel = positionLabelOf(position, locale);
  const isDraft = !values?.status || values.status === "DRAFT";
  return (
    <ActionForm action={action} className="panel flex flex-col gap-5 p-5">
      {values?.id && <input type="hidden" name="opportunityId" value={values.id} />}
      <Field label={f.publishedBy} name="owner" hint={values?.id ? f.publishedByFixed : f.publishedByHint}>
        <Select name="owner" defaultValue={values?.owner ?? owners[0]?.value} disabled={!!values?.id}>
          {owners.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </Field>
      {values?.id && <input type="hidden" name="owner" value={values.owner} />}
      <Field
        label={f.position}
        name="position"
        hint={f.positionHint}
      >
        <PositionPicker
          name="position"
          defaultValue={values?.position}
          placeholder={f.positionPlaceholder}
          onChange={([id]) => {
            setPosition(id ?? null);
            const c = id ? positionCategory(id) : null;
            if (c) setCategory(c);
          }}
        />
      </Field>
      <Field label={common.title} name="title" optional hint={f.titleHint}>
        <Input
          name="title"
          defaultValue={values?.title && !isPositionLabel(values.position, values.title) ? values.title : ""}
          maxLength={120}
          placeholder={positionLabel ? fill(f.titlePlaceholderFor, { position: positionLabel }) : f.titlePlaceholder}
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={f.collaboration} name="collaborationType">
          <Select name="collaborationType" defaultValue={values?.collaborationType ?? "VOLUNTEER"}>
            {enumKeys(collaborationLabels).map((v) => (
              <option key={v} value={v}>
                {collaborationLabels[v]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={common.category} name="category" hint={f.categoryHint}>
          <Select name="category" value={category} onChange={(e) => setCategory(e.target.value)}>
            {enumKeys(opportunityCategoryLabels).map((v) => (
              <option key={v} value={v}>
                {opportunityCategoryLabels[v]}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label={common.description} name="description" hint={f.descriptionHint}>
        <Textarea name="description" defaultValue={values?.description} required rows={7} maxLength={8000} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <TagInput name="skills" label={f.skills} defaultValue={values?.skills} max={15} hint={f.skillsHint} />
        <TagInput name="topics" label={common.topics} defaultValue={values?.topics} max={10} presets={TOPIC_QUICK_PICKS} vocabulary={localizedGroups(TOPIC_GROUPS, t.labels.vocabularyGroups)} hint={f.topicsHint} />
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={f.workMode} name="workMode">
          <Select name="workMode" value={workMode} onChange={(e) => setWorkMode(e.target.value)}>
            {enumKeys(workModeLabels).map((v) => (
              <option key={v} value={v}>
                {workModeLabels[v]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={common.location} name="location" optional={workMode === "REMOTE"} hint={workMode === "REMOTE" ? f.locationRemoteHint : f.locationOnsiteHint}>
          <Input name="location" defaultValue={values?.location ?? ""} maxLength={80} />
        </Field>
        <Field label={f.experience} name="experienceLevel" optional>
          <Select name="experienceLevel" defaultValue={values?.experienceLevel ?? ""}>
            <option value="">{common.anyLevel}</option>
            {enumKeys(experienceLabels).map((v) => (
              <option key={v} value={v}>
                {experienceLabels[v]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={f.duration} name="duration" optional>
          <Select name="duration" defaultValue={values?.duration ?? ""}>
            <option value="">{common.notSpecified}</option>
            {enumKeys(durationLabels).map((v) => (
              <option key={v} value={v}>
                {durationLabels[v]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={f.commitment} name="commitment" optional>
          <Select name="commitment" defaultValue={values?.commitment ?? ""}>
            <option value="">{common.notSpecified}</option>
            {enumKeys(commitmentLabels).map((v) => (
              <option key={v} value={v}>
                {commitmentLabels[v]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={f.deadline} name="deadline" optional>
          <Input name="deadline" type="date" defaultValue={values?.deadline ?? ""} />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={f.compensation} name="compensationType">
          <Select name="compensationType" value={comp} onChange={(e) => setComp(e.target.value)}>
            {enumKeys(compensationLabels).map((v) => (
              <option key={v} value={v}>
                {compensationLabels[v]}
              </option>
            ))}
          </Select>
        </Field>
        {comp !== "NONE" && (
          <Field label={f.compensationDetails} name="compensation" optional hint={f.compensationHint}>
            <Input name="compensation" defaultValue={values?.compensation ?? ""} maxLength={120} />
          </Field>
        )}
      </div>
      <div className="flex flex-col gap-3 rounded-md bg-sunken p-3">
        {isDraft ? (
          <Checkbox name="publish" label={f.publishNow} description={f.publishNowDescription} defaultChecked />
        ) : (
          <input type="hidden" name="publish" value="on" />
        )}
        {!values?.id && <Checkbox name="announce" label={f.announce} description={f.announceDescription} defaultChecked />}
      </div>
      <FormActions>
        <SubmitButton pendingLabel={common.saving}>{values?.id ? common.saveChanges : f.create}</SubmitButton>
      </FormActions>
    </ActionForm>
  );
}
