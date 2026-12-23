import { createHmac } from 'node:crypto';
import { Router } from 'express';
import {
  attendanceSchema, crewNoteSchema, dictationSchema, issueUpdateSchema, reportDate,
} from '@shared/daily-reports';
import type { Db } from '../db';
import { audit } from '../core/audit';
import { currentPrincipal, requireModule } from '../access/middleware';
import { forbidden, parseBody, uuidParam } from '../lib/http';
import { addCrewNote, confirmAttendance, reportDay } from './report-day';
import { reportSources, withReportChoices } from './report-evidence';
import { updateReportIssue } from './report-issues';
import { organizeReports } from './report-dictation';

export function reportRoutes(db: Db) {
  const r = Router();
  const field = requireModule('projects', 'edit');
  // @mcp daily_report_day
  r.get('/jobs/:id/daily-reports/day', requireModule('projects'), async (req, res) => {
    const date = reportDate.optional().safeParse(req.query.date);
    if (!date.success) return void res.status(400).json({ error: 'Choose a valid report date.' });
    const p = currentPrincipal(req);
    const data = await reportDay(db, uuidParam.parse(req.params.id), p, date.data);
    if (p.via !== 'session') data.draft = null;
    else if (data.canFile && req.sessionId) {
      // Scope the pending copy to this login, lead, job and date. Never
      // expose the session identifier itself or supply keys to an agent.
      data.pendingKey = createHmac('sha256', req.sessionId)
        .update(['daily-report-pending-v1', p.userId, data.jobId, data.date].join(':')).digest('base64');
    }
    res.set('Cache-Control', 'private, no-store').json(await withReportChoices(db,p,data));
  });
  // @mcp daily_report_sources
  r.get('/jobs/:id/daily-reports/sources', requireModule('projects'), async (req, res) => {
    const date = reportDate.safeParse(req.query.date);
    if (!date.success) return void res.status(400).json({ error: 'Choose a valid report date.' });
    const p = currentPrincipal(req);
    const day = await reportDay(db,uuidParam.parse(req.params.id),p,date.data);
    res.set('Cache-Control','private, no-store').json(await reportSources(db,p,day));
  });
  // @mcp daily_report_assign
  r.put('/jobs/:id/daily-reports/lead', field, async (req, res) => {
    const jobId = uuidParam.parse(req.params.id);
    const input = parseBody(attendanceSchema, req);
    const out = await confirmAttendance(db, jobId, currentPrincipal(req), input);
    await audit(db, req, { module: 'projects', action: 'daily_report.assigned', entity: 'job', entityId: jobId, after: input });
    res.json(out);
  });
  // @mcp daily_report_note
  r.post('/jobs/:id/daily-reports/notes', field, async (req, res) => {
    const jobId = uuidParam.parse(req.params.id);
    const input = parseBody(crewNoteSchema, req);
    const out = await addCrewNote(db, jobId, currentPrincipal(req), input);
    await audit(db, req, { module: 'projects', action: 'daily_report.crew_note', entity: 'daily_report_note',
      entityId: out.id, after: { jobId, date: input.date, alreadySaved: out.alreadySaved } });
    res.status(out.alreadySaved ? 200 : 201).json(out);
  });
  // @mcp daily_report_issue
  r.patch('/daily-reports/issue', field, async (req, res) => {
    const input = parseBody(issueUpdateSchema, req);
    const out = await updateReportIssue(db, currentPrincipal(req), input);
    await audit(db, req, { module: 'projects', action: 'daily_report.issue_updated', entity: 'daily_report_issue', entityId: out.id, after: out });
    res.json(out);
  });
  // @mcp skip Paid formatting requires the signed-in lead's explicit consent. Use daily_report_preview for free manual review.
  r.post('/daily-reports/organize', field, async (req, res) => {
    const p = currentPrincipal(req);
    if (p.via !== 'session') throw forbidden();
    const input = parseBody(dictationSchema, req);
    const out = await organizeReports(db, p, input);
    await audit(db, req, { module: 'projects', action: 'daily_report.organized', entity: 'daily_report_dictation', entityId: out.id,
      after: { date: input.date, jobIds: input.jobIds, reused: out.reused } });
    res.set('Cache-Control', 'private, no-store').json(out);
  });
  return r;
}
