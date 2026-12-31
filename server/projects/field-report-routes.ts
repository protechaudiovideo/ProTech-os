import { raw, Router } from 'express';
import { z } from 'zod';
import {
  fieldReportInputSchema, fieldReportUpdateSchema, fieldReportQuerySchema, fieldReportDestinationQuerySchema,
} from '@shared/projects/field-reports';
import { currentPrincipal, requireModule } from '../access/middleware';
import type { Db } from '../db';
import { badRequest, forbidden, parseBody, uuidParam } from '../lib/http';
import { rateLimit } from '../lib/rate-limit';
import { isFeatureEnabled } from './feature-settings';
import {
  getFieldReportSource, createFieldReport, updateFieldReport, listFieldReports, getFieldReport, listFieldReportDestinations,
} from './field-report-store';
import { fieldRecordingStatus, organizeFieldTranscript, transcribeFieldRecording } from './field-report-ai';
import { summarizeFieldWork } from './field-report-summary';
import { fieldReportStreamToken } from './field-report-stream';
import './field-report-mcp';

function reportId(id: unknown) {
  const result=uuidParam.safeParse(id);
  if (!result.success) throw badRequest('Choose a valid report.');
  return result.data;
}

export function fieldReportRoutes(db: Db) {
  const r = Router();
  const edit = requireModule('projects', 'edit');
  r.use(requireModule('projects'), async (_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (!await isFeatureEnabled('reports')) throw forbidden('Reports are turned off in Projects.');
    next();
  });

  // @mcp projects_list_field_reports
  r.get('/', async (req, res) => {
    const filter = fieldReportQuerySchema.safeParse(req.query);
    if (!filter.success) throw badRequest('Check the report filters.');
    res.json(await listFieldReports(db, currentPrincipal(req), filter.data));
  });
  // @mcp projects_field_report_destinations
  r.get('/destinations', async (req, res) => {
    const filter = fieldReportDestinationQuerySchema.safeParse(req.query);
    if (!filter.success) throw badRequest('Check the selected client or job.');
    res.json(await listFieldReportDestinations(db, currentPrincipal(req), filter.data));
  });
  // @mcp projects_create_field_report
  r.post('/', edit, async (req, res) => {
    res.status(201).json(await createFieldReport(db, currentPrincipal(req), parseBody(fieldReportInputSchema, req)));
  });
  // @mcp projects_update_field_report
  r.put('/:id', edit, async (req, res) => {
    res.json(await updateFieldReport(db, currentPrincipal(req), reportId(req.params.id), parseBody(fieldReportUpdateSchema, req)));
  });

  // Recording and paid formatting require an interactive staff session.
  r.use('/voice', edit, (req, _res, next) => {
    if (currentPrincipal(req).via !== 'session') throw forbidden();
    next();
  });
  // @mcp projects_field_report_writer_status
  r.get('/voice/status', async (_req, res) => { res.json(await fieldRecordingStatus(db)); });
  // @mcp skip Interactive staff microphone only. Never issue a speech token to an agent.
  r.post('/voice/token', async (req, res) => {
    if (req.get('X-Report-Consent') !== 'transcribe') throw badRequest('Confirm audio transcription.');
    await rateLimit(db, 'field-reports:stream:' + currentPrincipal(req).userId, 6, 60000);
    res.json(await fieldReportStreamToken(db));
  });
  // @mcp skip Only the recording user can submit a microphone segment.
  r.post('/voice/transcribe', raw({ type: 'audio/wav', limit: 3400000, inflate: false }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length <= 44 || req.get('X-Report-Consent') !== 'transcribe')
      throw badRequest('Confirm audio transcription.');
    await rateLimit(db, 'field-reports:audio:' + currentPrincipal(req).userId, 24, 60000);
    res.json(await transcribeFieldRecording(db, { bytes: req.body, mimeType: 'audio/wav' }));
  });
  // @mcp skip The private transcript is reviewed only within the recording session.
  r.post('/voice/extract', async (req,res) => {
    const { transcript } = parseBody(z.strictObject({ transcript:z.string().trim().min(1).max(32000) }), req);
    res.json(summarizeFieldWork(transcript));
  });
  // @mcp skip OpenAI drafts require explicit consent from the author in the editor.
  r.post('/voice/organize', async (req, res) => {
    const { date, transcript } = parseBody(z.strictObject({
      date: z.iso.date(), transcript: z.string().trim().min(1).max(32000), consent: z.literal(true),
    }), req);
    const p = currentPrincipal(req);
    await rateLimit(db, 'field-reports:draft:' + p.userId, 6, 60000);
    res.json(await organizeFieldTranscript(db, p, { date, transcript }));
  });
  // @mcp projects_field_report_source
  r.get('/:id/source', async (req,res) => {
    res.json(await getFieldReportSource(db,currentPrincipal(req),reportId(req.params.id)));
  });
  // @mcp projects_get_field_report
  r.get('/:id', async (req, res) => {
    res.json(await getFieldReport(db, currentPrincipal(req), reportId(req.params.id)));
  });
  return r;
}
