import { useId, useMemo, useState } from 'react';
import { calculateQuote, type QuoteTotals } from '@shared/proposals/calc';
import { summarizeCrew } from '@shared/proposals/crew-plan';
import { formatCents, formatHundredthsHours } from '@shared/proposals/money';
import type { CrewPlan as Plan } from '@shared/proposals/schemas';
import { Button, Dialog, Field, Input } from '../../../components/ui';
import type { Draft } from './useQuoteDraft';

const labels = {
  access: 'Difficult access',
  integration: 'Diagnostics & integration',
  returnVisit: 'Technical return visit',
  instruction: 'Extra client training',
  reserve: 'Unbilled buffer',
} satisfies Record<keyof Plan, string>;
const work = ['access', 'integration', 'returnVisit', 'instruction'] as const;
const fields = [...work, 'reserve'] as const;
const hours = (h: number) => formatHundredthsHours(Math.round(h * 100));

// Keep incomplete or invalid input local. A cleared field removes that allowance.
function parseHours(value: string) {
  const text = value.trim().replace(',', '.');
  if (!text) return 0;
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(text)) return null;
  return Number(text) <= 160 ? Number(text) : null;
}

// WebKit can resize the pane after its initial keyboard scroll. Recheck once
// the pane has its final height, without moving a field that's already visible.
function keepFieldVisible(form: HTMLFormElement | null) {
  const pane = form?.closest('[role="dialog"]');
  if (!form || !pane) return;
  const observer = new ResizeObserver(() => {
    const field = document.activeElement;
    if (field instanceof HTMLInputElement && form.contains(field)) {
      field.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    }
  });
  observer.observe(pane);
  return () => observer.disconnect();
}

export function CrewPlan({ draft, totals, locked, onApply }: {
  draft: Draft;
  totals: QuoteTotals | null;
  locked: boolean;
  onApply: (plan: Plan) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [edits, setEdits] = useState<Partial<Record<keyof Plan, string>>>({});
  const value = (key: keyof Plan) => edits[key] ?? String(draft.crewPlan?.[key] || '');
  const plan: Plan = { access: 0, integration: 0, returnVisit: 0, instruction: 0, reserve: 0 };
  const invalid = new Set<keyof Plan>();
  for (const key of fields) {
    const parsed = parseHours(value(key));
    if (parsed === null) invalid.add(key);
    else plan[key] = parsed;
  }
  const changed = fields.some(key => plan[key] !== (draft.crewPlan?.[key] ?? 0));
  const current = useMemo(() => totals && summarizeCrew(draft, totals), [draft, totals]);
  const proposed = { ...draft, crewPlan: plan };
  const preview = current && changed && !invalid.size ? calculateQuote(proposed) : totals;
  const next = !current || invalid.size || !preview ? null : changed ? summarizeCrew(proposed, preview) : current;
  const delta = next && current ? next.extraCents - current.extraCents : 0;

  function field(key: keyof Plan) {
    return (
      <Field key={key} label={labels[key]} className="grid-cols-[1fr_auto] items-center gap-x-2 [&>.field-error]:col-span-full"
        error={invalid.has(key) ? 'Enter 0 to 160 hours with up to two decimals.' : undefined}>
        {props => (
          <div className="input-affix w-24">
            <Input {...props} className="has-r text-right tabular-nums" inputMode="decimal" autoComplete="off"
              placeholder="0" value={value(key)} disabled={locked}
              onChange={e => setEdits({ ...edits, [key]: e.target.value })} />
            <span aria-hidden className="affix affix-r">hr</span>
          </div>
        )}
      </Field>
    );
  }

  return (
    <>
      <Button size="s" variant="signal" aria-label="Labor plan" aria-haspopup="dialog" aria-expanded={open}
        aria-describedby={totals ? id + '-hours' : undefined} disabled={!totals} className="tabular-nums"
        onClick={() => { setEdits({}); setOpen(true); }}>
        <span>Labor plan{totals && <span id={id + '-hours'}> · {formatHundredthsHours(totals.laborHundredths)}</span>}</span>
      </Button>
      <Dialog open={open} onOpenChange={setOpen} focusTitle title="Labor plan"
        description="Internal only · Hours for the whole crew"
        footer={
          <>
            <Button onClick={() => setOpen(false)}>{locked ? 'Done' : 'Cancel'}</Button>
            {!locked && <Button variant="primary" form={id} type="submit" disabled={!changed || !next}>Apply to draft</Button>}
          </>
        }>
        {current && (
          <form id={id} ref={keepFieldVisible} className="grid gap-3 tabular-nums" onSubmit={e => {
            e.preventDefault();
            if (locked || !changed || !next) return;
            onApply(plan);
            setOpen(false);
          }}>
            <dl className="grid gap-1">
              <div className="row-between"><dt>Equipment installation</dt><dd>{hours(current.deviceHours)}</dd></div>
              <div className="row-between"><dt>Wiring</dt><dd>{hours(current.wiringHours)}</dd></div>
              <div className="row-between"><dt>Other quoted tasks</dt><dd>{hours(current.otherHours)}</dd></div>
            </dl>
            <section className="grid gap-2 border-t border-line pt-3">
              <div className="row-between">
                <h3 className="text-row">Extra work</h3>
                <span>{formatCents(draft.laborRateCents, { whole: true })}/hr</span>
              </div>
              <p className="text-small text-muted-foreground">Leave out hours already quoted, loading, cleanup and project management.</p>
              {work.map(field)}
              <div className="row-between" aria-live="polite">
                <span>Added labor{next && ' · ' + hours(next.extraHours)}</span>
                <span>{next ? (next.extraCents ? '+' : '') + formatCents(next.extraCents) : '—'}</span>
              </div>
              {current.extraCents > 0 && delta !== 0 && (
                <div className="row-between text-small text-muted-foreground">
                  <span>Change to draft labor</span>
                  <span>{delta > 0 && '+'}{formatCents(delta)}</span>
                </div>
              )}
            </section>
            <div className="grid gap-2 border-t border-line pt-3">
              {field('reserve')}
              <div className="row-between" aria-live="polite">
                <span>Time to schedule</span><span>{next ? hours(next.scheduledHours) : '—'}</span>
              </div>
            </div>
            <dl className="grid gap-1 border-t border-line pt-3" aria-live="polite">
              <div className="row-between text-row">
                <dt>Quoted labor{next && ' · ' + hours(next.quotedHours)}</dt>
                <dd>{next && preview ? formatCents(preview.laborCents) : '—'}</dd>
              </div>
              <div className="row-between text-small text-muted-foreground">
                <dt>Labor share before fees</dt>
                <dd>{next?.laborShare == null ? '—' : (next.laborShare * 100).toFixed(1) + '%'}</dd>
              </div>
            </dl>
          </form>
        )}
      </Dialog>
    </>
  );
}
