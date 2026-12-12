// MCP tools for GrokBot during the transition (CNS-070..CNS-073). Consultations hold client conversations, so every
// tool needs Proposals edit and a token with proposals:write (technicians have no Proposals access at all).
// Line-level proposal tools already exist (proposals_catalog = Proposals' price list, crm_search_catalog = the
// ProTech OS catalog, proposals_edit_proposal); these add the consultation steps. Nothing is sent to anyone.
import { z } from 'zod';
import { CONSULTATION_STATUSES } from '@shared/schema/consultations';
import { registerTool } from '../../platform/mcp';
import { fileRecording, MAX_TRANSCRIPT_CHARS, segmentsFromText } from './intake';
import { processConsultation, requeue } from './process';
import { consultationDetail, getConsultationRow, listConsultations } from './views';

registerTool({
  name: 'consultations_list',
  prefix: 'consultations',
  module: 'proposals',
  access: 'write',
  description: 'Recorded consultations, newest first: id, title, when recorded, status (received, transcribing, drafting, draft_ready, needs_person, failed) with the reason in plain words, the customer, the draft proposal and how many open questions it has. Needs Proposals edit. Read-only.',
  input: {
    status: z.enum(CONSULTATION_STATUSES).optional().describe('Only this status'),
    limit: z.number().int().min(1).max(100).optional().describe('How many (default 25)'),
  },
  async handler({ status, limit }, { db }) {
    return { items: await listConsultations(db, { status: status ?? null, limit: limit ?? 25 }) };
  },
});

registerTool({
  name: 'consultations_get',
  prefix: 'consultations',
  module: 'proposals',
  access: 'write',
  description: 'One consultation: status and reason, transcript by speaker, the recorder summary, the customer (or suggested customers), the draft (lines with room, quantity and sell price; labor hours), open questions, the proposal it became and the drafting runs (time, tokens, estimated cost). Needs Proposals edit. Read-only.',
  input: { id: z.string().uuid().describe('Consultation id from consultations_list') },
  async handler({ id }, { db }) {
    const row = await getConsultationRow(db, id);
    if (!row) return { error: 'No consultation with that id.' };
    return await consultationDetail(db, row);
  },
});

registerTool({
  name: 'consultations_draft',
  prefix: 'consultations',
  module: 'proposals',
  access: 'write',
  description: 'Starts drafting and waits for it (usually one to three minutes). With id: drafts that consultation again (a new proposal version) using the optional notes as Ben’s guidance, or carries on where it stopped. Without id: files a new consultation from the transcript you give (title + transcript) and drafts it. Claude builds the draft only from ProTech OS catalog products; anything unclear becomes an open question. The result is a DRAFT in Proposals for Ben to review; nothing is sent, shared or ordered.',
  input: {
    id: z.string().uuid().optional().describe('An existing consultation to draft (again)'),
    notes: z.string().max(4000).optional().describe('Ben’s extra instructions for this draft'),
    title: z.string().max(200).optional().describe('For a new consultation: its title (e.g. "Consultation - Jane Smith")'),
    transcript: z.string().max(MAX_TRANSCRIPT_CHARS).optional().describe('For a new consultation: the full transcript text, with speaker labels if you have them'),
  },
  async handler({ id, notes, title, transcript }, { db }) {
    let consultationId = id ?? null;
    if (consultationId) {
      const row = await getConsultationRow(db, consultationId);
      if (!row) return { error: 'No consultation with that id.' };
      const redraft = Boolean(row.draft) || Boolean(notes?.trim());
      if (redraft && !row.transcript?.trim()) return { error: 'That consultation has no transcript yet.' };
      if (!(await requeue(db, consultationId, redraft ? { redraft: true, notes: notes ?? null } : {}))) return { error: 'It is being worked on right now; check again in a minute with consultations_get.' };
    } else {
      if (!title?.trim() || !transcript?.trim() || transcript.trim().length < 40) return { error: 'Give a title and the full transcript (or an id).' };
      const filed = await fileRecording(db, {
        externalId: null, title: title.trim(), recordedAt: null, durationSeconds: null, transcript: transcript.trim(), segments: segmentsFromText(transcript),
        summary: null, audioUrl: null, event: null, notes: [],
      }, 'bot');
      consultationId = filed.consultation.id;
      if (notes?.trim()) await requeue(db, consultationId, { notes });
    }
    await processConsultation(db, consultationId);
    const row = await getConsultationRow(db, consultationId);
    return row ? await consultationDetail(db, row) : { error: 'The consultation disappeared.' };
  },
});
