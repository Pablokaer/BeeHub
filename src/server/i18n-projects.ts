import "server-only";
import type { ActionState } from "@/lib/action-state";
import { localizeProjectsStateWith } from "@/lib/i18n/projects-state";
import { getI18n } from "./i18n";

/**
 * Wraps the result of a projects/teams/opportunities action (I18N-04, #232) and translates a failure
 * into the request's language: services and schemas throw English text, which this maps through
 * `projects.server` in the catalog. Success messages come straight from the catalog in the action.
 */
export async function localized<T>(result: Promise<ActionState<T>>): Promise<ActionState<T>> {
  const state = await result;
  if (!state || state.ok) return state;
  const { t } = await getI18n();
  return localizeProjectsStateWith(state, t.projects);
}
