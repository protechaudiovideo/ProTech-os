import type { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import type { Db } from '../../db';
import { currentPrincipal } from '../../access/middleware';
import { badRequest, parseBody } from '../../lib/http';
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

const handler = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) =>
  fn(req, res).catch(next);
const source = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);

export function estimateRoutes(r: Router, db: Db) {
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
            const guess = await guessCustomer(db, { title: '', recordedAt, transcript: recording.transcript, segments: [] });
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
            if (recording.applied_quote_id) await attachComparison(report, recording.applied_quote_id, id);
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
        const context = (
          globalThis as unknown as Record<symbol, { get?: () => { waitUntil?: (p: Promise<unknown>) => void } }>
        )[Symbol.for('@vercel/request-context')]?.get?.();
        if (context?.waitUntil) context.waitUntil(task());
        else await task();
      }
      res.json({ run: await latestEstimate(db, 'studio', id, user.isAdmin) });
    }),
  );
}
