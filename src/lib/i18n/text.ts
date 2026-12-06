import { Fragment, createElement, type ReactNode } from "react";

const PLACEHOLDER = /\{(\w+)\}/g;

/** Fills `{name}` placeholders with text: `fill("Hi {name}", { name: "Ana" })`. Unknown names are left as they are. */
export function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(PLACEHOLDER, (match, key: string) => (Object.hasOwn(values, key) ? String(values[key]) : match));
}

/**
 * Fills `{name}` placeholders with elements, so a translated sentence keeps its own word order around
 * links and emphasis: `rich(t.agree, { terms: <Link …>{t.terms}</Link> })`.
 */
export function rich(template: string, values: Record<string, ReactNode>): ReactNode[] {
  return template.split(PLACEHOLDER).map((part, i) => {
    if (i % 2 === 0) return part;
    return createElement(Fragment, { key: i }, Object.hasOwn(values, part) ? values[part] : `{${part}}`);
  });
}

/** A table of English text and its translation, matched by key (`a.b` for a nested section). */
export type TextTable = { from: Readonly<Record<string, string>>; to: Readonly<Record<string, string>> };

type Section = { readonly [key: string]: unknown };

function flatten(node: unknown, path: string, out: Record<string, string>): Record<string, string> {
  if (typeof node === "string") out[path] = node;
  else if (node && typeof node === "object" && !Array.isArray(node)) {
    for (const [key, value] of Object.entries(node)) flatten(value, path ? `${path}.${key}` : key, out);
  }
  return out;
}

const tables = new WeakMap<Section, WeakMap<Section, TextTable>>();

/** The table of an English catalog section and the same section in another language (nested keys flattened). */
export function sectionTable(from: Section, to: Section): TextTable {
  let byTarget = tables.get(from);
  if (!byTarget) tables.set(from, (byTarget = new WeakMap()));
  let table = byTarget.get(to);
  if (!table) byTarget.set(to, (table = { from: flatten(from, "", {}), to: flatten(to, "", {}) }));
  return table;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const templates = new Map<string, { re: RegExp; names: string[] }>();
function compile(template: string) {
  let entry = templates.get(template);
  if (!entry) {
    // split() with a capture group alternates literal text and placeholder names.
    const parts = template.split(PLACEHOLDER);
    const names = parts.filter((_, i) => i % 2 === 1);
    const source = parts.map((part, i) => (i % 2 === 0 ? escapeRe(part) : "(.+?)")).join("");
    entry = { re: new RegExp(`^${source}$`, "s"), names };
    templates.set(template, entry);
  }
  return entry;
}

function translateValue(value: string, values: readonly TextTable[]): string {
  for (const { from, to } of values) {
    for (const [key, text] of Object.entries(from)) if (text === value && to[key] !== undefined) return to[key];
  }
  return value;
}

/**
 * Translates English text through one or more tables of known messages: an exact match in any table
 * first, then templates (in table order) whose `{name}` placeholders capture the varying part, which is
 * itself translated when it appears in one of `values` (field labels, statuses). Text no table knows is
 * returned unchanged. Holds no catalog, so the browser can use it too (the image uploader's errors);
 * server messages go through `localizeServerText` (src/lib/i18n/server-text.ts).
 */
export function translateText(text: string, messages: TextTable | readonly TextTable[], values: readonly TextTable[] = []): string {
  const list: readonly TextTable[] = Array.isArray(messages) ? messages : [messages as TextTable];
  for (const { from, to } of list) {
    for (const [key, template] of Object.entries(from)) if (template === text && to[key] !== undefined) return to[key];
  }
  for (const { from, to } of list) {
    for (const [key, template] of Object.entries(from)) {
      const target = to[key];
      if (target === undefined || !template.includes("{")) continue;
      const { re, names } = compile(template);
      if (names.length === 0) continue;
      const match = re.exec(text);
      if (!match) continue;
      return fill(target, Object.fromEntries(names.map((name, i) => [name, translateValue(match[i + 1] ?? "", values)])));
    }
  }
  return text;
}
