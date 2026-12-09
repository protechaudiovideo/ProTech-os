import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  customFetch, getListProjectsQueryKey, getGetProjectQueryKey, getGetSavedRackQueryKey, getListRackVersionsQueryKey,
  getListDevicesQueryKey, getGetDeviceQueryKey,
  type Device, type DeviceSnapshot, type RackDoc, type RackFinding, type SummaryTotals,
} from '@/pages/rackbuilder/api';

/* Typed clients for the standards / templates / layout-preview / evidence endpoints.
   All go through the authenticated customFetch wrapper (same auth as generated hooks). */

export interface RackStandards {
  id: string; revision: number; ventilationGapU: number; reservedU: number[]; groupOrder: string[]; heavyLow: boolean; updatedAt: string;
}
export interface StandardsInput { expectedRevision: number; ventilationGapU: number; reservedU: number[]; groupOrder: string[]; heavyLow: boolean }
export interface RackTemplate { id: string; name: string; description: string; doc: RackDoc; createdAt: string; updatedAt: string }
export interface TemplateInput { name: string; description: string; doc: RackDoc }
export interface Unplaced { deviceId: string; quantity: number; reason?: string }
export interface LayoutPreview {
  planId: string; doc: RackDoc; snapshots: DeviceSnapshot[]; findings: RackFinding[]; totals: SummaryTotals; valid: boolean;
  unplaced: Unplaced[]; standards: RackStandards; diff: { added: unknown[]; removed: unknown[]; moved: unknown[] };
}
export interface Evidence {
  id: string; deviceId: string; actorId: string; sourceUrl: string; checkedAt: string; notes?: string | null; verified: boolean; createdAt: string;
  /** Display field the backend is adding; any of these may be present. Never render an empty actor. */
  actorName?: string | null; actorEmail?: string | null; actorDisplay?: string | null;
}
export const evidenceActor = (e: Evidence) => (e.actorDisplay || e.actorName || e.actorEmail || '').trim() || null;
export interface LayoutPlan { id: string; rackId?: string | null; projectId?: string | null; status?: string; unplaced: Unplaced[]; createdAt?: string; acceptedAt?: string | null }
export interface AcceptResult { rackId: string; version: number; plan: LayoutPlan; current: unknown }
export interface AcceptInput { projectId: string; rackId?: string; expectedVersion: number; unverifiedDraft: boolean }
export interface PlaceInput { deviceId: string; quantity: number; uBottom: number; expectedVersion: number }
export interface EvidenceInput { sourceUrl: string; checkedAt: string; notes?: string; verified: boolean }

const json = (method: string, body?: unknown): RequestInit => ({
  method, credentials: 'include', headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});

export const standardsKey = ['/api/rack-standards'] as const;
export const templatesKey = ['/api/rack-templates'] as const;
export const evidenceKey = (id: string) => ['/api/devices', id, 'evidence'] as const;

export function useStandards() {
  return useQuery({ queryKey: standardsKey, queryFn: () => customFetch<RackStandards>('/api/rack-standards', { credentials: 'include' }) });
}
export function useUpdateStandards() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (b: StandardsInput) => customFetch<RackStandards>('/api/rack-standards', json('PUT', b)),
    onSuccess: (s) => qc.setQueryData(standardsKey, s),
  });
}

export function useTemplates() {
  return useQuery({ queryKey: templatesKey, queryFn: () => customFetch<RackTemplate[]>('/api/rack-templates', { credentials: 'include' }) });
}
export function useSaveTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id?: string; data: TemplateInput }) =>
      id ? customFetch<RackTemplate>(`/api/rack-templates/${id}`, json('PATCH', data)) : customFetch<RackTemplate>('/api/rack-templates', json('POST', data)),
    onSuccess: () => qc.invalidateQueries({ queryKey: templatesKey }),
  });
}
export function useDeleteTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => customFetch<{ deleted: true }>(`/api/rack-templates/${id}`, json('DELETE')),
    onSuccess: () => qc.invalidateQueries({ queryKey: templatesKey }),
  });
}

export function useTemplatePreview() {
  return useMutation({ mutationFn: (b: { templateId: string; name?: string }) => customFetch<LayoutPreview>('/api/rack-layout/template-preview', json('POST', b)) });
}
export function useAiPreview() {
  return useMutation({
    mutationFn: (b: { doc: RackDoc; quantities: { deviceId: string; quantity: number }[]; instructions?: string; rackId?: string; expectedVersion?: number }) =>
      customFetch<LayoutPreview>('/api/rack-layout/ai-preview', json('POST', b)),
  });
}

export function useEvidence(deviceId: string | undefined) {
  return useQuery({
    queryKey: evidenceKey(deviceId ?? ''), enabled: !!deviceId,
    queryFn: () => customFetch<Evidence[]>(`/api/devices/${deviceId}/evidence`, { credentials: 'include' }),
  });
}
export function useAddEvidence(deviceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (b: EvidenceInput) => customFetch<{ evidence: Evidence; device: Device }>(`/api/devices/${deviceId}/evidence`, json('POST', b)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: evidenceKey(deviceId) });
      qc.invalidateQueries({ queryKey: getListDevicesQueryKey() });
      qc.invalidateQueries({ queryKey: getGetDeviceQueryKey(deviceId) });
    },
  });
}

/** Invalidate everything a committed rack touches. */
export function invalidateRackCommit(qc: ReturnType<typeof useQueryClient>, projectId: string, rackId?: string) {
  qc.invalidateQueries({ queryKey: getListProjectsQueryKey() });
  qc.invalidateQueries({ queryKey: getGetProjectQueryKey(projectId) });
  if (rackId) {
    qc.invalidateQueries({ queryKey: getGetSavedRackQueryKey(rackId) });
    qc.invalidateQueries({ queryKey: getListRackVersionsQueryKey(rackId) });
  }
}

export const diffCount = (d: LayoutPreview['diff']) => ({ added: d.added?.length ?? 0, removed: d.removed?.length ?? 0, moved: d.moved?.length ?? 0 });

export const trayKey = (rackId: string) => ['/api/racks', rackId, 'layout-tray'] as const;

/** Only acceptance path for previews: server persists the plan, unplaced tray and snapshots atomically. */
export function useAcceptPlan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ planId, data }: { planId: string; data: AcceptInput }) => customFetch<AcceptResult>(`/api/rack-layout/plans/${planId}/accept`, json('POST', data)),
    onSuccess: (r, v) => { invalidateRackCommit(qc, v.data.projectId, r.rackId); qc.invalidateQueries({ queryKey: trayKey(r.rackId) }); },
  });
}
export function useLayoutTray(rackId: string) {
  return useQuery({ queryKey: trayKey(rackId), enabled: !!rackId, queryFn: () => customFetch<LayoutPlan[]>(`/api/racks/${rackId}/layout-tray`, { credentials: 'include' }) });
}
export function usePlaceFromPlan() {
  return useMutation({
    mutationFn: ({ planId, data }: { planId: string; data: PlaceInput }) => customFetch<{ plan: LayoutPlan; version: number }>(`/api/rack-layout/plans/${planId}/place`, json('POST', data)),
  });
}
