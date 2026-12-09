export type ExportAudience = 'client' | 'technician';
export interface ExportSelection { rackId: string; version: number }

/** Authenticated same-origin request: never navigate to a public object URL. */
export async function exportProjectPdf(projectId: string, audience: ExportAudience, racks: ExportSelection[]): Promise<Blob> {
  const response = await fetch(`/api/rackbuilder/projects/${encodeURIComponent(projectId)}/export.pdf`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/pdf' },
    body: JSON.stringify({ audience, racks }),
  });
  if (!response.ok) {
    let message = `Export failed (${response.status})`;
    try {
      const body: unknown = await response.json();
      if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string') message = body.error;
    } catch { /* HTTP status still reported. */ }
    throw new Error(message);
  }
  const blob = await response.blob();
  if (blob.type !== 'application/pdf' || !blob.size) throw new Error('Server did not return a PDF.');
  return blob;
}