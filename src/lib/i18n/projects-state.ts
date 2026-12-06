import type { ActionState } from "@/lib/action-state";
import { projectsEn, type ProjectsMessages } from "./messages/projects";
import { translateActionState } from "./server-text";

/**
 * A result of the projects/teams/opportunities actions (I18N-04, #232), produced in English by the
 * services and schemas, translated through `projects.server` of a catalog. English passes unchanged.
 */
export function localizeProjectsStateWith<T>(state: ActionState<T>, t: ProjectsMessages): ActionState<T> {
  if (t === projectsEn) return state;
  return translateActionState(state, { from: projectsEn.server.messages, to: t.server.messages }, [
    { from: projectsEn.server.values, to: t.server.values },
    { from: projectsEn.labels.applicationStatus, to: t.labels.applicationStatus },
  ]);
}
