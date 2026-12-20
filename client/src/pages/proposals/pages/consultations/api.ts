// Consultations API (docs/features/consultations.md): /api/proposals/os/consultations, ProTech OS error shape.
import { useQuery } from '@tanstack/react-query';
import { CONSULTATION_WORKING, type ConsultationDetail, type ConsultationListItem } from '@shared/consultations';
import { ApiError } from '../../lib/api';
import { osFetch } from '../../lib/osApi';

export const CONSULTATIONS_KEY = ['consultations'] as const;

export function useConsultations() {
  return useQuery({
    queryKey: CONSULTATIONS_KEY,
    queryFn: () => osFetch<{ items: ConsultationListItem[]; automation?: {
      enabled:boolean; receiver:boolean; openai:boolean; calendar:boolean; deepgram:boolean;
      lastRecordingAt:string|null; lastProposalUpdatedAt:string|null;
    } }>('/consultations'),
    // Refresh while something is being transcribed or drafted.
    refetchInterval: (q) => (q.state.data?.items.some((i) => CONSULTATION_WORKING.includes(i.status)) ? 5000 : false),
  });
}

export function useConsultation(id: string) {
  return useQuery({
    queryKey: [...CONSULTATIONS_KEY, id],
    queryFn: () => osFetch<ConsultationDetail>(`/consultations/${encodeURIComponent(id)}`),
    refetchInterval: (q) => (q.state.data && CONSULTATION_WORKING.includes(q.state.data.status) ? 4000 : false),
  });
}

/** Uploads a recording (raw bytes; up to 4 MB). */
export async function uploadRecording(file: File, title: string): Promise<ConsultationDetail> {
  const res = await fetch(`/api/proposals/os/consultations/upload?title=${encodeURIComponent(title)}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': file.type || 'audio/mpeg', Accept: 'application/json' },
    body: file,
  });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) {
    const err = data as { error?: string; code?: string } | null;
    throw new ApiError(res.status, err?.code ?? `http_${res.status}`, typeof err?.error === 'string' ? err.error : res.status === 413 ? 'That file is larger than 4 MB. Use a link to the recording or paste the transcript.' : `The server responded with ${res.status}.`, []);
  }
  return data as ConsultationDetail;
}

export const STATUS_TONE: Record<ConsultationListItem['status'], 'neutral' | 'info' | 'success' | 'signal' | 'danger'> = {
  received: 'info',
  transcribing: 'info',
  drafting: 'info',
  draft_ready: 'success',
  needs_person: 'signal',
  failed: 'danger',
};

export function when(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

export function minutes(seconds: number | null): string {
  if (!seconds) return '';
  const m = Math.round(seconds / 60);
  return m < 1 ? 'under a minute' : `${m} min`;
}

/** Consultations need Proposals edit (the server checks too); the tab and banner hide for view-only people. */
export function useProposalAccess() {
  const q = useQuery({
    queryKey: ['os-me'],
    queryFn: async () => {
      const res = await fetch('/api/auth/state', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      if (!res.ok) return null;
      return ((await res.json()) as { user: { access: Record<string, string> } | null }).user;
    },
    staleTime: 5 * 60_000,
  });
  return q.data?.access.proposals ?? 'none';
}

export function useCanConsult(): boolean {
  const level = useProposalAccess();
  return level === 'edit' || level === 'manage';
}
