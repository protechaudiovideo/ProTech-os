import { projectFees } from '@shared/proposals/project-fees';
import { policyLabels, monitoringPlans, servicePlansForTotal, isMonitoring } from '@shared/proposals/service-plans';
import { PLAN_TIERS, type PlanTier } from '@shared/service';
import { Plus, Trash2, ArrowUp, ArrowDown } from 'lucide-react';
import type { QuoteTotals } from '@shared/proposals/calc';
import { validatePaymentSchedule, allocatePayments, supportPlanMonthlyTotal } from '@shared/proposals/calc';
import { LIMITS } from '@shared/proposals/constants';
import { formatBps, formatCents, formatHundredthsHours } from '@shared/proposals/money';
import type { ServiceOfferPolicy, Adjustment, Client, Milestone, Opportunity, SupportPlan } from '@shared/proposals/schemas';
import { Banner, Button, Checkbox, Field, Input, Select, Textarea } from '../../../components/ui';
import { CommitText, MoneyInput, PercentInput } from '../../../components/quote/inputs';
import { milestoneIdFromLabel, newLineId, reorderLines } from '../../../lib/quoteView';
import type { Draft } from './useQuoteDraft';
import { activeItems } from '@shared/proposals/proposalLibrary';
import { useWorkspace } from '../../../lib/workspace';
import { useIsPhone } from '@/components/ds/use-phone';
import './editor.css';

/** Active items of one kind from the proposals library (D-01/D-02/D-03). */
function useLibrary() {
  return useWorkspace().data?.library ?? [];
}

type SetDraft = (u: (d: Draft) => Draft) => void;

// ---------------------------------------------------------------------------
// Totals
// ---------------------------------------------------------------------------
export function TotalsPanel({ totals, draft, compact }: { totals: QuoteTotals | null; draft: Draft; compact?: boolean }) {
  if (!totals) return <Banner kind="warn">Totals cannot be calculated until the highlighted fields are fixed.</Banner>;
  const monthly = supportPlanMonthlyTotal(draft);
  const { projectFeesCents = 0, projectFees: fees = [] } = projectFees(draft.lines, totals, true, true);
  const allowances = totals.allowanceCents - projectFeesCents;
  const rows: [string, number, string?][] = [
    ['Equipment', totals.equipmentCents - projectFeesCents, allowances ? `incl. ${formatCents(allowances)} allowances` : undefined],
    ['Labor', totals.laborCents, formatHundredthsHours(totals.laborHundredths)],
    ['Subtotal', totals.subtotalCents],
  ];
  if (totals.discountCents) rows.push([`Discount (${formatBps(draft.discountBps)})`, -totals.discountCents]);
  if (totals.adjustmentCents) rows.push(['Adjustments', totals.adjustmentCents]);
  if (totals.taxCents) rows.push(['Tax', totals.taxCents, `equipment ${formatCents(totals.equipmentTaxCents)} · labor ${formatCents(totals.laborTaxCents)}`]);
  return (
    <div className={`qe-totals ${compact ? 'is-compact' : ''}`} aria-label="Proposal totals">
      <dl>
        {rows.slice(0, 2).map(([label, cents, sub]) => (
          <div key={label} className="qe-trow">
            <dt>{label}{sub && <span className="xs muted">{compact ? '' : ' · '}{sub}</span>}</dt>
            <dd className="money">{formatCents(cents)}</dd>
          </div>
        ))}
      </dl>
      {fees.length > 0 && (
        <section aria-label="Project fees" className="qe-fees">
          <h3 className="eyebrow">Project fees</h3>
          <dl>
            {fees.map((fee, i) => (
              <div key={i} className="qe-trow">
                <dt>{fee.label}</dt>
                <dd className="money">{formatCents(fee.amountCents!)}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      <dl>
        {rows.slice(2).map(([label, cents, sub]) => (
          <div key={label} className="qe-trow">
            <dt>
              {label}
              {sub && <span className="xs muted"> · {sub}</span>}
            </dt>
            <dd className="money">{cents < 0 ? `−${formatCents(-cents)}` : formatCents(cents)}</dd>
          </div>
        ))}
        <div className="qe-trow qe-grand">
          <dt>Total</dt>
          <dd className="money">{formatCents(totals.totalCents)}</dd>
        </div>
      </dl>
      <div className="qe-internal" aria-label="Internal costing (never shown to customers)">
        <div className="eyebrow">Internal only</div>
        <div className="qe-trow">
          <span>Cost</span>
          <span className="money">{formatCents(totals.costCents)}</span>
        </div>
        <div className="qe-trow">
          <span>Profit</span>
          <span className={`money ${totals.profitCents < 0 ? 'qe-neg' : ''}`}>{formatCents(totals.profitCents)}</span>
        </div>
        <div className="qe-trow">
          <span>Margin</span>
          <span className={`num ${totals.marginPercent < 0 ? 'qe-neg' : ''}`}>{totals.marginPercent.toFixed(1)}%</span>
        </div>
      </div>
      {monthly > 0 && <div className="xs muted">Selected support: {formatCents(monthly)}/month — billed separately, not in the total.</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------
export function OverviewSection({
  draft,
  setDraft,
  totals,
  disabled,
  client,
  opportunity,
}: {
  draft: Draft;
  setDraft: SetDraft;
  totals: QuoteTotals | null;
  disabled: boolean;
  client: Client | null;
  opportunity: Opportunity | null;
}) {
  const rates = activeItems(useLibrary(), 'labor_rate');
  return (
    <div className="qe-overview">
      <div className="card card-pad stack">
        <h2 className="qe-h2">Proposal</h2>
        <div className="grid-2">
          <Field label="Title" className="qe-span-2">
            {(p) => <CommitText {...p} value={draft.title} disabled={disabled} maxLength={180} onCommit={(v) => setDraft((d) => ({ ...d, title: v.trim() || d.title }))} />}
          </Field>
          <Field id="quote-valid" label="Valid through" hint="Proposals must be unexpired to present or record approval.">
            {(p) => <Input {...p} type="date" value={draft.expiresOn} disabled={disabled} onChange={(e) => setDraft((d) => ({ ...d, expiresOn: e.target.value }))} />}
          </Field>
          <div className="field">
            <span className="field-label">Client</span>
            <div className="qe-readonly">
              {client ? (
                <>
                  <details><summary className="cursor-pointer py-1 font-semibold">{client.name}</summary>
                  <span className="small muted">{[client.contact, client.email, client.phone].filter(Boolean).join(' · ') || 'No contact details'}</span></details>
                </>
              ) : (
                <span className="muted">Unknown client</span>
              )}
              {opportunity && <span className="xs muted">Opportunity: {opportunity.name}</span>}
            </div>
          </div>
        </div>
      </div>

      <div className="card card-pad stack">
        <h2 className="qe-h2">Pricing</h2>
        <div className="grid-3">
          <Field label="Labor rate" hint="From the proposal library; the proposal keeps the rate it was priced with">
            {(p) => (
              <Select
                {...p}
                value={rates.some((r) => r.name === draft.laborRateName) ? draft.laborRateName : ''}
                disabled={disabled}
                onChange={(e) => {
                  const r = rates.find((x) => x.name === e.target.value);
                  setDraft((d) => (r ? { ...d, laborRateName: r.name, laborRateCents: r.data.rateCents, laborCostCents: r.data.costCents } : { ...d, laborRateName: '' }));
                }}
              >
                <option value="">{draft.laborRateName && !rates.some((r) => r.name === draft.laborRateName) ? `${draft.laborRateName} (no longer in the library)` : 'Custom rate'}</option>
                {rates.map((r) => (
                  <option key={r.id} value={r.name}>
                    {r.name} · {formatCents(r.data.rateCents)}/h
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Labor sell rate" hint="Per hour, default for attached install labor">
            {(p) => <MoneyInput {...p} cents={draft.laborRateCents} disabled={disabled} onCommit={(v) => setDraft((d) => (v === d.laborRateCents ? d : { ...d, laborRateCents: v, laborRateName: '' }))} />}
          </Field>
          <Field label="Labor cost rate" hint="Internal cost per hour">
            {(p) => <MoneyInput {...p} cents={draft.laborCostCents} disabled={disabled} onCommit={(v) => setDraft((d) => (v === d.laborCostCents ? d : { ...d, laborCostCents: v, laborRateName: '' }))} />}
          </Field>
          <Field id="quote-discount" label="Discount" hint="Applied to equipment + labor before adjustments">
            {(p) => <PercentInput {...p} bps={draft.discountBps} disabled={disabled} onCommit={(v) => setDraft((d) => ({ ...d, discountBps: v }))} />}
          </Field>
          <Field label="Equipment tax rate" hint="Also applies to taxable adjustments">
            {(p) => <PercentInput {...p} bps={draft.taxBps} maxBps={LIMITS.taxBpsMax} disabled={disabled} onCommit={(v) => setDraft((d) => ({ ...d, taxBps: v }))} />}
          </Field>
          <Field label="Labor tax rate" hint="Applies to taxable labor only">
            {(p) => <PercentInput {...p} bps={draft.laborTaxBps} maxBps={LIMITS.taxBpsMax} disabled={disabled} onCommit={(v) => setDraft((d) => ({ ...d, laborTaxBps: v }))} />}
          </Field>
        </div>
        <p className="xs muted">Tax rates and taxability are what you enter; ProTech OS does not determine tax jurisdictions or legal treatment.</p>
        <AdjustmentsEditor adjustments={draft.adjustments} disabled={disabled} onChange={(adjustments) => setDraft((d) => ({ ...d, adjustments }))} />
      </div>

      <div className="card card-pad stack">
        <h2 className="qe-h2">Totals</h2>
        <TotalsPanel totals={totals} draft={draft} />
      </div>
    </div>
  );
}

export function AdjustmentsEditor({ adjustments, onChange, disabled }: { adjustments: Adjustment[]; onChange: (a: Adjustment[]) => void; disabled: boolean }) {
  const set = (id: string, patch: Partial<Adjustment>) => onChange(adjustments.map((a) => (a.id === id ? { ...a, ...patch } : a)));
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="row-between">
        <div>
          <h3 className="qe-h3">Fixed adjustments</h3>
          <p className="xs muted">Signed amounts added after the discount (use a negative amount for a credit). Taxable adjustments use the equipment tax rate.</p>
        </div>
        {!disabled && (
          <Button
            size="s"
            icon={<Plus aria-hidden />}
            disabled={adjustments.length >= LIMITS.adjustments}
            onClick={() => onChange([...adjustments, { id: `adj_${newLineId().slice(3)}`, label: 'Adjustment', amountCents: 0, taxable: false }])}
          >
            Add adjustment
          </Button>
        )}
      </div>
      {adjustments.length === 0 ? (
        <p className="small muted">No adjustments.</p>
      ) : (
        <ul className="qe-list">
          {adjustments.map((a) => (
            <li key={a.id} className="qe-adj">
              <CommitText value={a.label} disabled={disabled} maxLength={180} aria-label="Adjustment label" onCommit={(v) => set(a.id, { label: v.trim() || a.label })} />
              <MoneyInput cents={a.amountCents} allowNegative disabled={disabled} aria-label={`${a.label} amount`} onCommit={(v) => set(a.id, { amountCents: v })} />
              <Checkbox label="Taxable" checked={a.taxable} disabled={disabled} onChange={(e) => set(a.id, { taxable: e.target.checked })} />
              {!disabled && <Button size="s" variant="ghost" iconOnly aria-label={`Remove ${a.label}`} icon={<Trash2 aria-hidden />} onClick={() => onChange(adjustments.filter((x) => x.id !== a.id))} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Scope & terms
// ---------------------------------------------------------------------------
const TEXT_FIELDS: { key: keyof Draft; label: string; max: number; hint?: string; rows?: number }[] = [
  { key: 'summary', label: 'Opening summary', max: LIMITS.summary, hint: 'A short introduction shown near the top of the proposal.', rows: 4 },
  { key: 'scope', label: 'Scope of work', max: LIMITS.longText, rows: 8 },
  { key: 'assumptions', label: 'Assumptions', max: LIMITS.longText, hint: 'Start lines with “- ” to show a bulleted list.' },
  { key: 'exclusions', label: 'Exclusions', max: LIMITS.longText },
  { key: 'terms', label: 'Payment terms', max: LIMITS.longText },
  { key: 'serviceTerms', label: 'Terms of service', max: LIMITS.serviceTerms, rows: 8 },
  { key: 'revisionNote', label: 'Revision note', max: LIMITS.revisionNote, hint: 'What changed in this version (shown to the customer when present).', rows: 3 },
];

export function TermsSection({ draft, setDraft, disabled, totals }: { draft: Draft; setDraft: SetDraft; disabled: boolean; totals: QuoteTotals | null }) {
  return (
    <div className="qe-terms">
      <div className="card card-pad stack">
        <nav className="row small text-brand" aria-label="Scope sections">
          {['Text', 'Schedule', 'Presentation'].map(label => (
            <button key={label} type="button" className="min-h-10 px-1 underline" onClick={() => {
              const heading = document.getElementById('terms-' + label);
              heading?.focus({ preventScroll: true });
              heading?.scrollIntoView({ block: 'start' });
            }}>{label}</button>
          ))}
        </nav>
        <h2 className="qe-h2 scroll-mt-10" tabIndex={-1} id="terms-Text">Proposal text</h2>
        <p className="xs muted">Plain text. Blank lines start new paragraphs; nothing is interpreted as HTML.</p>
        {TEXT_FIELDS.map((f) => (
          <Field key={f.key} label={f.label} hint={`${f.hint ? f.hint + ' ' : ''}${String(draft[f.key] ?? '').length.toLocaleString()} / ${f.max.toLocaleString()}`}>
            {(p) => (
              <Textarea
                {...p}
                rows={draft[f.key] ? f.rows ?? 5 : 2}
                maxLength={f.max}
                value={String(draft[f.key] ?? '')}
                disabled={disabled}
                onChange={(e) => setDraft((d) => ({ ...d, [f.key]: e.target.value }))}
              />
            )}
          </Field>
        ))}
        <Field label="Cover image URL" hint="Optional. HTTPS image or an uploaded asset path (/api/assets/…).">
          {(p) => <CommitText {...p} value={draft.coverImageUrl} disabled={disabled} maxLength={2000} onCommit={(v) => setDraft((d) => ({ ...d, coverImageUrl: v.trim() }))} />}
        </Field>
      </div>
      <div className="stack-l">
        <ScheduleEditor pickFromLibrary schedule={draft.paymentSchedule} totalCents={totals?.totalCents ?? null} disabled={disabled} onChange={(paymentSchedule) => setDraft((d) => ({ ...d, paymentSchedule }))} />
        <div className="card card-pad stack">
          <h2 className="qe-h2 scroll-mt-10" tabIndex={-1} id="terms-Presentation">Presentation</h2>
          <Field label="Group equipment in the proposal by">
            {(p) => (
              <Select
                {...p}
                value={draft.presentation.groupBy}
                disabled={disabled}
                onChange={(e) => setDraft((d) => ({ ...d, presentation: { ...d.presentation, groupBy: e.target.value as Draft['presentation']['groupBy'] } }))}
              >
                <option value="location">Room / location</option>
                <option value="system">System</option>
                <option value="phase">Phase</option>
              </Select>
            )}
          </Field>
          <Checkbox
            label="Show item prices"
            checked={draft.presentation.showItemPrices}
            disabled={disabled}
            onChange={(e) => setDraft((d) => ({ ...d, presentation: { ...d.presentation, showItemPrices: e.target.checked } }))}
          />
          <Checkbox
            label="Show labor hours"
            checked={draft.presentation.showLaborHours}
            disabled={disabled}
            onChange={(e) => setDraft((d) => ({ ...d, presentation: { ...d.presentation, showLaborHours: e.target.checked } }))}
          />
          <p className="xs muted">These control what the customer document shows. Totals are always shown.</p>
        </div>
      </div>
    </div>
  );
}

export function ScheduleEditor({
  schedule,
  onChange,
  disabled,
  totalCents,
  pickFromLibrary,
}: {
  schedule: Milestone[];
  onChange: (s: Milestone[]) => void;
  disabled: boolean;
  totalCents: number | null;
  /** D-02: offer the library's payment options. */
  pickFromLibrary?: boolean;
}) {
  const phone = useIsPhone();
  const options = activeItems(useLibrary(), 'payment_option');
  const issues = validatePaymentSchedule(schedule);
  const sum = schedule.reduce((s, m) => s + m.basisPoints, 0);
  let amounts: number[] | null = null;
  if (!issues.length && totalCents !== null) {
    try {
      amounts = allocatePayments(totalCents, schedule).map((m) => m.amountCents);
    } catch {
      amounts = null;
    }
  }
  const set = (i: number, patch: Partial<Milestone>) => onChange(schedule.map((m, j) => (j === i ? { ...m, ...patch } : m)));
  return (
    <div className="card card-pad stack">
      <div className="row-between">
        <div>
          <h2 className="qe-h2 scroll-mt-10" tabIndex={-1} id="terms-Schedule">Payment schedule</h2>
          <p className="xs muted">Percentages must total exactly 100%. The last milestone receives any rounding remainder so amounts always add up.</p>
        </div>
        {!disabled && pickFromLibrary && options.length > 0 && (
          <Select
            sizeVariant="s"
            aria-label="Use a payment option"
            value=""
            onChange={(e) => {
              const o = options.find((x) => x.id === e.target.value);
              if (o) onChange(o.data.milestones.map((m) => ({ ...m })));
            }}
          >
            <option value="">Use a payment option…</option>
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </Select>
        )}
        {!disabled && (
          <Button
            size="s"
            icon={<Plus aria-hidden />}
            disabled={schedule.length >= LIMITS.milestones}
            onClick={() => onChange([...schedule, { id: milestoneIdFromLabel('Milestone', schedule), label: 'Milestone', basisPoints: Math.max(1, 10_000 - sum), due: '' }])}
          >
            Add milestone
          </Button>
        )}
      </div>
      <ol className="qe-list qe-schedule">
        {schedule.map((m, i) => (
          <li key={`${m.id}-${i}`} className="qe-ms">
            <details className="w-full min-w-0" open={totalCents !== null || i === 0}>
              <summary className="cursor-pointer py-2 text-sm [overflow-wrap:anywhere]">{m.label || 'Milestone'} · {formatBps(m.basisPoints)} · {m.due || 'Due event not set'}</summary>
            <div className="qe-ms-main">
              <Field label="Milestone">
                {(p) => <CommitText {...p} small value={m.label} disabled={disabled} maxLength={180} onCommit={(v) => set(i, { label: v.trim() || m.label })} />}
              </Field>
              <Field label="Share">{(p) => <PercentInput {...p} small bps={m.basisPoints} disabled={disabled} onCommit={(v) => set(i, { basisPoints: v })} />}</Field>
              <div className="field">
                <span className="field-label">Amount</span>
                <span className="money qe-ms-amt">{amounts ? formatCents(amounts[i]) : '—'}</span>
              </div>
              <Field label="When it is due" className="qe-span-3">
                {(p) => phone
                  ? <Textarea {...p} rows={2} value={m.due} disabled={disabled} maxLength={300} placeholder="e.g. Due before rough-in" onChange={(event) => set(i, { due: event.target.value })} />
                  : <CommitText {...p} small value={m.due} disabled={disabled} maxLength={300} placeholder="e.g. Due before rough-in" onCommit={(v) => set(i, { due: v })} />}
              </Field>
              <details><summary style={{cursor:"pointer",paddingBlock:8}}>Advanced</summary>
              <Field label="Milestone ID" hint="Stable identity used for payment requests.">
                {(p) => <CommitText {...p} small value={m.id} disabled={disabled} maxLength={80} onCommit={(v) => set(i, { id: v.trim() || m.id })} />}
              </Field>
              </details>
            </div>
            {!disabled && (
              <div className="qe-ms-actions">
                <Button size="s" variant="ghost" iconOnly aria-label={`Move ${m.label} up`} disabled={i === 0} icon={<ArrowUp aria-hidden />} onClick={() => onChange(reorderLines(schedule, m.id, schedule[i - 1].id))} />
                <Button size="s" variant="ghost" iconOnly aria-label={`Move ${m.label} down`} disabled={i === schedule.length - 1} icon={<ArrowDown aria-hidden />} onClick={() => onChange(reorderLines(schedule, m.id, schedule[i + 1].id))} />
                <Button size="s" variant="ghost" iconOnly aria-label={`Remove ${m.label}`} disabled={schedule.length <= 1} icon={<Trash2 aria-hidden />} onClick={() => onChange(schedule.filter((_, j) => j !== i))} />
              </div>
            )}
            </details>
          </li>
        ))}
      </ol>
      <div className={`qe-sum ${sum === 10_000 ? 'ok' : 'bad'}`} role="status">
        Running total: <strong>{formatBps(sum)}</strong>
        {sum !== 10_000 && <span> — {sum < 10_000 ? `${formatBps(10_000 - sum)} unassigned` : `${formatBps(sum - 10_000)} over`}</span>}
      </div>
      {issues.length > 0 && (
        <Banner kind="danger" title="Fix the payment schedule before saving">
          <ul className="qe-issues">
            {issues.map((iss, n) => (
              <li key={n}>{iss.message}</li>
            ))}
          </ul>
        </Banner>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Service plans
// ---------------------------------------------------------------------------
export function PlansSection({ plans, onChange, disabled, totalCents }: { totalCents:number; plans: SupportPlan[]; onChange: (p: SupportPlan[]) => void; disabled: boolean }) {
  const set = (id: string, patch: Partial<SupportPlan>) => onChange(plans.map((p) => (p.id === id ? { ...p, ...patch, manual:true } : p)));
  const setPolicy = (p:SupportPlan,key:keyof ServiceOfferPolicy,value:string|number|undefined) => {
    const policy={...p.policy,[key]:value};
    if (value===undefined || value==='') delete policy[key];
    set(p.id,{policy:Object.keys(policy).length?policy:undefined});
  };
  const monthly = plans.filter((p) => p.selected).reduce((s, p) => s + p.monthlyCents, 0);
  const library = activeItems(useLibrary(), 'service_plan');
  return (
    <div className="stack-l">
      <details className="small muted">
        <summary className="cursor-pointer py-2">Support plans are separate from the one-time total.</summary>
        Plans appear separately and do not affect milestones or tax. Selecting one does not create a recurring charge.
      </details>
      <div className="row-between">
        <div className="small muted">
          {plans.length} of {LIMITS.supportPlans} plans{monthly ? ` · selected total ${formatCents(monthly)}/month` : ''}
        </div>
        {!disabled && library.length > 0 && (
          <Select
            sizeVariant="s"
            aria-label="Add a plan from the library"
            value=""
            disabled={plans.length >= LIMITS.supportPlans}
            onChange={(e) => {
              const lp = library.find((x) => x.id === e.target.value);
              if (lp)
                onChange([
                  ...plans,
                  { id: `sp_${newLineId().slice(3)}`, name: lp.name, description: lp.data.description, monthlyCents: lp.data.monthlyCents, annualCents: lp.data.annualCents, selected: false, terms: lp.data.terms },
                ]);
            }}
          >
            <option value="">Add from library…</option>
            {library.map((lp) => (
              <option key={lp.id} value={lp.id}>
                {lp.name}
              </option>
            ))}
          </Select>
        )}
        {!disabled && (
          <Button
            variant="primary"
            size="s"
            icon={<Plus aria-hidden />}
            disabled={plans.length >= LIMITS.supportPlans}
            onClick={() => onChange([...plans, { id: `sp_${newLineId().slice(3)}`, name: 'Support plan', description: '', monthlyCents: 0, annualCents: 0, selected: false, terms: '' }])}
          >
            Add support plan
          </Button>
        )}
      </div>
      {!disabled && <div className="stack">
        <Field label="Replace support offers with standard pricing" hint="Select a tier to recommend it first and show higher tiers only. This replaces any negotiated support offers in this draft.">
          {f=><Select {...f} value="" onChange={e=>{
            const selected=e.target.value;
            if (selected) onChange([...servicePlansForTotal(totalCents, selected==='auto'?undefined:selected as PlanTier), ...plans.filter(isMonitoring)]);
          }}>
            <option value="">Choose a recommendation…</option>
            <option value="auto">By project total ({servicePlansForTotal(totalCents)[0]!.name})</option>
            {PLAN_TIERS.map(t=><option key={t.key} value={t.key}>{t.name}</option>)}
          </Select>}
        </Field>
        <Checkbox label="Offer separate monthly alarm monitoring" checked={plans.some(isMonitoring)} disabled={!plans.some(isMonitoring)&&plans.length>LIMITS.supportPlans-2}
          onChange={e=>onChange(e.target.checked?[...plans,...monitoringPlans()]:plans.filter(p=>!isMonitoring(p)))}/>
        <p className="small muted">Verify the terms, staffed support hours, response times, labor, visits, reviews and cancellation policy before sharing. Clients authorize recurring payments separately.</p>
      </div>}
      {plans.length === 0 && <p className="muted small">No support plans on this proposal.</p>}
      <div className="qe-plans">
        {plans.map((p) => (
          <div key={p.id} className={`card card-pad stack ${p.selected ? 'qe-plan-selected' : ''}`}>
            <div className="grid-2">
              <Field label="Plan name">{(f) => <CommitText {...f} value={p.name} disabled={disabled} maxLength={180} onCommit={(v) => set(p.id, { name: v.trim() || p.name })} />}</Field>
              <Field label="Monthly price">{(f) => <MoneyInput {...f} cents={p.monthlyCents} disabled={disabled} onCommit={(v) => set(p.id, { monthlyCents: v })} />}</Field>
              <Field label="Annual price" hint="$0.00 if not offered yearly">{(f) => <MoneyInput {...f} cents={p.annualCents ?? 0} disabled={disabled} onCommit={(v) => set(p.id, { annualCents: v })} />}</Field>
            </div>
            <Field label="Included services">
              {(f) => <Textarea {...f} rows={3} maxLength={LIMITS.description} value={p.description} disabled={disabled} onChange={(e) => set(p.id, { description: e.target.value })} />}
            </Field>
            <Field label="Coverage, response times and terms" hint="e.g. hours of coverage, remote vs on-site response, 24/7 only if you provide it.">
              {(f) => <Textarea {...f} rows={3} maxLength={LIMITS.supportTerms} value={p.terms} disabled={disabled} onChange={(e) => set(p.id, { terms: e.target.value })} />}
            </Field>
            {p.catalog && <details>
              <summary className="cursor-pointer py-3">Approved cancellation terms and service commitments</summary>
              <div className="stack">
                <p className="small muted">Only enter verified commitments. These appear in the signed copy. Live billing requires the cancellation policy and notice period.</p>
                <Field label="Approved cancellation policy">
                  {f=><Textarea {...f} rows={3} maxLength={300} disabled={disabled} value={p.policy?.cancellation??''}
                    onChange={e=>setPolicy(p,'cancellation',e.target.value)}/>}
                </Field>
                <div className="grid-2">
                  {(['noticeDays','responseMinutes','urgentDays','visits','reviewsPerYear'] as const).map(k=>
                    <Field key={k} label={policyLabels[k]}>
                      {f=><Input {...f} type="number" min={k==='responseMinutes'||k==='urgentDays'?1:0}
                        max={{noticeDays:365,responseMinutes:10080,urgentDays:90,visits:365,reviewsPerYear:12}[k]}
                        value={p.policy?.[k]??''} disabled={disabled}
                        onChange={e=>setPolicy(p,k,e.target.value===''?undefined:Number(e.target.value))}/>}
                    </Field>)}
                </div>
                {(['channels','hours','supportOwner','priority','labor','tripFee','monitoring','updates'] as const).map(k=>
                  <Field key={k} label={policyLabels[k]}>
                    {f=><Input {...f} maxLength={300} disabled={disabled} value={p.policy?.[k]??''} onChange={e=>setPolicy(p,k,e.target.value)}/>}
                  </Field>)}
              </div>
            </details>}
            <div className="row-between">
              {!isMonitoring(p) && <Checkbox label="Show as the recommended selection" checked={p.selected} disabled={disabled} onChange={e=>onChange(plans.map(t=>({...t,manual:true,selected:t.id===p.id&&e.target.checked,recommended:t.id===p.id&&e.target.checked})))} />}
              {!disabled && (
                <Button size="s" variant="danger" icon={<Trash2 aria-hidden />} onClick={() => onChange(plans.filter((x) => x.id !== p.id))}>
                  Remove
                </Button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
