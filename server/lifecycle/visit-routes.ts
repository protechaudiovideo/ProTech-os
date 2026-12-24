import { Router } from 'express';
import { z } from 'zod';
import { cancelVisitSchema, evidenceSchema, issueInput, visitPlanInput, visitPlanSchema } from '@shared/field-visits';
import type { Db } from '../db';
import { currentPrincipal } from '../access/middleware';
import { parseBody, uuidParam } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { fieldReader, fieldWriter, planner } from './visit-checks';
import { visitBoard, writeVisit } from './visits';

// The lifecycle router has already required CRM view. Each business function
// checks field, management, assignment and evidence permissions independently.
export function visitRoutes(db: Db) {
  const r = Router();
  // @mcp job_field_visits
  r.get('/jobs/:id/visits', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    res.json(await visitBoard(db, uuidParam.parse(req.params.id), currentPrincipal(req)));
  });
  // @mcp job_plan_visit
  r.post('/jobs/:id/visits/plan', async (req, res) => {
    res.json(
      await writeVisit(db, req, uuidParam.parse(req.params.id), {
        kind: 'plan',
        data: parseBody(visitPlanSchema, req),
      }),
    );
  });
  // @mcp job_record_visit_issue
  r.post('/jobs/:id/visits/check', async (req, res) => {
    res.json(
      await writeVisit(db, req, uuidParam.parse(req.params.id), {
        kind: 'check',
        data: parseBody(evidenceSchema, req),
      }),
    );
  });
  // @mcp skip A manager must sign in to cancel a visit and remove its crew assignments.
  r.post('/jobs/:id/visits/cancel', async (req, res) => {
    res.json(
      await writeVisit(db, req, uuidParam.parse(req.params.id), {
        kind: 'cancel',
        data: parseBody(cancelVisitSchema, req),
      }),
    );
  });
  return r;
}

const ids = { jobId: z.string().uuid() };
registerTool({
  name: 'job_field_visits',
  prefix: 'job',
  module: 'projects',
  access: 'read',
  permitted: fieldReader,
  strictInput: true,
  description:
    'Inspect room visits for a CRM job, current package, equipment, rack bench checks, site, crew, dispatch, signed placement, photos, feature results, assigned issues and inspection history. Managers see plan choices. Technicians see assigned visits. Requires Projects edit and CRM read. Photo references require Photos read.',
  input: {
    ...ids,
    visitId: z.string().uuid().optional(),
    date: z.iso.date().optional(),
    history: z.boolean().default(false),
  },
  async handler({ jobId, visitId, date, history }, { db, principal }) {
    const board = await visitBoard(db, jobId, principal);
    return {
      ...board,
      visits: board.visits
        .filter((v) => (!visitId || v.id === visitId) && (!date || date === v.visitDate))
        .map((v) => ({ ...v, history: history ? v.history : undefined })),
    };
  },
});
registerTool({
  name: 'job_plan_visit',
  prefix: 'job',
  module: 'projects',
  access: 'write',
  strictInput: true,
  permitted: planner,
  description:
    'Project managers can create or revise a tentative room visit. Read job_field_visits first for roomKey, fingerprint, quantities, crew IDs and current version. Send the full plan. A unique full-line room match can create a staging allocation. Manual splits and physical custody stay unchanged. Reuse requestId only on retry. Edits can expire prior checks. Never authorizes work, sends messages, clocks time or creates orders.',
  input: { ...ids, ...visitPlanInput },
  async handler({ jobId, ...data }, { db, req }) {
    return writeVisit(db, req, jobId, { kind: 'plan', data });
  },
});
registerTool({
  name: 'job_record_visit_issue',
  prefix: 'job',
  module: 'projects',
  access: 'write',
  strictInput: true,
  permitted: fieldWriter,
  description:
    'Assigned field staff can record pending or failed checks with a return owner and date. Get checkId and expectedVersion from job_field_visits. A location change uses checkId location and requires a new drawing. Use only observed issues. No passing results, briefing acknowledgment, inspection approval, dispatch or client clearance.',
  input: { ...ids, ...issueInput },
  async handler({ jobId, ...data }, { db, req }) {
    return writeVisit(db, req, jobId, { kind: 'check', data });
  },
});
