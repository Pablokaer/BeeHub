/**
 * Translates a message produced in English (a service error, an action toast, a zod message) into
 * another catalog. `from` is a section of the English catalog that holds the message, word for word,
 * either as a plain string or as a template with `{name}` placeholders; `to` is the same section in the
 * target language. A template matches when the message has the same text around the placeholders, and
 * the captured values fill the target's placeholders. A message `from` doesn't hold comes back as it is.
 *
 * Services keep throwing in English (they run outside requests too: jobs, scripts, tests), and the
 * request's adapter (a server action, a client reading an API error) translates at the edge.
 */

type Section = { readonly [key: string]: unknown };
type Pattern = { path: string[]; exact?: string; regex?: RegExp; names?: string[] };

const compiled = new WeakMap<Section, Pattern[]>();
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function patterns(from: Section): Pattern[] {
  const cached = compiled.get(from);
  if (cached) return cached;
  const out: Pattern[] = [];
  const walk = (node: unknown, path: string[]) => {
    if (typeof node === "string") {
      const names = [...node.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? "");
      if (names.length === 0) out.push({ path, exact: node });
      else out.push({ path, names, regex: new RegExp(`^${node.split(/\{\w+\}/).map(escape).join("(.+?)")}$`, "s") });
    } else if (node && typeof node === "object" && !Array.isArray(node)) {
      for (const [k, v] of Object.entries(node)) walk(v, [...path, k]);
    }
  };
  walk(from, []);
  // Plain strings first, so a template never shadows an exact message.
  out.sort((a, b) => Number(!a.exact) - Number(!b.exact));
  compiled.set(from, out);
  return out;
}

function at(section: Section, path: string[]): string | undefined {
  let node: unknown = section;
  for (const key of path) node = node && typeof node === "object" ? (node as Section)[key] : undefined;
  return typeof node === "string" ? node : undefined;
}

export function localizeMessage(message: string, from: Section, to: Section): string {
  if (from === to) return message;
  for (const p of patterns(from)) {
    if (p.exact !== undefined) {
      if (p.exact === message) return at(to, p.path) ?? message;
      continue;
    }
    const m = p.regex?.exec(message);
    if (!m) continue;
    const target = at(to, p.path);
    if (!target) return message;
    const values = new Map((p.names ?? []).map((name, i) => [name, m[i + 1] ?? ""]));
    return target.replace(/\{(\w+)\}/g, (whole, name: string) => values.get(name) ?? whole);
  }
  return message;
}

/** `localizeMessage` over each value of a field-error map. */
export function localizeFieldErrors(errors: Record<string, string>, from: Section, to: Section): Record<string, string> {
  return Object.fromEntries(Object.entries(errors).map(([k, v]) => [k, localizeMessage(v, from, to)]));
}
