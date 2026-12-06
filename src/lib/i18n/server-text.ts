import type { ActionState } from "@/lib/action-state";
import type { Locale } from "./locales";
import { feedEn, feedPtBR, type FeedMessages } from "./messages/feed";
import { noticesEn, noticesPtBR, type NoticesMessages } from "./messages/notices";
import { profilesEn, profilesPtBR, type ProfilesMessages } from "./messages/profiles";
import { projectsEn, projectsPtBR, type ProjectsMessages } from "./messages/projects";
import { sectionTable, translateText, type TextTable } from "./text";

/**
 * Server text in the request's language (I18N-06, #241): the one translation step for every action
 * result and flash. Services and zod schemas keep producing English (they also run in jobs, scripts and
 * tests, and their messages stay stable in logs); `runAction` and `setFlash` (src/server/action-utils.ts)
 * pass what reaches the member through `localizeServerText`.
 *
 * Each area keeps one table of its server text, word for word, in its catalog module; the shared
 * messages (src/server/errors.ts defaults, the shared zod helpers, auth and token pages) live once in
 * `notices.serverText`, and no area repeats them (tests/unit/i18n-server-text.test.ts). A message is
 * matched whole in any table first, then against the `{name}` templates, the areas' before the shared
 * ones, so an area's own wording ("Comment is required") wins over a generic template ("{label} is
 * required"). A captured value is translated when it is a known field label or status. Text no table
 * knows (user content, an already translated catalog string) comes back unchanged.
 */
export { sectionTable, translateText as translateServerText, type TextTable };

type Catalogs = { notices: NoticesMessages; feed: FeedMessages; profiles: ProfilesMessages; projects: ProjectsMessages };

const CATALOGS: Record<Locale, Catalogs> = {
  en: { notices: noticesEn, feed: feedEn, profiles: profilesEn, projects: projectsEn },
  "pt-BR": { notices: noticesPtBR, feed: feedPtBR, profiles: profilesPtBR, projects: projectsPtBR },
};

/** The table of each area, in matching order for templates: the areas first, the shared messages last. */
export const SERVER_TEXT_AREAS = {
  feed: (c: Catalogs) => c.feed.server,
  profiles: (c: Catalogs) => c.profiles.server,
  projects: (c: Catalogs) => c.projects.server.messages,
  shared: (c: Catalogs) => c.notices.serverText,
} as const;

/** Words the messages capture and that are translated too: field labels, opportunity and application statuses. */
const VALUES = [(c: Catalogs) => c.notices.fieldLabels, (c: Catalogs) => c.projects.server.values, (c: Catalogs) => c.projects.labels.applicationStatus];

const tablesByLocale = new Map<Locale, { messages: TextTable[]; values: TextTable[] }>();

/** Every server-text table between English and `locale`. */
export function serverTextTables(locale: Locale): { messages: TextTable[]; values: TextTable[] } {
  let tables = tablesByLocale.get(locale);
  if (!tables) {
    const en = CATALOGS.en;
    const to = CATALOGS[locale];
    tables = {
      messages: Object.values(SERVER_TEXT_AREAS).map((pick) => sectionTable(pick(en), pick(to))),
      values: VALUES.map((pick) => sectionTable(pick(en), pick(to))),
    };
    tablesByLocale.set(locale, tables);
  }
  return tables;
}

/** One server message in the request's language; unknown or already translated text is returned unchanged. */
export function localizeServerText(locale: Locale, text: string): string {
  if (locale === "en" || !text) return text;
  const { messages, values } = serverTextTables(locale);
  return translateText(text, messages, values);
}

/** Field errors ({ field: message }) in the request's language. */
export function localizeFieldErrors(locale: Locale, errors: Record<string, string>): Record<string, string> {
  if (locale === "en") return errors;
  return Object.fromEntries(Object.entries(errors).map(([field, message]) => [field, localizeServerText(locale, message)]));
}

/** An action result with its message (a toast or an error) and field errors in the request's language. */
export function localizeActionState<T>(locale: Locale, state: ActionState<T>): ActionState<T> {
  if (!state || locale === "en") return state;
  if (state.ok) return state.message ? { ...state, message: localizeServerText(locale, state.message) } : state;
  return {
    ...state,
    message: localizeServerText(locale, state.message),
    ...(state.fieldErrors && { fieldErrors: localizeFieldErrors(locale, state.fieldErrors) }),
  };
}

/** A failed action result translated through the given tables; other results unchanged. For tables of one's own (tests). */
export function translateActionState<T>(state: ActionState<T>, messages: TextTable | readonly TextTable[], values: readonly TextTable[] = []): ActionState<T> {
  if (!state || state.ok) return state;
  const tr = (text: string) => translateText(text, messages, values);
  return {
    ...state,
    message: tr(state.message),
    ...(state.fieldErrors && { fieldErrors: Object.fromEntries(Object.entries(state.fieldErrors).map(([field, text]) => [field, tr(text)])) }),
  };
}
