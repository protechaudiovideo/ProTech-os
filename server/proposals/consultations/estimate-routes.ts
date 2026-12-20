import type { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { Db } from '../../db';
import { registerTool } from '../../platform/mcp';
import { currentPrincipal, requireModule, hasScope } from '../../access/middleware';
import { badRequest, forbidden, parseBody } from '../../lib/http';
import { audit } from '../../core/audit';
import { rateLimit } from '../../lib/rate-limit';
import { os } from '../os/context';
import { getTranscriptRow } from '../services/transcripts';
import { guessCustomer } from './customer';
import { salesKey } from './settings';
import { estimate, attachComparison } from './estimate';
import { latestEstimate, claimEstimate, finishEstimate } from './estimate-store';
import { consultationVisit, corroborates, matchVisit, recordingTime } from './estimate-match';
import { OpenAIDraftError } from './openai-draft';

const handler =
  (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch(next);
const source = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);

async function schedule(task: () => Promise<void>) {
  const context = (
    globalThis as unknown as Record<symbol, { get?: () => { waitUntil?: (p: Promise<unknown>) => void } }>
  )[Symbol.for('@vercel/request-context')]?.get?.();
  if (context?.waitUntil) context.waitUntil(task());
  else await task();
}

// No opportunity, source title, customer, expected job, prompts or prices
// are accepted. Namespace with ':' so a Studio transcript cannot address it.
const blindInput = z.strictObject({
  requestId: z.string().uuid(),
  transcript: z.string().trim().min(30).max(200_000),
});
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);

registerTool({
  name: 'proposals_blind_result', module: 'proposals', access: 'read', strictInput: true,
  permitted: p => p.isAdmin && p.access.proposals === 'manage' && hasScope(p, 'proposals', 'manage'),
  description: 'Admin with proposals management access. Read a blind estimator report by transcript SHA-256, including scope blockers and provisional wiring. Never starts a paid run.',
  input: { digest: fingerprint },
  handler: async ({ digest }, { db, principal }) => {
    if (!principal.isAdmin || !hasScope(principal,'proposals','manage')) throw forbidden('Calibration requires an administrator.');
    return { run: await latestEstimate(db, 'studio', 'blind:' + digest, true) };
  },
});

export function estimateRoutes(r: Router, db: Db) {
  const manage = requireModule('proposals', 'manage');
  // @mcp proposals_blind_result
  r.get(
    '/estimates/blind/:digest',
    manage,
    handler(async (req, res) => {
      if (!currentPrincipal(req).isAdmin) throw forbidden('Calibration requires an administrator.');
      res.set('Cache-Control', 'no-store');
      const valid = fingerprint.safeParse(req.params.digest);
      if (!valid.success) throw badRequest('Invalid calibration identifier.');
      const digest = valid.data;
      res.json({ run: await latestEstimate(db, 'studio', 'blind:' + digest, true) });
    }),
  );

  // @mcp skip Paid calibration requires private transcript submission outside tool audit logs.
  r.post(
    '/estimates/blind',
    manage,
    handler(async (req, res) => {
      const user = currentPrincipal(req);
      if (!user.isAdmin) throw forbidden('Calibration requires an administrator.');
      res.set('Cache-Control', 'no-store');
      const b = parseBody(blindInput, req);
      const digest = createHash('sha256').update(b.transcript).digest('hex');
      const key = 'blind:' + digest;
      await rateLimit(db, 'estimate:' + user.userId, 6, 60000);
      const apiKey = await salesKey(db);
      if (!apiKey) throw badRequest('Test the Sales OpenAI connection before estimating.');
      await os();
      const claim = await claimEstimate(db, 'studio', key, b.requestId);
      if (claim) {
        const task = async () => {
          try {
            await audit(db, req, {
              module: 'proposals',
              action: 'estimating.blind',
              entity: 'estimate',
              entityId: claim,
              after: { digest },
            });
            const { report } = await estimate(db, {
              id: claim,
              apiKey,
              transcript: b.transcript,
              recordedAt: null,
              match: { name: null, customerId: null, site: '', reason: 'Blind calibration' },
              deadline: Date.now() + 255000,
              excludeQuoteId: null,
              blind: true,
            });
            // Retain the calculated snapshot without verbatim conversation excerpts.
            for (const item of report.items) item.evidence = '';
            await finishEstimate(db, claim, report);
          } catch (e) {
            await finishEstimate(
              db,
              claim,
              null,
              e instanceof OpenAIDraftError
                ? e.message
                : 'Blind estimate unavailable. Check catalog, rules and connection.',
            );
          }
        };
        await schedule(task);
      }
      res.json({ digest, run: await latestEstimate(db, 'studio', key, true) });
    }),
  );

  r.get(
    '/estimates/:kind/:id',
    handler(async (req, res) => {
      res.set('Cache-Control', 'no-store');
      res.json({
        run: await latestEstimate(
          db,
          z.enum(['studio', 'native']).parse(req.params.kind),
          source.parse(req.params.id),
          currentPrincipal(req).isAdmin,
        ),
      });
    }),
  );
  r.post(
    '/estimates/studio/:id',
    handler(async (req, res) => {
      const user = currentPrincipal(req);
      const id = source.parse(req.params.id);
      const b = parseBody(z.strictObject({ requestId: z.string().uuid() }), req);
      await rateLimit(db, 'estimate:' + user.userId, 6, 60000);
      const { ctx, tenantId } = await os();
      const recording = await getTranscriptRow(ctx, tenantId, id);
      if (!['plaud-export', 'plaud-mcp'].includes(recording.source_kind))
        throw badRequest('Choose an imported PLAUD transcript.');
      const apiKey = await salesKey(db);
      if (!apiKey) throw badRequest('Test the Sales OpenAI connection before estimating.');
      const claim = await claimEstimate(db, 'studio', id, b.requestId);
      if (claim) {
        const task = async () => {
          try {
            await audit(db, req, {
              module: 'proposals',
              action: 'estimating.replay',
              entity: 'transcript',
              entityId: id,
              after: { run: claim },
            });
            const deadline = Date.now() + 255000;
            const recordedAt = recordingTime(recording.source_name);
            // Use the consultation worker's contact/booking lookup, without an editor-provided title.
            const guess = await guessCustomer(db, {
              title: '',
              recordedAt,
              transcript: recording.transcript,
              segments: [],
            });
            const visit = await consultationVisit(db, recordedAt).catch(() => null);
            const match = await matchVisit(
              db,
              visit && corroborates(visit, recording.transcript) ? visit : null,
              guess.customerId,
              false,
            );
            const { report } = await estimate(db, {
              id: claim,
              apiKey,
              recordedAt,
              match,
              deadline,
              transcript: recording.transcript,
              excludeQuoteId: recording.applied_quote_id,
            });
            await attachComparison(db, report, recording.applied_quote_id, id);
            await finishEstimate(db, claim, report);
          } catch (e) {
            await finishEstimate(
              db,
              claim,
              null,
              e instanceof OpenAIDraftError
                ? e.message
                : 'Estimate unavailable. Check approved rules, catalog and connection settings.',
            );
          }
        };
        await schedule(task);
      }
      res.json({ run: await latestEstimate(db, 'studio', id, user.isAdmin) });
    }),
  );
}
