import { z } from 'zod';
import {
  attendanceSchema, crewNoteSchema, dailyReportSchema, issueUpdateSchema, reportDate,
} from '@shared/daily-reports';
import { isFieldUser, runsJobs } from '@shared/lifecycle';
import { atLeast } from '@shared/modules';
import type { Principal } from '../access/permissions';
import { hasScope } from '../access/middleware';
import { registerTool } from '../platform/mcp';
import { previewDailyReport } from './daily-reports';
import { addCrewNote, confirmAttendance, reportDay } from './report-day';
import { reportUsage } from './report-dictation';
import { reportSources, withReportChoices } from './report-evidence';
import { updateReportIssue } from './report-issues';

const permitted = (p: Principal) => isFieldUser(p) && atLeast(p.access.crm ?? 'none', 'view') && hasScope(p, 'crm', 'view');
const shared = { module: 'projects', prefix: 'daily_report', strictInput: true, permitted };
const jobId = z.string().uuid();

registerTool({
  ...shared, name:'daily_report_sources', access:'read',
  description:'Lead or manager only. List authorized same-day visit photos, field tests and drawings for a deliberate report match or separate need. Use the returned opaque id in sourceIds. Requires Projects and CRM, plus each source module. Never treat an empty list as proof of completion.',
  input:{jobId,date:reportDate},
  async handler({jobId,date}, {db,principal}) {
    return reportSources(db,principal,await reportDay(db,jobId,principal,date));
  },
});

registerTool({
  ...shared, name: 'daily_report_day', access: 'read',
  description: 'Read one job and Philadelphia work date. Includes on-site report lead, crew notes with authors, latest revision, report, eligible assignees and follow-ups with canResolve and resolutionHold. The lead and managers see private match reasons and currently authorized evidence links. The lead also sees field-safe openItems for potential matches by name and quantity. A helper note never counts as a filed report. Needs Projects and CRM.',
  input: { jobId, date: reportDate.optional() },
  async handler({ jobId, date }, { db, principal }) {
    const day = await reportDay(db, jobId, principal, date);
    const { draft: _privateDictation, ...visible } = await withReportChoices(db, principal, day);
    return visible;
  },
});

registerTool({
  ...shared, name: 'daily_report_assign', access: 'write', permitted: p => permitted(p) && runsJobs(p),
  description: 'Managers only. Record the confirmed crew present and report lead for one job and day before filing. An attending project manager must lead. Use daily_report_day revision. Never infer attendance from the schedule. No timekeeping changes.',
  input: { jobId, ...attendanceSchema.shape },
  async handler({ jobId, ...body }, { db, principal }) { return confirmAttendance(db, jobId, principal, body); },
});

registerTool({
  ...shared, name: 'daily_report_note', access: 'write',
  description: 'Add the caller’s crew note for this job and date. Keep requestId stable on retry. Preserve authorship. Does not file a report, create a request or change, or affect the clock.',
  input: { jobId, ...crewNoteSchema.shape },
  async handler({ jobId, ...body }, { db, principal }) {
    return addCrewNote(db, jobId, { ...principal, name: principal.via === 'token' ? principal.name + ' (via assistant)' : principal.name }, body);
  },
});

registerTool({
  ...shared, name: 'daily_report_preview', access: 'read',
  description: 'Confirmed lead only. Validate a reviewed manual report using daily_report_day revision and existing issue IDs. Include confirmed=true to test the final answers. Reuse a verified open item with match.id and match.version from openItems, or separate=true only for a confirmed distinct need. Give a private reviewReason for each explicit match or separate choice, optionally sourceIds from daily_report_sources. No reason is needed for other lines or a replay. Returns proposed follow-ups and withdrawals without filing, ordering, sending or paid processing. The lead must file in My Day.',
  input: { jobId, report: dailyReportSchema },
  async handler({ jobId, report }, { db, principal }) { return previewDailyReport(db, jobId, principal, report); },
});

registerTool({
  ...shared, name: 'daily_report_issue', access: 'write',
  description: 'Mark a report follow-up done or reopen it as assignee, lead or manager. The lead or manager can also change the owner or due date. Check canResolve and resolutionHold. Parts need confirmed placement or cancellation and linked scope needs a recorded decision. Use issueId and issue revision from daily_report_day or job_my_day. Never changes a purchase, change order, project completion or payroll.',
  input: issueUpdateSchema.shape,
  async handler(body, { db, principal }) { return updateReportIssue(db, principal, body); },
});

registerTool({
  ...shared, name: 'daily_report_usage', access: 'read', permitted: p => p.isAdmin && permitted(p),
  description: 'Admins only. Inspect the separate field formatting budget and current UTC month, including attempts, estimated metered costs and unresolved reservations in USD millionths, plus the last 30 attempts. No transcript, key, setting changes or provider requests.',
  input: {},
  async handler(_args, { db }) { return reportUsage(db); },
});
