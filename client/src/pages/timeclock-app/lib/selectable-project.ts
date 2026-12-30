import type { Project } from "@shared/schema/timeclock";

// The API can retain historical or unresolved jobs for reporting without
// offering them on new shifts. The server checks eligibility again on save.
export type TimeclockJob = Project & { selectable?: boolean; selectionIssue?: string | null };

export function canSelect(project: TimeclockJob) {
  return project.status === "active" && project.selectable !== false;
}

export function selectedJob(projects: Project[], id?: string | null) {
  return projects.find(project => project.id === id && canSelect(project));
}
