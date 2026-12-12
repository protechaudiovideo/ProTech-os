// The KGEAR app's API client (web/lib/api.ts). Same calls; saved projects moved from /api/projects to
// /api/kgear/projects, and the cookie is ProTech OS's own session.
import type {
  Speaker,
  ApplicationType,
  PowerRange,
  ProjectResult,
} from "./kgear-data";

const API_BASE = "/api/kgear";

export interface ApplicationTypeInfo {
  label: string;
  range: PowerRange;
  description: string;
}

interface AppTypesResponse {
  types: Record<ApplicationType, ApplicationTypeInfo>;
  order: ApplicationType[];
}

let cachedSpeakers: Speaker[] | null = null;
let cachedAppTypes: AppTypesResponse | null = null;

export async function fetchSpeakers(): Promise<Speaker[]> {
  if (cachedSpeakers) return cachedSpeakers;
  const res = await fetch(`${API_BASE}/speakers`, { credentials: "same-origin" });
  if (!res.ok) throw new Error("Failed to fetch speakers");
  cachedSpeakers = await res.json();
  return cachedSpeakers!;
}

export async function fetchApplicationTypes(): Promise<AppTypesResponse> {
  if (cachedAppTypes) return cachedAppTypes;
  const res = await fetch(`${API_BASE}/application-types`, { credentials: "same-origin" });
  if (!res.ok) throw new Error("Failed to fetch application types");
  cachedAppTypes = await res.json();
  return cachedAppTypes!;
}

export interface ProjectZoneInput {
  name: string;
  appType: ApplicationType;
  speakers: { speakerId: string; count: number }[];
}

export async function fetchProjectOptimization(
  zones: ProjectZoneInput[]
): Promise<ProjectResult> {
  const res = await fetch(`${API_BASE}/project`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ zones }),
  });
  if (!res.ok) throw new Error("Failed to optimize project");
  return res.json();
}

export interface SavedProject {
  id: number;
  user_id: string;
  name: string;
  data: any;
  created_at: string;
  updated_at: string;
  /** The job this design is for (plan 5.11; set through the job link). */
  core_project_id?: string | null;
  job?: { id: string; name: string; number: string | null; customerId: string | null; customerName: string | null } | null;
}

export async function fetchProjects(): Promise<SavedProject[]> {
  const res = await fetch(`${API_BASE}/projects`, { credentials: "same-origin" });
  if (!res.ok) throw new Error("Failed to fetch projects");
  const data = await res.json();
  return data.projects;
}

export async function saveProject(name: string, data: unknown): Promise<SavedProject> {
  const res = await fetch(`${API_BASE}/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ name, data }),
  });
  if (!res.ok) throw new Error("Failed to save project");
  const result = await res.json();
  return result.project;
}

export async function updateSavedProject(id: number, name: string, data: unknown): Promise<SavedProject> {
  const res = await fetch(`${API_BASE}/projects/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ name, data }),
  });
  if (!res.ok) throw new Error("Failed to update project");
  const result = await res.json();
  return result.project;
}

export async function deleteSavedProject(id: number): Promise<void> {
  const res = await fetch(`${API_BASE}/projects/${id}`, {
    method: "DELETE",
    credentials: "same-origin",
  });
  if (!res.ok) throw new Error("Failed to delete project");
}
