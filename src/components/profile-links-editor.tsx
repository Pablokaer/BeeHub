"use client";

import { useRef, useState } from "react";
import { BriefcaseBusiness, Code2, Globe, Link2, Trash2 } from "lucide-react";
import { WEBSITE_LABEL, type ProfileLink } from "@/lib/profile-links";
import { fill } from "@/lib/i18n/text";
import type { Messages } from "@/lib/i18n/messages/en";
import { Button } from "./ui/button";
import { Field, Input, useFieldError } from "./ui/form";

type T = Messages["profiles"]["edit"]["links"];

/**
 * `value` is the label saved with the link: product names as they are, and the personal website
 * in English (WEBSITE_LABEL), which profiles show translated. "Other" saves what the member types.
 */
const platforms = (t: T) => [
  { value: "LinkedIn", name: "LinkedIn", placeholder: t.linkedinPlaceholder, Icon: BriefcaseBusiness, username: true },
  { value: "GitHub", name: "GitHub", placeholder: t.githubPlaceholder, Icon: Code2, username: true },
  { value: WEBSITE_LABEL, name: t.website, placeholder: t.websitePlaceholder, Icon: Globe, username: false },
  { value: null, name: t.other, placeholder: t.otherPlaceholder, Icon: Link2, username: false },
];

export function ProfileLinksEditor({ initialLinks = [], t }: { initialLinks?: ProfileLink[]; t: T }) {
  const [rows, setRows] = useState(() => initialLinks.map((link, id) => ({ ...link, id })));
  const nextId = useRef(initialLinks.length);
  const error = useFieldError("links");
  const options = platforms(t);
  const add = (value: string | null) => {
    if (rows.length >= 8) return;
    const id = nextId.current++;
    setRows(all => [...all, { id, label: value ?? "", url: "" }]);
  };
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <p className="text-sm text-muted">{t.intro}</p>
      <div className="flex flex-wrap gap-2" role="group" aria-label={t.addPlatform}>
        {options.map(({ value, name, Icon }) => <Button key={name} variant="secondary" size="sm" disabled={rows.length >= 8} onClick={() => add(value)}><Icon className="size-4" aria-hidden />{name}</Button>)}
      </div>
      {rows.map(row => {
        const preset = options.find(p => p.value !== null && p.value === row.label);
        const name = preset?.name ?? (row.label || t.otherLink);
        return (
          <div key={row.id} className="flex min-w-0 items-start gap-2 border-t border-line pt-4">
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              {preset ? <><p className="text-sm font-medium">{preset.name}</p><input type="hidden" name="links[].label" value={preset.value ?? ""} /></> : <Field label={t.linkName}><Input name="links[].label" value={row.label} onChange={e => setRows(all => all.map(r => r.id === row.id ? { ...r, label: e.target.value } : r))} placeholder={t.linkNamePlaceholder} maxLength={40} /></Field>}
              <Field label={fill(preset?.username ? t.urlOrUsername : t.urlLabel, { name })}>
                <Input name="links[].url" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={row.url} onChange={e => setRows(all => all.map(r => r.id === row.id ? { ...r, url: e.target.value } : r))} placeholder={preset?.placeholder ?? "https://"} maxLength={500} />
              </Field>
            </div>
            <Button variant="ghost" aria-label={fill(t.removeLink, { name: preset?.name ?? (row.label || t.linkFallback) })} onClick={() => setRows(all => all.filter(r => r.id !== row.id))}><Trash2 className="size-4" aria-hidden /></Button>
          </div>
        );
      })}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <p className="text-xs text-muted">{fill(t.count, { count: rows.length })}</p>
    </div>
  );
}
