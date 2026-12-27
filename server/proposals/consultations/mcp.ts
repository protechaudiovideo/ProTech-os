import { createHash } from 'node:crypto';
import { eligibleRecording, salesKey } from './settings';
import { consultationReadiness } from './readiness';
import { missingPlaudEvidence } from './plaud-evidence';
import { rateLimit } from '../../lib/rate-limit';
import { anthropicEnabled } from '../anthropic-policy';
// MCP tools for GrokBot during the transition (CNS-070..CNS-073). Consultations hold client conversations, so every
// tool needs Proposals edit and a token with proposals:write (technicians have no Proposals access at all).
// Line-level proposal tools already exist (proposals_catalog = Proposals' price list, crm_search_catalog = the
// ProTech OS catalog, proposals_edit_proposal); these add the consultation steps. Nothing is sent to anyone.
import { z } from 'zod';
import { CONSULTATION_STATUSES } from '@shared/schema/consultations';
import { registerTool } from '../../platform/mcp';
import { fileRecording, segmentsFromText } from './intake';
import { processConsultation, requeue } from './process';
import { consultationDetail, getConsultationRow, listConsultations } from './views';

registerTool({
  name: 'consultations_list',
  prefix: 'consultations',
  module: 'proposals',
  access: 'write',
  description: 'Plaud receiver, calendar, transcription and OpenAI readiness, last delivery and recorded consultations, newest first. PLAUD sales visits wait for the complete transcript and detailed summary from the same recording before drafting. The tool returns id, title, when recorded, status (received, transcribing, drafting, draft_ready, needs_person, failed) with the reason in plain words, the customer, the draft proposal and how many open questions it has. Needs Proposals edit. Read-only.',
  input: {
    status: z.enum(CONSULTATION_STATUSES).optional().describe('Only this status'),
    limit: z.number().int().min(1).max(100).optional().describe('How many (default 25)'),
  },
  async handler({ status, limit }, { db }) {
    return {
      items: await listConsultations(db, { status: status ?? null, limit: limit ?? 25 }),
      automation: await consultationReadiness(db),
    };
  },
});

registerTool({
  name: 'consultations_get',
  prefix: 'consultations',
  module: 'proposals',
  access: 'write',
  description: 'One consultation: status and reason, transcript by speaker including long pasted turns, the complete stored recorder summary, the customer (or suggested customers), the original draft (priced lines, clientSupplied installation work, labor, optional monitoringOffer and pendingProducts excluded from totals). Read the linked proposal for current pricing and resolution status. Also returns prioritized owner confirmations, the proposal it became and the drafting runs (time, tokens, estimated cost). Needs Proposals edit. Read-only.',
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
  strictInput: true,
  description: 'LIVE SALES ONLY. Use proposals_rehearse_estimate for fictional tests and proposals_sandbox_estimate for saved recordings. Set confirmLive:true only with explicit approval to create real sales records. Request a paid internal OpenAI draft with room requirements, local catalog assemblies, capacity sizing and wiring review for a sales consultation with explicit permission. Eligible retrofits may search Zillow or Redfin via OpenAI by verified site address. When configured, unresolved public product identifiers may go to OpenRouter for research. Confirmed manufacturer SKUs can enter the catalog as needs_price with no approved selling price. Uncertain equipment stays pending for review. Confirm scope first for notes-only visits. A full withdrawal requires clear reinstatement before drafting or retrying. Supply a new title and complete transcript or an existing id. Saved PLAUD and Zapier recordings require both a complete transcript and a separate detailed summary for a new draft or revision. Staff clarifications cannot replace either. Keep all turns. If the AI request is too large, review the saved recording before retrying. Never sends, approves or orders. Existing saved drafts are returned unless revise is true. Revisions require a new approval before presentation.',

  input: {
    confirmLive: z.literal(true).describe('Explicitly authorized live sales draft. Never use for tests.'),
    revise: z.boolean().optional().describe('Only when an editor explicitly wants another version of a saved internal draft.'),
    id: z.string().uuid().optional().describe('An existing consultation to draft (again)'),
    notes: z.string().optional().describe('Confirmed project details and clarifications for this draft. Do not paste the automatic recorder summary as confirmed guidance.'),
    title: z.string().max(200).optional().describe('For a new consultation: its title (e.g. "Consultation - Jane Smith")'),
    transcript: z.string().optional().describe('For a new consultation: the full transcript text, with speaker labels if you have them'),
  },
  async handler({ id, notes, title, transcript, revise }, { db, principal }) {
    const openai = Boolean(await salesKey(db));
    if (openai) {
      if(id && (title || transcript)) return {error:'Use either the existing id or a new transcript.'};
      await rateLimit(db,'estimate:'+principal.userId,6,60000);
      let row;
      if (id) {
        row=await getConsultationRow(db,id);
        if(!row || !eligibleRecording(row) || !(row.transcript?.trim() || row.segments.length)) return {error:'Choose a sales consultation with a transcript.'};
        if(row.draft && !revise) return consultationDetail(db,row);
        const missing = missingPlaudEvidence(row);
        if (missing) return { error: missing };
        if(row.quoteId) return {error:'Review and request a new version in Proposals. The saved proposal was left unchanged.'};
      } else {
        if(!title?.trim() || !transcript?.trim() || transcript.trim().length<40 || revise)
          return {error:'Provide a title and the full sales transcript (at least 40 characters).'};
        const externalId='sales-bot:'+createHash('sha256').update(transcript.trim()).digest('hex');
        const filed=await fileRecording(db,{
          externalId,title:title.trim(),recordedAt:null,durationSeconds:null,transcript:transcript.trim(),
          segments:segmentsFromText(transcript),summary:null,audioUrl:null,event:null,notes:[],
        },'bot',{createdById:principal.userId});
        if(!filed.created) return consultationDetail(db,filed.consultation);
        row=filed.consultation;
      }
      if(!await requeue(db,row.id,{requested:true,notes:notes ?? row.operatorNotes})) return {error:'Consultation is busy. Check consultations_get.'};
      await processConsultation(db,row.id,undefined,true);
      const saved=await getConsultationRow(db,row.id);
      return saved ? consultationDetail(db,saved) : {error:'Consultation unavailable.'};
    }
    if (!anthropicEnabled()) return { error: 'Automatic drafting is disabled. No changes made.' };
    let consultationId = id ?? null;
    if (consultationId) {
      const row = await getConsultationRow(db, consultationId);
      if (!row) return { error: 'No consultation with that id.' };
      if (row.draft && !revise) return consultationDetail(db, row);
      if (row.quoteId) return { error: 'Review and request a new version in Proposals. The saved proposal was left unchanged.' };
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
