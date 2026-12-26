import { Button as KitButton } from '@/components/ui/button';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import { CREW_LABELS, crewRate } from '@shared/proposals/pricing-rules';
import { formatPhone } from '@shared/phone';
import { Link } from 'react-router';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import './overview.css';
import { projectFees } from '@shared/proposals/project-fees';
import { policyLabels, policyLines, recommendPlans, standardOffers, monitoringPlans, servicePlansForTotal, isMonitoring } from '@shared/proposals/service-plans';
import { PLAN_TIERS } from '@shared/service';
import { ExternalLink, Info, LockKeyhole, ChevronRight, Plus, Trash2, ArrowUp, ArrowDown } from 'lucide-react';
import type { QuoteTotals } from '@shared/proposals/calc';
import { validatePaymentSchedule, allocatePayments, supportPlanMonthlyTotal } from '@shared/proposals/calc';
import { LIMITS } from '@shared/proposals/constants';
import { formatBps, formatCents, formatHundredthsHours } from '@shared/proposals/money';
import type { ServiceOfferPolicy, Adjustment, Client, Milestone, Opportunity, SupportPlan } from '@shared/proposals/schemas';
import { Banner, Button, Checkbox, Field, Input, Select, Textarea } from '../../../components/ui';
import { CommitText, MoneyInput, PercentInput } from '../../../components/quote/inputs';
import { milestoneIdFromLabel, newLineId, reorderLines } from '../../../lib/quoteView';
import type { Draft } from './useQuoteDraft';
import { CrewPlan } from './CrewPlan';
import { activeItems } from '@shared/proposals/proposalLibrary';
import { useWorkspace } from '../../../lib/workspace';
import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { EditIcon } from '@/components/ds/edit-icon';
import { PROTECH_INTRO, PROTECH_TERMS } from '@shared/proposals/protech-copy';
import { splitQuoteAssumptions, updateCustomerAssumptions } from '@shared/proposals/proposal-text';
import { scheduleFromTerms } from '@shared/proposals/pricing-rules';
import { osFetch, type RulesView } from '../../../lib/osApi';
import './editor.css';
import './service-offers.css';
import './scope.css';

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
  // A business-rule crew or an older library entry can have the same name as a
  // current rate, but the saved proposal keeps its own sell and cost amounts.
  const active = rates.find((r) => r.name === draft.laborRateName && r.data.rateCents === draft.laborRateCents && r.data.costCents === draft.laborCostCents);
  const savedLabel = draft.crew && draft.laborRateName === crewRate(DEFAULT_BUSINESS_RULES, draft.crew).label
    ? CREW_LABELS[draft.crew]
    : draft.laborRateName;
  const job = opportunity?.name && ![client?.name, draft.title].some(v => v?.trim().toLowerCase() === opportunity.name.trim().toLowerCase()) ? opportunity.name : '';
  const contact = client && [client.contact !== client.name && client.contact, formatPhone(client.phone), client.email].filter(Boolean).join(' · ');

  return (
    <div className="qe-overview">
      <div className="card card-pad qo-project">
        <div className="qo-client">
          <h2 className="qe-h2">
            {client?.customerId ? (
              <a href={`/customers/${encodeURIComponent(client.customerId)}`} target="_blank" rel="noopener noreferrer">
                {client.name} <ExternalLink aria-label="Open client in a new tab" />
              </a>
            ) : client ? (
              <Link to={`/clients?focus=${encodeURIComponent(client.id)}`}>{client.name} <ChevronRight aria-label="Open client" /></Link>
            ) : 'Unknown client'}
          </h2>
          {job && <span className="small">{job}</span>}
          {contact && <span className="small muted">{contact}</span>}
        </div>
        <Field label="Proposal title">
          {(p) => <CommitText {...p} value={draft.title} disabled={disabled} maxLength={180} onCommit={(v) => setDraft((d) => ({ ...d, title: v.trim() || d.title }))} />}
        </Field>
        <Field id="quote-valid" label="Valid through">
          {(p) => <Input {...p} type="date" value={draft.expiresOn} disabled={disabled} onChange={(e) => setDraft((d) => ({ ...d, expiresOn: e.target.value }))} />}
        </Field>
      </div>

      <div className="card card-pad qo-pricing">
        <div className="row-between">
          <div className="flex items-center">
            <h2 className="qe-h2">Pricing</h2>
            <Popover>
              <PopoverTrigger asChild>
                <Button size="s" variant="ghost" iconOnly aria-label="How pricing works" icon={<Info aria-hidden />} />
              </PopoverTrigger>
              <PopoverContent align="start" collisionPadding={8} aria-label="How pricing works" className="space-y-2">
                <p>The client price applies to installation hours unless an item has its own rate. Internal cost affects profit only.</p>
                <p>Choosing a library rate sets both hourly amounts. Editing either amount makes the rate custom.</p>
                <p>The discount applies to equipment and labor before adjustments. Enter a negative adjustment for a credit.</p>
                <p>Check both tax rates for this job. Sales tax applies to taxable equipment and adjustments. Labor tax applies to taxable labor.</p>
              </PopoverContent>
            </Popover>
          </div>
          <CrewPlan draft={draft} totals={totals} locked={disabled} onApply={(crewPlan) => setDraft((d) => ({ ...d, crewPlan }))} />
        </div>
        <div className="qo-labor">
          <Field label="Labor rate">
            {(p) => (
              <Select
                {...p}
                title={draft.laborRateName || 'Custom rate'}
                value={active?.id ?? (draft.laborRateName ? 'saved' : '')}
                disabled={disabled}
                onChange={(e) => {
                  const r = rates.find((x) => x.id === e.target.value);
                  setDraft((d) => (r ? { ...d, laborRateName: r.name, laborRateCents: r.data.rateCents, laborCostCents: r.data.costCents } : { ...d, laborRateName: '' }));
                }}
              >
                {!active && draft.laborRateName && <option value="saved">{savedLabel}</option>}
                <option value="">Custom rate</option>
                {rates.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} · {formatCents(r.data.rateCents)}/h
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Client price / hr">
            {(p) => <MoneyInput {...p} aria-label="Client price / hr (labor sell rate)" cents={draft.laborRateCents} disabled={disabled} onCommit={(v) => setDraft((d) => (v === d.laborRateCents ? d : { ...d, laborRateCents: v, laborRateName: '' }))} />}
          </Field>
          <Field label="Internal cost / hr">
            {(p) => <MoneyInput {...p} aria-label="Internal cost / hr (labor cost rate)" cents={draft.laborCostCents} disabled={disabled} onCommit={(v) => setDraft((d) => (v === d.laborCostCents ? d : { ...d, laborCostCents: v, laborRateName: '' }))} />}
          </Field>
        </div>
        <div className="qo-tax">
          <Field id="quote-discount" label="Discount">
            {(p) => <PercentInput {...p} bps={draft.discountBps} disabled={disabled} onCommit={(v) => setDraft((d) => ({ ...d, discountBps: v }))} />}
          </Field>
          <Field label="Sales tax">
            {(p) => <PercentInput {...p} bps={draft.taxBps} maxBps={LIMITS.taxBpsMax} disabled={disabled} onCommit={(v) => setDraft((d) => ({ ...d, taxBps: v }))} />}
          </Field>
          <Field label="Labor tax">
            {(p) => <PercentInput {...p} bps={draft.laborTaxBps} maxBps={LIMITS.taxBpsMax} disabled={disabled} onCommit={(v) => setDraft((d) => ({ ...d, laborTaxBps: v }))} />}
          </Field>
        </div>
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
  if (disabled && !adjustments.length) return null;
  const set = (id: string, patch: Partial<Adjustment>) => onChange(adjustments.map((a) => (a.id === id ? { ...a, ...patch } : a)));
  return (
    <div className="qo-adjustments">
      <div className="row-between">
        {!!adjustments.length && <h3 className="qe-h3">Adjustments</h3>}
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
      {!!adjustments.length && (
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
type CopyKey = 'companyIntro' | 'terms' | 'serviceTerms';
type SectionProps = { draft: Draft; setDraft: SetDraft; disabled: boolean };

/** Ordinary project edits never put the company or legal copy into edit mode. */
function ProposalCopy({ field, label, draft, setDraft, disabled }: SectionProps & { field: CopyKey; label: string }) {
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const value = draft[field] ?? '';
  const excerpt = value.trim().replace(/^Philosophy\s*\r?\n/i, '');
  if (!value && disabled) return null;
  return (
    <section className="qe-copy">
      <div className="qe-copy-header">
        {value && !editing ? (
          <KitButton surface="cell" type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            <ChevronRight aria-hidden />{label}
          </KitButton>
        ) : <span>{label}</span>}
        {!disabled && (
          <Button size="s" variant="ghost" icon={!editing && <EditIcon />} aria-label={`${editing ? 'Done editing' : 'Edit'} ${label}`}
            onClick={() => setEditing(!editing)}>
            {editing ? 'Done' : value ? 'Edit' : 'Add'}
          </Button>
        )}
      </div>
      {editing && !disabled ? (
        <>
          <Textarea aria-label={label} rows={field === 'serviceTerms' ? 10 : 5}
            maxLength={field === 'terms' ? LIMITS.longText : field === 'companyIntro' ? LIMITS.summary : LIMITS.serviceTerms} value={value}
            onChange={event => {
              const text = event.target.value;
              setDraft(d => ({ ...d, [field]: text }));
            }} />
          {field !== 'terms' && !value.trim() && (
            <Button size="s" onClick={() => setDraft(d => ({ ...d, [field]: field === 'companyIntro' ? PROTECH_INTRO : PROTECH_TERMS }))}>
              Restore standard text
            </Button>
          )}
        </>
      ) : expanded ? (
        <p className="small prewrap">{value}</p>
      ) : field === 'companyIntro' && excerpt ? (
        <p className="small muted qe-intro-preview">{excerpt}</p>
      ) : null}
    </section>
  );
}

const OPTIONAL_COPY = [
  { key: 'summary', label: 'Project overview', max: LIMITS.summary },
  { key: 'assumptions', label: 'Assumptions', max: LIMITS.longText },
  { key: 'exclusions', label: 'Exclusions', max: LIMITS.longText },
  { key: 'revisionNote', label: 'Revision note', max: LIMITS.revisionNote },
] as const;

export function TermsSection({ draft, setDraft, disabled, totals }: SectionProps & { totals: QuoteTotals | null }) {
  const props = { draft, setDraft, disabled };
  // Keep engineering calculations intact when editing customer-facing assumptions.
  const { customer: assumptions, engineering } = draft.companyIntro
    ? splitQuoteAssumptions(draft.assumptions)
    : { customer: draft.assumptions, engineering: [] };
  const details = OPTIONAL_COPY.map(field => ({
    ...field,
    value: field.key === 'assumptions' ? assumptions : draft[field.key],
    max: field.key === 'assumptions' ? Math.max(0, field.max - engineering.reduce((n, line) => n + line.length + 1, 0)) : field.max,
  }));
  const populated = details.filter(({ value }) => value.trim());
  return (
    <div className="qe-scope">
      <div className="card card-pad qe-section">
        <ProposalCopy field="companyIntro" label="About ProTech" {...props} />
        <div className="qe-scope-text">
          <h2 className="qe-h2"><label htmlFor="proposal-scope">Scope of work</label></h2>
          {disabled ? <p className="small prewrap">{draft.scope || 'No scope provided.'}</p> :
            <Textarea id="proposal-scope" rows={6} maxLength={LIMITS.longText} value={draft.scope}
              placeholder="Describe the work included in this project."
              onChange={event => {
                const scope = event.target.value;
                setDraft(d => ({ ...d, scope }));
              }} />}
        </div>
        {(!disabled || populated.length > 0) && (
          <details>
            <summary><ChevronRight aria-hidden />Additional project details{populated.length ? ` (${populated.length})` : ''}</summary>
            <div className="stack">
              {(disabled ? populated : details).map(({ key, label, max, value }) => (
                <Field key={key} label={label}>
                  {p => <Textarea {...p} rows={3} maxLength={max} value={value} disabled={disabled}
                    onChange={event => {
                      const text = event.target.value;
                      setDraft(d => ({
                        ...d,
                        [key]: key === 'assumptions' && d.companyIntro ? updateCustomerAssumptions(d.assumptions, text) : text,
                      }));
                    }} />}
                </Field>
              ))}
            </div>
          </details>
        )}
        <ProposalCopy field="serviceTerms" label="Terms of service" {...props} />
      </div>
      <div className="qe-scope-side">
        <ScheduleEditor pickFromLibrary schedule={draft.paymentSchedule} totalCents={totals?.totalCents ?? null} disabled={disabled}
          onChange={(paymentSchedule, paymentTermsKey = '') => setDraft(d => ({ ...d, paymentSchedule, paymentTermsKey }))}>
          {editing => (editing || draft.terms.trim()) && <ProposalCopy field="terms" label="Payment terms" {...props} />}
        </ScheduleEditor>
        <details className="card card-pad">
          <summary><ChevronRight aria-hidden />Presentation</summary>
          <div className="stack">
            <Field label="Group equipment by">
              {p => (
                <Select {...p} value={draft.presentation.groupBy} disabled={disabled} onChange={event => {
                  const groupBy = event.target.value as Draft['presentation']['groupBy'];
                  setDraft(d => ({ ...d, presentation: { ...d.presentation, groupBy } }));
                }}>
                  <option value="location">Location</option>
                  <option value="system">System</option>
                  {draft.presentation.groupBy === 'phase' && <option value="phase">Phase (saved)</option>}
                </Select>
              )}
            </Field>
            <Checkbox label="Show item prices" checked={draft.presentation.showItemPrices} disabled={disabled}
              onChange={event => {
                const showItemPrices = event.target.checked;
                setDraft(d => ({ ...d, presentation: { ...d.presentation, showItemPrices } }));
              }} />
            <Checkbox label="Show labor hours" checked={draft.presentation.showLaborHours} disabled={disabled}
              onChange={event => {
                const showLaborHours = event.target.checked;
                setDraft(d => ({ ...d, presentation: { ...d.presentation, showLaborHours } }));
              }} />
            <Field label="Cover image URL">
              {p => <CommitText {...p} value={draft.coverImageUrl} disabled={disabled} maxLength={2000}
                onCommit={v => setDraft(d => ({ ...d, coverImageUrl: v.trim() }))} />}
            </Field>
          </div>
        </details>
        <AgreementTerms plans={draft.supportPlans} disabled={disabled}
          onChange={supportPlans => setDraft(d => ({ ...d, supportPlans }))} />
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
  children,
}: {
  schedule: Milestone[];
  onChange: (s: Milestone[], key?: Draft['paymentTermsKey']) => void;
  disabled: boolean;
  totalCents: number | null;
  pickFromLibrary?: boolean;
  children?: (editing: boolean) => ReactNode;
}) {
  // A library entry is already in a dedicated edit dialog.
  const [editing, setEditing] = useState(!pickFromLibrary);
  const editable = !disabled && editing;
  const options = activeItems(useLibrary(), 'payment_option');
  const rules = useQuery({
    queryKey: ['os-rules', 'schedule'],
    queryFn: () => osFetch<RulesView>('/rules'),
    enabled: !!pickFromLibrary && editable,
  });
  const issues = validatePaymentSchedule(schedule);
  const sum = schedule.reduce((s, m) => s + m.basisPoints, 0);
  const amounts = !issues.length && totalCents !== null && Number.isSafeInteger(totalCents) && totalCents >= 0
    ? allocatePayments(totalCents, schedule) : null;
  const set = (i: number, patch: Partial<Milestone>) => onChange(schedule.map((m, j) => j === i ? { ...m, ...patch } : m));
  return (
    <section className="card card-pad qe-section qe-payments" aria-label="Payment schedule">
      <div className="qe-copy-header">
        <h2 className="qe-h2">Payment schedule</h2>
        {!disabled && pickFromLibrary && (
          <Button size="s" variant="ghost" icon={!editing && <EditIcon />}
            aria-label={editing ? 'Done editing payment schedule' : 'Edit payment schedule'}
            onClick={() => setEditing(!editing)}>{editing ? 'Done' : 'Edit'}</Button>
        )}
      </div>
      {editable && pickFromLibrary && (
        <>
          <Select sizeVariant="s" aria-label="Use a payment option" value="" onChange={event => {
            const value = event.target.value;
            const company = rules.data?.paymentTerms.find(t => value === 'rules-' + t.key);
            if (company && rules.data) onChange(scheduleFromTerms(rules.data.rules, company.key), company.key);
            else {
              const library = options.find(o => value === 'library-' + o.id);
              if (library) onChange(library.data.milestones.map(m => ({ ...m })));
            }
          }}>
            <option value="">Choose a schedule…</option>
            {rules.data?.paymentTerms.map(t => <option key={t.key} value={'rules-' + t.key}>{t.name}</option>)}
            {options.map(o => <option key={o.id} value={'library-' + o.id}>{o.name}</option>)}
          </Select>
          {rules.isError && <Banner kind="warn" action={<Button onClick={() => void rules.refetch()}>Retry</Button>}>Company schedules unavailable.</Banner>}
        </>
      )}
      <ol className="qe-payment-list">
        {schedule.map((m, i) => (
          <li key={m.id}>
            {editable ? (
              <div className="qe-payment-edit">
                <Field label="Milestone">
                  {p => <CommitText {...p} small value={m.label} maxLength={180} onCommit={v => set(i, { label: v.trim() || m.label })} />}
                </Field>
                <Field label="Share">{p => <PercentInput {...p} small bps={m.basisPoints} onCommit={v => set(i, { basisPoints: v })} />}</Field>
                <Field label="When it is due" className="qe-due">
                  {p => <Input {...p} sizeVariant="s" value={m.due} maxLength={300} onChange={event => set(i, { due: event.target.value })} />}
                </Field>
                <div className="qe-payment-actions">
                  {amounts && <strong className="money">{formatCents(amounts[i].amountCents)}</strong>}
                  <Button size="s" variant="ghost" iconOnly aria-label={`Move ${m.label} up`} disabled={i === 0} icon={<ArrowUp aria-hidden />} onClick={() => onChange(reorderLines(schedule, m.id, schedule[i - 1].id))} />
                  <Button size="s" variant="ghost" iconOnly aria-label={`Move ${m.label} down`} disabled={i === schedule.length - 1} icon={<ArrowDown aria-hidden />} onClick={() => onChange(reorderLines(schedule, m.id, schedule[i + 1].id))} />
                  <Button size="s" variant="ghost" iconOnly aria-label={`Remove ${m.label}`} disabled={schedule.length <= 1} icon={<Trash2 aria-hidden />} onClick={() => onChange(schedule.filter((_, j) => j !== i))} />
                </div>
              </div>
            ) : (
              <div className="qe-payment-row">
                <strong>{m.label}</strong>
                <span className="muted">{formatBps(m.basisPoints)}</span>
                <span className="money">{amounts ? formatCents(amounts[i].amountCents) : '—'}</span>
                {m.due && <span className="muted qe-due">{m.due}</span>}
              </div>
            )}
          </li>
        ))}
      </ol>
      {editable && (
        <Button size="s" icon={<Plus aria-hidden />} disabled={schedule.length >= LIMITS.milestones}
          onClick={() => onChange([...schedule, { id: milestoneIdFromLabel('Milestone', schedule), label: 'Milestone', basisPoints: Math.max(1, 10_000 - sum), due: '' }])}>
          Add milestone
        </Button>
      )}
      <div className="qe-payment-row" role="status">
        <strong>Total</strong><span>{formatBps(sum)}</span>
        {totalCents !== null && <strong className="money">{amounts ? formatCents(totalCents) : '—'}</strong>}
      </div>
      {issues.length > 0 && (
        <Banner kind="danger" title="Fix the payment schedule before saving">
          <ul className="qe-issues">
            {issues.map((iss, n) => <li key={n}>{iss.message}</li>)}
          </ul>
        </Banner>
      )}
      {children?.(editable)}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Service plans
// ---------------------------------------------------------------------------
type PlansProps = { plans: SupportPlan[]; onChange: (p: SupportPlan[]) => void; disabled: boolean };

export function PlansSection({ plans, onChange, disabled, totalCents }: PlansProps & { totalCents: number }) {
  const support = plans.filter(p => !isMonitoring(p));
  const monitoring = plans.filter(isMonitoring);
  const locked = disabled || plans.some(p => p.clientChoice);
  const custom = !standardOffers(support);
  const first = support[0];
  const selected = support.find(p => p.selected);
  const automatic = servicePlansForTotal(totalCents)[0]!;
  const approved = support.some(p => p.policy);
  const pinned = approved || support.some(p => p.manual);
  const change = (next: SupportPlan[]) => {
    if (plans.some(p => (p.policy || !p.catalog) && !next.some(t => t.id === p.id)) &&
      !window.confirm('This will remove an existing offer and its terms from this draft. Continue?')) return;
    onChange(next);
  };
  return (
    <div className="qe-offers stack-l">
      {!locked && (
        <div className="qe-plan-choice">
          <Field label="Recommended plan">
            {props => <Select {...props} value={custom ? 'existing-' + (selected?.id ?? '') : !first ? '' : pinned ? first.tier : 'auto'}
              onChange={e => {
                const existing = support.find(p => 'existing-' + p.id === e.target.value);
                if (existing) {
                  change([...support.map(p => ({ ...p, selected: p === existing, recommended: p === existing, manual: true })), ...monitoring]);
                  return;
                }
                const tier = PLAN_TIERS.find(t => t.key === e.target.value);
                change(recommendPlans(plans, totalCents, tier?.key));
              }}>
              {custom && !selected && <option disabled value="existing-">Choose an existing offer</option>}
              {custom && <optgroup label="Existing offers">{support.map(p =>
                <option key={p.id} value={'existing-' + p.id}>{p.name}</option>)}</optgroup>}
              {!first && <option value="" disabled>Choose a plan</option>}
              <option value="auto" disabled={approved}>Auto · {automatic.name}</option>
              {PLAN_TIERS.map(t => <option key={t.key} value={t.key}>{t.name}</option>)}
            </Select>}
          </Field>
          <p className="small muted">
            {custom ? 'Choosing a standard plan replaces the existing support offers in this draft.' :
              approved ? 'Agreement terms keep this recommendation fixed as the project total changes.' :
              pinned ? 'This recommendation stays fixed as the project total changes.' :
              'Auto follows the project total. Clients see the recommendation and higher tiers only.'}
          </p>
        </div>
      )}
      {support.length > 0 ? (
        <div className="qe-offer-list" aria-label="Service plan offers" role="group">
          {support.map(plan => <OfferRow key={plan.id} plan={plan} />)}
        </div>
      ) : <p className="small muted">No service plans on this proposal.</p>}
      {(!locked || monitoring.length > 0) && (
        <div className="stack">
          {locked ? <h2 className="qe-h2">Alarm monitoring</h2> :
            <Checkbox label="Offer separate monthly alarm monitoring" checked={monitoring.length > 0}
              disabled={!monitoring.length && support.length > LIMITS.supportPlans - 2}
              onChange={e => change(e.target.checked ? [...support, ...monitoringPlans()] : support)} />}
          {monitoring.length > 0 && <div className="qe-offer-list">
            {monitoring.map(plan => <OfferRow key={plan.id} plan={plan} />)}
          </div>}
        </div>
      )}
      <p className="small muted qe-offer-note"><LockKeyhole size={14} aria-hidden />
        <span>Plan names, prices and inclusions are fixed. Billing requires separate client authorization.
          {!locked && ' Review agreement terms under Scope & terms.'}</span>
      </p>
    </div>
  );
}

function OfferRow({ plan }: { plan: SupportPlan }) {
  const label = plan.clientChoice ? (plan.selected ? 'Client choice' : '') :
    isMonitoring(plan) ? '' : (plan.recommended ?? plan.selected) ? 'Recommended' : 'Alternative';
  return (
    <details className="qe-offer">
      <summary>
        <ChevronRight className="qe-offer-arrow" size={16} aria-hidden />
        <span className="qe-offer-name">{plan.name}</span>
        {label && <span className={plan.selected ? 'qe-offer-picked' : 'muted'}>{label}</span>}
        <span className="qe-offer-price money">
          <span>{formatCents(plan.monthlyCents)}<span className="muted"> / mo</span></span>
          <span>{plan.annualCents > 0 && <>{formatCents(plan.annualCents)}<span className="muted"> / yr</span></>}</span>
        </span>
      </summary>
      <div className="qe-offer-detail small">
        {plan.description && <p className="prewrap">{plan.description}</p>}
        {plan.terms && <p className="prewrap muted">{plan.terms}</p>}
        {policyLines(plan.policy).map(line => <p key={line}>{line}</p>)}
      </div>
    </details>
  );
}


/** These are agreement-specific commitments, independent of the catalog definition. */
function AgreementTerms({ plans, disabled, onChange }: PlansProps) {
  const set = (id: string, patch: Partial<SupportPlan>) => onChange(plans.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  const setPolicy = (p:SupportPlan,key:keyof ServiceOfferPolicy,value:string|number|undefined) => {
    const policy={...p.policy,[key]:value};
    if (value===undefined || value==='') delete policy[key];
    set(p.id,{policy:Object.keys(policy).length?policy:undefined});
  };
  if (!plans.some(p => p.catalog) || plans.some(p => p.clientChoice)) return null;
  return (
    <details className="card card-pad">
      <summary className="cursor-pointer py-2">Approved cancellation terms and service commitments</summary>
      <div className="stack">
        {plans.filter(p => p.catalog).map(p => (
          <details key={p.id}>
            <summary className="cursor-pointer py-2">{p.name}</summary>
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
          </details>
        ))}
      </div>
    </details>
  );
}
