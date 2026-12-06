"use client";

import { useState } from "react";
import { Pencil, Plus } from "lucide-react";
import type { Education, Experience } from "@/generated/prisma/client";
import { formatMonth, toDateInput } from "@/lib/format";
import { deleteEducationAction, deleteExperienceAction, saveEducationAction, saveExperienceAction } from "@/app/actions/settings";
import { ActionForm, Field, Input, SubmitButton, Textarea } from "@/components/ui/form";
import { ActionButton } from "@/components/ui/action-button";
import { Button } from "@/components/ui/button";
import { fill } from "@/lib/i18n/text";
import type { Locale } from "@/lib/i18n/locales";
import type { Messages } from "@/lib/i18n/messages/en";

type T = Messages["profiles"]["edit"]["history"];

function Shell({ title, onAdd, adding, children, t }: { title: string; onAdd: () => void; adding: boolean; children: React.ReactNode; t: T }) {
  return (
    <section className="panel mt-5 p-5" aria-label={title}>
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold">{title}</h2>
        {!adding && (
          <Button variant="secondary" size="sm" onClick={onAdd}>
            <Plus className="size-4" aria-hidden /> {t.add}
          </Button>
        )}
      </div>
      {children}
    </section>
  );
}

function ExperienceForm({ item, onDone, t }: { item?: Experience; onDone: () => void; t: T }) {
  return (
    <ActionForm action={saveExperienceAction} onSuccess={onDone} className="grid gap-3 rounded-md border border-line bg-sunken/60 p-4 sm:grid-cols-2">
      {item && <input type="hidden" name="id" value={item.id} />}
      <Field label={t.title} name="title">
        <Input name="title" defaultValue={item?.title} required />
      </Field>
      <Field label={t.company} name="company">
        <Input name="company" defaultValue={item?.company} required />
      </Field>
      <Field label={t.startDate} name="startDate">
        <Input name="startDate" type="date" defaultValue={toDateInput(item?.startDate)} required />
      </Field>
      <Field label={t.endDate} name="endDate" optional hint={t.endDateHint}>
        <Input name="endDate" type="date" defaultValue={toDateInput(item?.endDate)} />
      </Field>
      <Field label={t.location} name="location" optional className="sm:col-span-2">
        <Input name="location" defaultValue={item?.location ?? ""} />
      </Field>
      <Field label={t.description} name="description" optional className="sm:col-span-2">
        <Textarea name="description" defaultValue={item?.description ?? ""} rows={3} />
      </Field>
      <div className="flex justify-end gap-2 sm:col-span-2">
        <Button variant="ghost" onClick={onDone}>
          {t.cancel}
        </Button>
        <SubmitButton size="sm">{t.save}</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function ExperienceEditor({ items, t, locale }: { items: Experience[]; t: T; locale: Locale }) {
  const [editing, setEditing] = useState<string | "new" | null>(null);
  return (
    <Shell title={t.experience} onAdd={() => setEditing("new")} adding={editing === "new"} t={t}>
      {editing === "new" && <ExperienceForm onDone={() => setEditing(null)} t={t} />}
      {items.length === 0 && editing !== "new" && <p className="text-sm text-muted">{t.experienceEmpty}</p>}
      <ul className="flex flex-col divide-y divide-line">
        {items.map((e) =>
          editing === e.id ? (
            <li key={e.id} className="py-3">
              <ExperienceForm item={e} onDone={() => setEditing(null)} t={t} />
            </li>
          ) : (
            <li key={e.id} className="flex items-start justify-between gap-3 py-3">
              <div>
                <p className="text-sm font-medium">{e.title}</p>
                <p className="text-[13px] text-ink-2">{e.company}</p>
                <p className="text-xs text-muted">
                  {formatMonth(e.startDate, locale)} – {e.endDate ? formatMonth(e.endDate, locale) : t.present}
                </p>
              </div>
              <div className="flex gap-1">
                <Button variant="ghost" size="sm" aria-label={fill(t.edit, { name: e.title })} onClick={() => setEditing(e.id)}>
                  <Pencil className="size-3.5" />
                </Button>
                <ActionButton action={deleteExperienceAction} fields={{ id: e.id }} variant="ghost" confirm={t.deleteConfirm}>
                  {t.delete}
                </ActionButton>
              </div>
            </li>
          ),
        )}
      </ul>
    </Shell>
  );
}

function EducationForm({ item, onDone, t }: { item?: Education; onDone: () => void; t: T }) {
  return (
    <ActionForm action={saveEducationAction} onSuccess={onDone} className="grid gap-3 rounded-md border border-line bg-sunken/60 p-4 sm:grid-cols-2">
      {item && <input type="hidden" name="id" value={item.id} />}
      <Field label={t.school} name="school" className="sm:col-span-2">
        <Input name="school" defaultValue={item?.school} required />
      </Field>
      <Field label={t.degree} name="degree" optional>
        <Input name="degree" defaultValue={item?.degree ?? ""} />
      </Field>
      <Field label={t.field} name="field" optional>
        <Input name="field" defaultValue={item?.field ?? ""} />
      </Field>
      <Field label={t.startYear} name="startYear" optional>
        <Input name="startYear" type="number" min={1950} max={2100} defaultValue={item?.startYear ?? ""} />
      </Field>
      <Field label={t.endYear} name="endYear" optional>
        <Input name="endYear" type="number" min={1950} max={2100} defaultValue={item?.endYear ?? ""} />
      </Field>
      <div className="flex justify-end gap-2 sm:col-span-2">
        <Button variant="ghost" onClick={onDone}>
          {t.cancel}
        </Button>
        <SubmitButton size="sm">{t.save}</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function EducationEditor({ items, t }: { items: Education[]; t: T }) {
  const [editing, setEditing] = useState<string | "new" | null>(null);
  return (
    <Shell title={t.education} onAdd={() => setEditing("new")} adding={editing === "new"} t={t}>
      {editing === "new" && <EducationForm onDone={() => setEditing(null)} t={t} />}
      {items.length === 0 && editing !== "new" && <p className="text-sm text-muted">{t.educationEmpty}</p>}
      <ul className="flex flex-col divide-y divide-line">
        {items.map((e) =>
          editing === e.id ? (
            <li key={e.id} className="py-3">
              <EducationForm item={e} onDone={() => setEditing(null)} t={t} />
            </li>
          ) : (
            <li key={e.id} className="flex items-start justify-between gap-3 py-3">
              <div>
                <p className="text-sm font-medium">{e.school}</p>
                <p className="text-[13px] text-ink-2">{[e.degree, e.field].filter(Boolean).join(", ")}</p>
                {(e.startYear || e.endYear) && <p className="text-xs text-muted">{[e.startYear, e.endYear].filter(Boolean).join(" – ")}</p>}
              </div>
              <div className="flex gap-1">
                <Button variant="ghost" size="sm" aria-label={fill(t.edit, { name: e.school })} onClick={() => setEditing(e.id)}>
                  <Pencil className="size-3.5" />
                </Button>
                <ActionButton action={deleteEducationAction} fields={{ id: e.id }} variant="ghost" confirm={t.deleteConfirm}>
                  {t.delete}
                </ActionButton>
              </div>
            </li>
          ),
        )}
      </ul>
    </Shell>
  );
}
