import { authProfileProbes } from "./auth-profile";
import { oppAppProbes } from "./opp-app";
import { orgProjectProbes } from "./org-project";
import { socialProbes } from "./social";
import { staffProbes } from "./staff";
import { teamsModerationProbes } from "./teams-moderation";
import type { ProbeTable } from "./types";

// The spread order matters only for readability; row ids are unique across files.
export const PROBES: ProbeTable = {
  ...authProfileProbes,
  ...orgProjectProbes,
  ...oppAppProbes,
  ...socialProbes,
  ...teamsModerationProbes,
  ...staffProbes,
};
