// Consultations vocabulary shared by the server, the Proposals pages and the MCP tools (docs/features/consultations.md).
import type { ConsultationSource, ConsultationStatus } from './schema/consultations';

// Park ordinary webhook recordings outside the worker queue. Explicit drafting
// uses the existing audited requeue action, which clears this marker.
export const NOTES_ONLY = 'Saved as notes. Create a proposal draft only for a sales consultation.';

export const CONSULTATION_STATUS_LABELS: Record<ConsultationStatus, string> = {
  received: 'Received',
  transcribing: 'Transcribing',
  drafting: 'Drafting',
  draft_ready: 'Draft ready',
  needs_person: 'Needs you',
  failed: 'Failed',
};

export const CONSULTATION_SOURCE_LABELS: Record<ConsultationSource, string> = {
  zapier: 'Plaud (Zapier)',
  plaud: 'Plaud',
  upload: 'Uploaded recording',
  paste: 'Pasted transcript',
  bot: 'GrokBot',
};

/** Statuses where work is still going on (the page refreshes itself). */
export const CONSULTATION_WORKING: readonly ConsultationStatus[] = ['received', 'transcribing', 'drafting'];

export interface ConsultationListItem {
  id: string;
  title: string;
  source: ConsultationSource;
  sourceLabel: string;
  status: ConsultationStatus;
  statusLabel: string;
  statusReason: string | null;
  recordedAt: string | null;
  createdAt: string;
  durationSeconds: number | null;
  customer: { id: string; name: string } | null;
  quote: { id: string; label: string; status: string } | null;
  openQuestions: number;
}

export interface ConsultationDraftLine {
  clientSupplied?: true;
  key: string;
  name: string;
  manufacturer: string;
  model: string;
  quantity: number;
  room: string;
  system: string;
  note: string;
  unitPriceCents: number;
  laborHoursPerUnit: number;
}

export interface ConsultationDetail extends ConsultationListItem {
  transcript: string | null;
  segments: Array<{ speaker: string; start: number | null; end: number | null; text: string }>;
  summary: string | null;
  audioUrl: string | null;
  hasUploadedAudio: boolean;
  customerSource: 'matched' | 'calendar' | 'picked' | null;
  suggestions: Array<{ customerId: string; name: string; why: string }>;
  openQuestionList: string[];
  operatorNotes: string | null;
  draft: null | {
    monitoringOffer?: 'intrusion' | 'intrusion_fire' | 'none';
    pendingProducts?: import('./estimating').PendingProduct[];
    title: string;
    summary: string;
    scope: string;
    assumptions: string[];
    rooms: string[];
    lines: ConsultationDraftLine[];
    labor: Array<{ key: string; description: string; hours: number; room: string; note: string }>;
    equipmentCents: number;
    laborHours: number;
    finished: boolean;
    stoppedReason: string | null;
  };
  runs: Array<{
    id: string; kind: 'transcribe' | 'draft'; status: string; model: string | null; startedAt: string; ms: number | null;
    inputTokens: number; outputTokens: number; cacheReadTokens: number; costCents: number; toolCalls: number; rejectedCalls: number; error: string | null;
  }>;
  ready: { openai?: boolean; claude: boolean; deepgram: boolean };
}
