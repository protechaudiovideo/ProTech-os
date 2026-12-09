import type { TranscriptAnalysis, TranscriptSegment } from '@shared/proposals/transcript';
import type { AppContext, Principal } from '../../context';
import { parseJson } from '../../db';
import { AppError } from '../../http/errors';
import { getClient, getOpportunity } from '../repo';
import { acquireAnalysisLease, completeAnalysis, failAnalysis, getTranscriptRow, transcriptDetail, type TranscriptDetail } from '../transcripts';
import { retrieveCandidates } from './candidates';
import { groundAnalysis } from './grounding';
import { ANALYSIS_INSTRUCTIONS, buildAnalysisInput } from './prompt';
import { aiReadiness, runProvider } from './providers';

/**
 * Explicit analysis request. A saved analysis is returned without calling (or billing)
 * the provider again unless `force` is set. Failures release the lease, keep the
 * transcript and any earlier analysis, and surface a retryable error.
 */
export async function analyzeTranscript(ctx: AppContext, principal: Principal, transcriptId: string, opts: { force?: boolean } = {}): Promise<{ session: TranscriptDetail; reused: boolean }> {
  const existing = await getTranscriptRow(ctx, principal.tenantId, transcriptId);
  if (existing.analysis && !opts.force) return { session: await transcriptDetail(ctx, principal.tenantId, transcriptId), reused: true };
  const ready = aiReadiness(ctx.config);
  if (!ready.configured) throw new AppError(503, 'setup_required', ready.message, { retryable: false });

  const { leaseId, row } = await acquireAnalysisLease(ctx, principal.tenantId, transcriptId);
  try {
    const segments = parseJson<TranscriptSegment[]>(row.segments, []);
    const opp = await getOpportunity(ctx.db, principal.tenantId, row.opportunity_id);
    const client = opp ? await getClient(ctx.db, principal.tenantId, opp.clientId) : null;
    const { products } = await retrieveCandidates(ctx.db, principal.tenantId, segments, opp?.notes ?? '');
    const input = buildAnalysisInput({
      opportunity: { name: opp?.name ?? '', clientName: client?.name ?? '', notes: opp?.notes ?? '' },
      segments,
      candidates: products,
    });
    const started = Date.now();
    const result = await runProvider(ctx.config, ctx.providers?.aiFetch ?? ctx.fetch, { instructions: ANALYSIS_INSTRUCTIONS, input });
    const analysis: TranscriptAnalysis = groundAnalysis(result.raw, segments, products, {
      generatedAt: ctx.clock.now().toISOString(),
      provider: result.provider,
      model: result.model,
      responseId: result.responseId,
    });
    if (!await completeAnalysis(ctx, principal.tenantId, transcriptId, leaseId, analysis)) {
      throw new AppError(409, 'lease_lost', 'The analysis took longer than its 2-minute lease and was superseded. Try again.', { retryable: true });
    }
    ctx.log.info('ai.analysis_completed', {
      transcriptId,
      provider: result.provider,
      model: result.model,
      ms: Date.now() - started,
      items: analysis.proposedItems.length,
      candidates: products.length,
      warnings: analysis.warnings.length,
    });
    return { session: await transcriptDetail(ctx, principal.tenantId, transcriptId), reused: false };
  } catch (e) {
    const err =
      e instanceof AppError ? e : new AppError(500, 'analysis_failed', 'The analysis failed unexpectedly. The transcript is saved; try again.', { retryable: true });
    await failAnalysis(ctx, principal.tenantId, transcriptId, leaseId, err);
    ctx.log.warn('ai.analysis_failed', { transcriptId, code: err.code, status: err.status });
    if (!(e instanceof AppError)) ctx.log.error('ai.analysis_exception', { transcriptId, error: e instanceof Error ? { name: e.name, message: e.message } : String(e) });
    throw err;
  }
}
