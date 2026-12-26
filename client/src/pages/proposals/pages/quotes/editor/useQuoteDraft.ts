import { useQuery } from '@tanstack/react-query';
import { needsRuleReprice, repriceRuleLines } from '@shared/proposals/pricing-rules';
import { osFetch, type RulesView } from '../../../lib/osApi';
import { syncPlanRecommendation } from '@shared/proposals/service-plans';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { calculateQuote, validateQuoteContent, type ContentIssue, type QuoteTotals } from '@shared/proposals/calc';
import { quoteContentSchema, type Quote, type QuoteContent, type Workspace } from '@shared/proposals/schemas';
import { isValidDateOnly } from '@shared/proposals/dates';
import { ApiError } from '../../../lib/api';
import { useCommand } from '../../../lib/workspace';
import { stableStringify } from '../../../lib/quoteView';

export type Draft = QuoteContent & { expiresOn: string };

export function draftFromQuote(q: Quote): Draft {
  return {
    title: q.title,
    lines: q.lines,
    pendingProducts: q.pendingProducts,
    discountBps: q.discountBps,
    taxBps: q.taxBps,
    laborTaxBps: q.laborTaxBps,
    laborRateCents: q.laborRateCents,
    laborCostCents: q.laborCostCents,
    laborRateName: q.laborRateName ?? '',
    companyIntro: q.companyIntro,
    summary: q.summary,
    scope: q.scope,
    terms: q.terms,
    assumptions: q.assumptions,
    exclusions: q.exclusions,
    serviceTerms: q.serviceTerms,
    revisionNote: q.revisionNote,
    adjustments: q.adjustments,
    paymentSchedule: q.paymentSchedule,
    presentation: q.presentation,
    supportPlans: q.supportPlans,
    coverImageUrl: q.coverImageUrl,
    ...(q.crewPlan ? { crewPlan: q.crewPlan } : {}),
    crew: q.crew ?? '',
    paymentTermsKey: q.paymentTermsKey ?? '',
    expiresOn: q.expiresOn,
  };
}

export function contentOfDraft(d: Draft): QuoteContent {
  const { expiresOn: _e, ...content } = d;
  void _e;
  return content;
}

export interface DraftValidation {
  issues: ContentIssue[];
  totals: QuoteTotals | null;
}

/** Client-side mirror of the server validation (the server stays authoritative). */
export function validateDraft(d: Draft): DraftValidation {
  const issues: ContentIssue[] = [];
  if (!isValidDateOnly(d.expiresOn)) issues.push({ path: 'expiresOn', message: 'Enter a valid expiry date.' });
  if (d.companyIntro !== undefined) {
    if (!d.companyIntro.trim()) issues.push({ path: 'companyIntro', message: 'Enter a company introduction.' });
    if (!d.serviceTerms.trim()) issues.push({ path: 'serviceTerms', message: 'Enter the terms of service.' });
  }
  const parsed = quoteContentSchema.safeParse(contentOfDraft(d));
  if (!parsed.success) {
    for (const i of parsed.error.issues.slice(0, 20)) issues.push({ path: i.path.map(String).join('.'), message: i.message });
    let totals: QuoteTotals | null = null;
    try {
      totals = calculateQuote(contentOfDraft(d));
    } catch {
      totals = null;
    }
    return { issues, totals };
  }
  const v = validateQuoteContent(parsed.data);
  return { issues: [...issues, ...v.issues], totals: v.totals };
}

/**
 * Local draft for one quote with explicit save, dirty tracking and conflict detection.
 * The draft is never autosaved. If the saved quote changes elsewhere (another tab or an
 * agent) while the draft has unsaved edits, `conflict` is set and the draft is kept.
 */
export function useQuoteDraft(quote: Quote, ws: Workspace) {
  const { run, pending } = useCommand();
  const pricing = useQuery({
    queryKey: ['os-rules', quote.id, quote.rev],
    queryFn: () => osFetch<RulesView>(`/rules?quoteId=${encodeURIComponent(quote.id)}`),
    enabled: quote.status === 'open' && quote.lines.some(l => ['pm', 'mobilization', 'invisible_labor'].includes(l.ruleKey)),
  }).data?.rules;
  const [draft, setDraftState] = useState<Draft>(() => draftFromQuote(quote));
  const [base, setBase] = useState(() => ({ rev: quote.rev, revision: ws.revision, snap: stableStringify(draftFromQuote(quote)) }));
  const [conflict, setConflict] = useState(false);
  const [saveError, setSaveError] = useState<unknown>(null);
  const ownSaveRev = useRef<number | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const dirty = useMemo(() => stableStringify(draft) !== base.snap, [draft, base.snap]);

  const resetToServer = useCallback((q: Quote, revision: number) => {
    const d = draftFromQuote(q);
    setDraftState(d);
    setBase({ rev: q.rev, revision, snap: stableStringify(d) });
    setConflict(false);
  }, []);

  // React to server-side changes of this quote.
  useEffect(() => {
    if (quote.rev === base.rev) {
      if (ws.revision !== base.revision) setBase((b) => ({ ...b, revision: ws.revision }));
      return;
    }
    const serverDraft = draftFromQuote(quote);
    if (ownSaveRev.current === quote.rev || !dirty || stableStringify(draftRef.current) === stableStringify(serverDraft)) {
      ownSaveRev.current = null;
      resetToServer(quote, ws.revision);
    } else {
      setConflict(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quote.rev, ws.revision]);

  const setDraft = useCallback((updater: (d: Draft) => Draft) => {
    setDraftState((d) => {
      let next = updater(d);
      let { totals } = validateDraft(next);
      if (!totals) return next;
      // Keep the draft preview on the same rules as Save. A schedule-only edit,
      // stale protected quote or missing rule data cannot rewrite a fee.
      if (pricing) {
        const before = validateDraft(d).totals;
        if (before && needsRuleReprice(next, before, totals)) {
          next = { ...next, lines: repriceRuleLines(contentOfDraft(next), pricing).lines };
          totals = validateDraft(next).totals;
          if (!totals) return next;
        }
      }
      return { ...next, supportPlans: syncPlanRecommendation(next.supportPlans, totals.totalCents) };
    });
    setSaveError(null);
  }, [pricing]);

  const validation = useMemo(() => validateDraft(draft), [draft]);

  /** Saves the full draft. Resolves true on success. */
  const save = useCallback(async (): Promise<boolean> => {
    const d = draftRef.current;
    const v = validateDraft(d);
    if (v.issues.length) {
      setSaveError(new ApiError(422, 'validation_failed', v.issues[0].message, v.issues));
      return false;
    }
    setSaveError(null);
    try {
      const res = await run(
        { type: 'quote.save', quoteId: quote.id, patch: { ...contentOfDraft(d), expiresOn: d.expiresOn } },
        { revision: base.revision, quietConflict: true },
      );
      const saved = (res.workspace as Workspace).quotes.find((q) => q.id === quote.id);
      if (saved) {
        ownSaveRev.current = saved.rev;
        resetToServer(saved, res.revision);
      }
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'revision_conflict') setConflict(true);
      setSaveError(e);
      return false;
    }
  }, [run, quote.id, base.revision, resetToServer]);

  const discard = useCallback(() => resetToServer(quote, ws.revision), [quote, ws.revision, resetToServer]);

  return { draft, setDraft, dirty, save, saving: pending, saveError, conflict, discard, validation, baseRevision: base.revision };
}
