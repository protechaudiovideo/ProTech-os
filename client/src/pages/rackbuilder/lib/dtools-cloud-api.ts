import { customFetch, type ProposalImport } from '@/pages/rackbuilder/api';

export type CloudProject = { id: string; name: string; number: string | null; stage: string | null; modifiedDate: string | null };
export type CloudProjectPage = { projects: CloudProject[]; totalProjects: number; page: number; pageSize: number };
export type CloudPreviewRow = { id: string; manufacturer: string; model: string; quantity: number; location: string; deviceId: null; matchReason: string };
export type CloudPreview = { project: { id: string; name: string }; rows: CloudPreviewRow[]; warnings: string[]; modifiedDate: string | null; fingerprint: string };
export type CloudImport = ProposalImport & { source?: { provider: 'dtools-cloud'; projectId: string; modifiedDate: string | null } };

const base = '/api/dtools-cloud';
export const testConnection = () => customFetch<{ connected: boolean; error?: string }>(`${base}/connection-test`, { method: 'POST' });
export const listCloudProjects = (page: number, pageSize: number, search: string) =>
  customFetch<CloudProjectPage>(`${base}/projects?${new URLSearchParams({ page: String(page), pageSize: String(pageSize), search })}`);
export const previewCloudProject = (id: string) => customFetch<CloudPreview>(`${base}/projects/${encodeURIComponent(id)}/preview`);
export const importCloudProject = (id: string, body: { projectId: string; expectedFingerprint: string; expectedModifiedDate?: string; reimportOf?: string }) =>
  customFetch<CloudImport>(`${base}/projects/${encodeURIComponent(id)}/import`, { method: 'POST', body: JSON.stringify(body) });

/** Human error text by HTTP status; never echoes credentials. */
export function cloudError(e: unknown): { title: string; detail: string } {
  const status = (e as { status?: number } | null)?.status;
  const msg = (e as Error | null)?.message ?? '';
  if (status === 401) return { title: 'D-Tools Cloud rejected the credential', detail: 'The server-held API key was not accepted, or your session expired. An admin should verify the key, then retry.' };
  if (status === 403) return { title: 'Not permitted', detail: 'Your role or the D-Tools API key does not allow this action.' };
  if (status === 429) return { title: 'D-Tools Cloud rate limit reached', detail: 'Too many requests in a short time. Wait a minute, then retry.' };
  if (status === 404) return { title: 'Not found', detail: 'This Cloud project is no longer available.' };
  if (status === 409) return { title: 'Cloud project changed', detail: 'The Cloud equipment changed since this preview. The preview has been refreshed; review it and confirm again.' };
  if (!status) return { title: 'Network problem', detail: 'D-Tools Cloud could not be reached. Check the connection and retry.' };
  return { title: 'D-Tools Cloud request failed', detail: msg || `Server responded ${status}.` };
}
