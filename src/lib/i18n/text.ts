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
