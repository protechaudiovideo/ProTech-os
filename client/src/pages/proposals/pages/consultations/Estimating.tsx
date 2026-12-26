import { DisclosureSummary } from '@/components/ui/disclosure';
import { Table } from '@/components/ui/table';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Calculator, Play } from 'lucide-react';
import { useRef, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { EquipmentCheck, EstimateHistory, EstimateReport, EstimateRun } from '@shared/estimating';
import { formatCents } from '@shared/proposals/money';
import { PendingProducts } from '../../components/quote/PendingProducts';
import { Badge, Banner, Button } from '../../components/ui';
import { errorMessage } from '../../lib/api';
import { osFetch } from '../../lib/osApi';
import { when } from './api';
import './estimating.css';

type Snapshot = { run: EstimateRun | null };
type Source = { id: string; kind: 'studio' | 'native'; consultationStatus?: string };

const hours = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 3 }) + ' h';
const cost = (cents: number | null) => cents == null ? 'Unavailable' : cents > 0 && cents < 1 ? '<$0.01' : formatCents(cents);
const count = (n: number, label: string) => n + ' ' + label + (n === 1 ? '' : 's');
const signed = (value: number, format: (v: number) => string) => (value > 0 ? '+' : value < 0 ? '−' : '') + format(Math.abs(value));

/** A Studio replay can only write a test result. Live consultation runs are always read-only here. */
export function Estimating({ id, kind, consultationStatus }: Source) {
  const client = useQueryClient();
  const replay = kind === 'studio';
  const key = ['estimate', kind, id, consultationStatus];
  const path = '/consultations/estimates/' + kind + '/' + encodeURIComponent(id);
  const request = useRef<{ previousRun?: string; requestId: string } | null>(null);
  const query = useQuery({
    queryKey: key,
    queryFn: () => osFetch<Snapshot>(path),
    refetchInterval: q => q.state.data?.run?.status === 'running' ? 5000 : false,
  });
  const start = useMutation({
    mutationFn: (requestId: string) => osFetch<Snapshot>(path, { body: { requestId } }),
    retry: false,
    onSuccess: async result => {
      await client.cancelQueries({ queryKey: key });
      client.setQueryData(key, result);
      request.current = null;
    },
    // The POST might still have succeeded. Reconcile before offering another paid request.
    onError: () => client.invalidateQueries({ queryKey: key }),
  });
  const recheck = useMutation({
    mutationFn: () => osFetch<EquipmentCheck>(path + '/recheck'),
    retry: false,
  });
  const run = query.isError ? null : query.data?.run;
  if (!replay && !run && !query.isError) return null;

  const running = start.isPending || run?.status === 'running';
  const upgrade = run?.status === 'completed' && run.upgradeAvailable === true;
  const retry = run?.status === 'failed' || start.isError;
  return (
    <section className="card card-pad stack est-panel" aria-label="ProTech Estimating" data-testid="estimating">
      <div className="row-between">
        <div className="row">
          <Calculator size={18} aria-hidden />
          <h2>ProTech Estimating</h2>
          <Badge tone={replay ? 'info' : 'neutral'}>{replay ? 'Isolated replay' : 'Consultation'}</Badge>
        </div>
        {run && <span className="xs muted">{when(run.finishedAt ?? run.startedAt)}</span>}
      </div>
      {query.isError && (
        <Banner kind="warn" title="Couldn’t refresh the estimate" action={<Button size="s" onClick={() => void query.refetch()}>Reload</Button>}>
          {errorMessage(query.error)}
        </Banner>
      )}
      <div role="status" className="small" aria-live="polite">
        {running ? 'Preparing the estimate. This can take several minutes. You can return here to see the result.'
          : query.isLoading ? 'Checking for a saved estimate…'
          : start.isError && upgrade ? errorMessage(start.error)
          : run?.status === 'completed' ? (replay ? 'Replay saved. No customer, opportunity or proposal was changed.' : 'Estimate saved at drafting time.')
          : run?.status === 'failed' ? run.error || 'The estimate could not be completed.'
          : start.isError ? errorMessage(start.error)
          : null}
      </div>
      {!running && run?.status === 'completed' && run.report && (
        <div className="stack small">
          <div className="row-between">
            <div>
              <strong>{upgrade ? 'Updated calculators available' : 'Equipment check'}</strong>
              <p className="muted">{run.calculatorUpdates?.length ? run.calculatorUpdates.join(' · ') + ' changed. ' : ''}
                Check saved equipment against current rules for free. Your proposal stays unchanged.</p>
            </div>
            <Button size="s" disabled={recheck.isPending} onClick={() => recheck.mutate()}>
              {recheck.isPending ? 'Checking…' : 'Recheck equipment'}
            </Button>
          </div>
          {recheck.isError && <Banner kind="warn" title="Couldn’t check equipment">{errorMessage(recheck.error)}</Banner>}
          {recheck.data && !recheck.isPending && (recheck.data.runId !== run.id ?
            <p>Estimate changed. Reload the estimate before checking again.</p> :
            <div role="status" className="stack">
              <strong>Saved items · provisional connections</strong>
              <p>Check the current draft, final wiring, speaker modes and any missing scope separately.</p>
              {recheck.data.notes.map((note,i) => <p key={i}>{note}</p>)}
              {!!recheck.data.issues.length && <ul>{recheck.data.issues.map((issue,i) => <li key={i}>{issue}</li>)}</ul>}
            </div>)}
        </div>
      )}
      {replay && !query.isError && !query.isLoading && !running && (!run || run.status === 'failed' || upgrade) && (
        <div className="row-between est-start">
          <div className="small">
            <p>{upgrade
              ? 'Run the updated estimator on this transcript. The app compares the saved replay and original proposal only after the new estimate is complete.'
              : 'Estimate from the recording transcript, catalog and past jobs. Any linked draft is used only for comparison after the estimate is complete.'}</p>
            <p className="muted">Uses paid OpenAI credits. No changes to Sales or CRM.</p>
          </div>
          <Button
            className="max-md:w-full"
            variant="primary"
            icon={<Play aria-hidden />}
            disabled={query.isFetching}
            onClick={() => {
              if (start.isPending) return;
              // Reuse an uncertain operation ID until the server confirms a terminal result.
              if (!request.current || request.current.previousRun !== run?.id) {
                request.current = { previousRun: run?.id, requestId: crypto.randomUUID() };
              }
              start.mutate(request.current.requestId);
            }}
          >
            {retry ? 'Retry replay' : upgrade ? 'Run upgraded replay' : 'Run replay'}
          </Button>
        </div>
      )}
      {!running && replay && <PendingProducts items={run?.report?.pendingProducts} />}
      {!running && run?.report && <Report report={run.report} />}
      {!running && run && <Usage run={run} />}
    </section>
  );
}

function Section({ title, value, children }: { title: string; value?: ReactNode; children: ReactNode }) {
  return (
    <details className="est-detail">
      <DisclosureSummary density="row" contentClassName="grid grid-cols-1 gap-y-0.5 md:grid-cols-[auto_minmax(0,1fr)] md:gap-x-2.5">
        <span className="font-semibold">{title}</span>
        <span className="muted font-normal max-md:text-label md:text-right">{value}</span>
      </DisclosureSummary>
      <div className="stack small">{children}</div>
    </details>
  );
}

function Notes({ notes }: { notes: string[] }) {
  return notes.length ? <ul>{notes.map((note, i) => <li key={i}>{note}</li>)}</ul> : null;
}

function Comparison({ report: r }: { report: EstimateReport }) {
  const { previous, benchmark } = r;
  if (!previous) return null;
  const columns = [...(benchmark ? [benchmark] : []), previous, { ...r, count: r.items.length }];
  const currency = (value?: number) => value == null ? '—' : formatCents(value);
  const rows: [string, (c: typeof columns[number]) => string | number][] = [
    ['Total', c => currency(c.totalCents)],
    ['Hours', c => hours(c.hours)],
    ['Equipment', c => currency(c.equipmentCents)],
    ['Labor', c => currency(c.laborCents)],
    ['Fees', c => currency(c.feesCents)],
    ['Tax', c => currency(c.taxCents)],
    ['Lines', c => c.count ?? '—'],
  ];
  return (
    <>
      <Table layout="comparison" density="numbers" className="mb-3">
        <caption>Estimate comparison</caption>
        <thead>
          <tr>
            <th scope="col">Measure</th>
            {benchmark && <th scope="col">{benchmark.number}</th>}
            <th scope="col">Previous</th>
            <th scope="col">Current</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([title, format]) => (
            <tr key={title}>
              <th scope="row">{title}</th>
              {columns.map((c, i) => <td key={i}>{format(c)}</td>)}
            </tr>
          ))}
        </tbody>
      </Table>
      <Section title="Changes since previous replay" value={signed(r.totalCents - previous.totalCents, formatCents)}>
        <p>Labor difference {signed(Math.round((r.hours - previous.hours) * 1000) / 1000, hours)}</p>
        {previous.differences.length ? <Notes notes={previous.differences} /> : <p>Equipment quantities stayed the same.</p>}
      </Section>
    </>
  );
}

function Corrections({ report: { revisions, laborTasks } }: { report: EstimateReport }) {
  return (
    <>
      {!!revisions?.length && (
        <Section title="Automatic corrections" value={count(revisions.length, 'round')}>
          {revisions.map((rev, i) => (
            <div className="est-row" key={i}>
              <strong>Round {rev.round} · {rev.searches} catalog {rev.searches === 1 ? 'search' : 'searches'}</strong>
              <p>{rev.added.length ? 'Added ' + rev.added.join(', ') : 'No new products added.'}</p>
              <Notes notes={rev.notes} />
            </div>
          ))}
        </Section>
      )}
      {!!laborTasks?.length && (
        <Section title="Installation labor" value={count(laborTasks.length, 'task')}>
          {laborTasks.map((item, i) => (
            <div className="est-row" key={i}>
              <div className="row-between">
                <strong>{item.task}</strong>
                <span>{hours(item.hours)} added</span>
              </div>
              {item.credit > 0 && <p>{hours(item.credit)} already included in equipment labor</p>}
              <p className="muted">{item.basis}</p>
            </div>
          ))}
        </Section>
      )}
    </>
  );
}

const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
const referenceLabels = { 'whole-home': 'Whole-home', 'new-construction': 'New construction', wiring: 'Wiring' };

function LaborComparison({ mix }: { mix: NonNullable<EstimateReport['laborMix']> }) {
  const { equipmentRatio, laborShare, reference } = mix;
  return (
    <div className="est-row">
      <Table layout="comparison" density="numbers" className="mb-3">
        <caption>Labor mix</caption>
        <thead>
          <tr>
            <th scope="col">Labor as a share of</th>
            {reference && <th scope="col">{referenceLabels[reference]} reference</th>}
            <th scope="col">This estimate</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Equipment</th>
            {reference && <td>50%</td>}
            <td>{percent.format(equipmentRatio)}</td>
          </tr>
          <tr>
            <th scope="row">Equipment + labor</th>
            {reference && <td>33.3%</td>}
            <td>{percent.format(laborShare)}</td>
          </tr>
        </tbody>
      </Table>
      <p className="muted">
        Excludes fees and tax.
        {reference && ' The reference does not change pricing.'}
        {reference && equipmentRatio < 0.5 && ' Check the scope for missing labor.'}
      </p>
    </div>
  );
}

function Report({ report: r }: { report: EstimateReport }) {
  const { benchmark, engineering: eng, history } = r;
  const gaps = r.gaps ?? [];
  const critical = [...new Set([
    ...(r.completeness?.blockers ?? []),
    ...gaps.filter(gap => gap.critical).map(gap => gap.question),
    ...eng.findings.filter(note => note.startsWith('Critical')),
  ])];
  const issues = [...new Set([...critical, ...(r.completeness?.priorities ?? []), ...gaps.map(gap => gap.question), ...r.questions, ...r.checks])];
  const ready = !r.pendingProducts?.length && !!r.items.length && eng.status === 'completed' && !!eng.sources?.length && !critical.length;
  return (
    <div className="est-report">
      {(!!critical.length || !r.items.length) && (
        <Banner kind="danger" title="Incomplete estimate">
          {critical.length ? 'Resolve ' + count(critical.length, 'critical issue') + ' before presenting this price.' : 'No equipment was priced.'}
        </Banner>
      )}
      <dl className="est-metrics">
        <div><dt>{critical.length || r.pendingProducts?.length || !r.items.length ? 'Priced so far' : 'Estimate'}</dt><dd>{formatCents(r.totalCents)}</dd></div>
        <div><dt>Labor</dt><dd>{hours(r.hours)}</dd></div>
        <div><dt>Similar proposals</dt><dd>{history.matches.length}</dd></div>
        <div><dt>Review items</dt><dd>{issues.length}</dd></div>
      </dl>
      <p className="small"><strong>{r.customer || 'Customer unconfirmed'}</strong> · {r.matchReason} {r.recordedAt && '· ' + when(r.recordedAt)}</p>
      <Comparison report={r} />
      {benchmark && (
        <Section title={'Compared with ' + benchmark.number} value={signed(r.totalCents - benchmark.totalCents, formatCents)}>
          <p>Original estimate {formatCents(benchmark.totalCents)} · {hours(benchmark.hours)} of labor</p>
          <p>Labor difference {signed(Math.round((r.hours - benchmark.hours) * 1000) / 1000, hours)}</p>
          <Notes notes={benchmark.differences} />
        </Section>
      )}
      {!!r.completeness?.wiring.provisionalRuns && (
        <Banner kind="warn" title="Provisional wiring allowance">
          {count(r.completeness.wiring.provisionalRuns, 'run')} estimated from the design.
          {' '}Total wiring labor includes {hours(r.completeness.wiring.crewHours)} across all routes.
          Confirm existing cables, access and who will pull each run before presenting.
        </Banner>
      )}
      <Section title="Review before presenting" value={critical.length
        ? <Badge tone="danger">{critical.length} critical</Badge> : count(issues.length, 'item')}>
        <Notes notes={issues} />
        {!issues.length && <p>No additional questions were recorded. Check the scope and engineering results before sharing.</p>}
      </Section>
      {!!r.completeness?.options.length && <Section title="Options excluded from pricing" value={count(r.completeness.options.length, 'option')}><Notes notes={r.completeness.options} /></Section>}
      {!!r.standards?.applications.length && (
        <Section title="Design standards" value={count(r.standards.applications.length, 'topic')}>
          <p className="muted">Guidance used for this draft · Edition {r.standards.edition}. Check the priced lines and evidence to confirm what’s included.</p>
          {!!r.standards.preferences?.length && (
            <div><strong>Approved preferences</strong><Notes notes={r.standards.preferences} /></div>
          )}
          {r.standards.applications.map(({ topic, rule }) => (
            <div key={topic}><strong>{topic}</strong><p>{rule}</p></div>
          ))}
        </Section>
      )}
      <Corrections report={r} />
      <Section title="Scope and assumptions" value={r.title}>
        <p>{r.summary}</p>
        <p className="prewrap">{r.scope}</p>
        <Notes notes={r.assumptions} />
      </Section>
      <Section title="Pricing and evidence" value={count(r.items.length, 'line')}>
        <dl className="est-pricing">
          <div><dt>Equipment</dt><dd>{formatCents(r.equipmentCents)}</dd></div>
          <div><dt>Labor at {formatCents(r.rateCents)}/h</dt><dd>{formatCents(r.laborCents)}</dd></div>
          <div><dt>Fees</dt><dd>{formatCents(r.feesCents)}</dd></div>
          <div><dt>Estimated tax ({r.taxPercent}%)</dt><dd>{formatCents(r.taxCents)}</dd></div>
        </dl>
        {r.laborMix && <LaborComparison mix={r.laborMix} />}
        {r.items.map((item, i) => (
          <div className="est-row" key={i}>
            <div className="row-between">
              <strong>{item.quantity} × {item.name}</strong>
              <span>{formatCents(item.equipmentCents)} · {hours(item.hours)}</span>
            </div>
            <div className="muted">{[item.room, item.sku].filter(Boolean).join(' · ')}</div>
            {item.evidence && <blockquote>{item.evidence}</blockquote>}
          </div>
        ))}
      </Section>
      <History history={history} />
      <Section title="Engineering" value={<Badge tone={ready ? 'info' : 'signal'}>
        {eng.status === 'completed' && !eng.sources?.length ? 'No cited sources' : eng.status.charAt(0).toUpperCase() + eng.status.slice(1).replaceAll('_', ' ')}
      </Badge>}>
        <p>{eng.searches ? eng.searches === 1 ? '1 web search.' : eng.searches + ' web searches.' : 'No web searches recorded.'} Verify fit and compatibility before relying on this design.</p>
        <Notes notes={eng.findings} />
        {eng.sources?.filter(s => /^https:\/\//i.test(s.url)).map((s, i) => (
          <a key={i} href={s.url} target="_blank" rel="noopener noreferrer">{s.title || s.url}</a>
        ))}
      </Section>
    </div>
  );
}

function History({ history: h }: { history: EstimateHistory }) {
  return (
    <Section title="Historical comparison" value={h.matches.length + ' of ' + h.eligible + ' eligible'}>
      {h.crewVariance && (
        <div>
          <strong>Timeclock versus quoted crew hours</strong>
          <p>Median {percent.format(h.crewVariance.medianRatio)} of quoted hours across {h.crewVariance.samples} similar completed jobs
            {' '}(range {percent.format(h.crewVariance.lowRatio)}–{percent.format(h.crewVariance.highRatio)}).
            Only jobs without recorded changes, service calls or field issues are included. Pricing stays unchanged.</p>
        </div>
      )}
      <Notes notes={h.notes} />
      {h.adjustments.map(a => (
        <div key={a.key}>
          <strong>{a.sku} · {hours(a.from)} → {hours(a.to)} per unit</strong>
          <p>{a.reason}</p>
        </div>
      ))}
      {!!h.benchmarks?.length && (
        <div>
          <strong>Past labor per unit</strong>
          {h.benchmarks.map(b => (
            <p key={b.key}>{b.sku} · Median {hours(b.median)} · Range {hours(b.low)}–{hours(b.high)} · {count(b.samples, 'sample')}</p>
          ))}
        </div>
      )}
      {!!h.accessories.length && (
        <p><strong>Accessories on similar proposals</strong> · {h.accessories.map(a => a.sku + ' (' + a.count + ')').join(', ')}</p>
      )}
      {h.matches.length ? (
        <p className="muted">Crew time counts overlapping on-site visits once, before breaks. Person-hours add each technician’s time after breaks. A dash means the data is unavailable or restricted.</p>
      ) : <p>No comparable proposals found.</p>}
      {h.matches.map(m => (
        <div className="est-row" key={m.quoteId}>
          <div className="row">
            <Link to={'/quotes/' + encodeURIComponent(m.quoteId)}>{m.number}</Link>
            <span>{m.score}% match</span>
          </div>
          <dl className="est-metrics">
            <div><dt>Estimated labor</dt><dd>{hours(m.hours)}</dd></div>
            <div><dt>Elapsed crew time</dt><dd>{m.elapsedCrewHours == null ? '—' : hours(m.elapsedCrewHours)}</dd></div>
            <div><dt>Person-hours</dt><dd>{m.actualHours == null ? '—' : hours(m.actualHours)}</dd></div>
            <div><dt>Purchases</dt><dd>{m.purchasedCents == null ? '—' : formatCents(m.purchasedCents)}</dd></div>
            <div><dt>Margin</dt><dd>{m.marginPercent == null ? '—' : m.marginPercent.toFixed(1) + '%'}</dd></div>
          </dl>
          <p>Change orders {m.changeOrders ?? '—'} · Service calls {m.serviceCalls ?? '—'} · Field issues {m.fieldIssues ?? '—'}</p>
        </div>
      ))}
    </Section>
  );
}

function Usage({ run }: { run: EstimateRun }) {
  const engineering = run.report?.engineering.costCents;
  const total = run.costCents == null || engineering == null ? null : run.costCents + engineering;
  return (
    <Section title="Estimated API usage" value={total == null ? 'View details' : cost(total)}>
      {run.report?.stages?.length ? run.report.stages.map((stage, i) => (
        <div key={i}>{stage.stage} · {cost(stage.costCents)}</div>
      )) : (
        <>
          <div>Drafting · {cost(run.costCents)}</div>
          <div>Engineering · {cost(engineering ?? null)}</div>
        </>
      )}
      <p className="muted">Drafting used {run.inputTokens.toLocaleString()} input and {run.outputTokens.toLocaleString()} output tokens.</p>
      {run.report?.previous && <div className="est-row">Previous replay · {cost(run.report.previous.costCents)} (separate from this run)</div>}
    </Section>
  );
}
