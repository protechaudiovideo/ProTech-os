// Owned by the transcripts/AI/agent slice.
// /api/proposal-assistant* — transcript import, library, detail, explicit analysis, transcript→draft link.
import type { Hono } from 'hono';
import { z } from 'zod';
import { LIMITS } from '@shared/proposals/constants';
import { readJson, requireOwner, type AppEnv } from '../http/hono';
import { analyzeTranscript } from '../services/ai/analyze';
import { aiReadiness } from '../services/ai/providers';
import { importTranscript, linkTranscriptQuote, listTranscripts, transcriptDetail } from '../services/transcripts';

const IMPORT_BODY_BYTES = 600_000; // 100,000 characters of transcript (UTF-8, JSON-escaped) plus metadata

export function registerTranscriptRoutes(app: Hono<AppEnv>): void {
  /** Config readiness + recent owned session summaries (latest 100). */
  app.get('/api/proposal-assistant', async (c) => {
    const p = requireOwner(c);
    const ctx = c.get('ctx');
    return c.json({ ai: aiReadiness(ctx.config), ...await listTranscripts(ctx, p.tenantId), limits: { minChars: LIMITS.transcriptMinChars, maxChars: LIMITS.transcriptMaxChars, fileBytes: LIMITS.transcriptFileBytes } });
  });

  /** Import transcript metadata/text. 201 for a new session, 200 when the identical source was already imported. */
  app.post('/api/proposal-assistant', async (c) => {
    const p = requireOwner(c);
    const body = await readJson(c, undefined, IMPORT_BODY_BYTES);
    const result = await importTranscript(c.get('ctx'), p, body);
    return c.json(result, result.deduplicated ? 200 : 201);
  });

  app.get('/api/proposal-assistant/:id', async (c) => {
    const p = requireOwner(c);
    return c.json(await transcriptDetail(c.get('ctx'), p.tenantId, c.req.param('id')));
  });

  /** Explicit analysis request. { force: true } re-runs (and re-bills) an existing analysis. */
  app.post('/api/proposal-assistant/:id/analyze', async (c) => {
    const p = requireOwner(c);
    const ct = c.req.header('content-type') ?? '';
    const body = ct.startsWith('application/json') ? await readJson(c, z.object({ force: z.boolean().optional() }), 10_000) : {};
    return c.json(await analyzeTranscript(c.get('ctx'), p, c.req.param('id'), { force: body.force }));
  });

  /** Links a quote only when it was actually created from this transcript in the same opportunity. */
  app.patch('/api/proposal-assistant/:id', async (c) => {
    const p = requireOwner(c);
    const body = await readJson(c, z.object({ quoteId: z.string().min(1).max(LIMITS.idMax) }).strict(), 10_000);
    return c.json(await linkTranscriptQuote(c.get('ctx'), p, c.req.param('id'), body.quoteId));
  });
}
