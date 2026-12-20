import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { cautions, type Observation, type ObservationsView, type Part } from '@shared/engineering-observations';
import { Banner, Button, Input, Loading, ErrorState } from '../../components/ui';
import { errorMessage } from '../../lib/api';
import { osFetch } from '../../lib/osApi';
import './observations.css';

const api = '/engineering/observations';
function Review({ row }: { row: Observation }) {
  const qc = useQueryClient();
  const [parts, set] = useState<Part[]>(row.parts.length ? row.parts : [{ brand: '', model: '' }]);
  const [issue, select] = useState(row.issue);
  const [evidence, record] = useState(row.evidence);
  const [reference, cite] = useState(row.reference || (row.sources.includes('Bench test') ? 'bench-test' : ''));
  const action = useMutation({
    mutationFn: (status: 'confirmed' | 'retired') =>
      osFetch(api, {
        body: {
          id: row.id,
          revision: row.revision,
          status,
          parts: status === 'retired' ? [] : parts,
          issue,
          reference,
          evidence,
        },
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['engineering'] }),
  });
  const change = (n: number, item: Part) => set((old) => old.map((p, i) => (i === n ? item : p)));
  return (
    <details className="eng-observation">
      <summary>
        {row.parts.map((p) => p.brand + ' ' + p.model).join(' + ') || 'Identify equipment'} · {cautions[row.issue][0]}{' '}
        <span className="small muted">
          {row.sources.length === 1 ? row.sources[0] : row.sources.length + ' sources'} ·{' '}
          {new Date(row.at).toLocaleDateString()}
        </span>
      </summary>
      <div className="stack">
        {row.examples.map((e, i) => (
          <div key={i} className="small eng-example">
            {e}
          </div>
        ))}
        <p className="small muted">
          The notes and evidence stay here. Other jobs see the equipment and the check below.
        </p>
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            action.mutate('confirmed');
          }}
        >
          {parts.map((p, i) => (
            <div className="eng-part" key={i}>
              <label>
                Manufacturer
                <Input
                  value={p.brand}
                  required
                  maxLength={100}
                  onChange={(e) => change(i, { ...p, brand: e.target.value })}
                />
              </label>
              <label>
                Model
                <Input
                  value={p.model}
                  required
                  maxLength={100}
                  onChange={(e) => change(i, { ...p, model: e.target.value })}
                />
              </label>
              {parts.length > 1 && (
                <Button type="button" size="s" onClick={() => set(parts.filter((_, j) => i !== j))}>
                  Remove
                </Button>
              )}
            </div>
          ))}
          {parts.length < 5 && (
            <div>
              <Button type="button" size="s" onClick={() => set([...parts, { brand: '', model: '' }])}>
                Add paired equipment
              </Button>
            </div>
          )}
          <label>
            What should we check?
            <select value={issue} onChange={(e) => select(e.target.value as Observation['issue'])}>
              {Object.entries(cautions).map(([k, v]) => (
                <option key={k} value={k}>
                  {v[0]}
                </option>
              ))}
            </select>
          </label>
          <p>{cautions[issue][1]}</p>
          <label>
            Technical document URL{row.sources.includes('Bench test') ? ' or bench-test' : ''}
            <Input
              value={reference}
              onChange={(e) => cite(e.target.value)}
              placeholder="https://"
              required
              maxLength={500}
            />
          </label>
          <label>
            Supporting passage or observed result and conditions
            <textarea
              value={evidence}
              onChange={(e) => record(e.target.value)}
              minLength={20}
              maxLength={1200}
              rows={3}
              required
            />
          </label>
          <label className="row">
            <input type="checkbox" required />I verified this evidence applies to this equipment.
          </label>
          <div className="row eng-between">
            <Button type="submit" variant="primary" disabled={action.isPending}>
              {row.status === 'confirmed' ? 'Update check' : 'Confirm check'}
            </Button>
            {row.status !== 'retired' && (
              <Button type="button" disabled={action.isPending} onClick={() => action.mutate('retired')}>
                Retire
              </Button>
            )}
          </div>
          {action.isError && <Banner kind="danger">{errorMessage(action.error)}</Banner>}
        </form>
      </div>
    </details>
  );
}

export function Observations() {
  const q = useQuery({
    queryKey: ['engineering', 'observations'],
    queryFn: () => osFetch<ObservationsView>(api),
    refetchOnWindowFocus: true,
  });
  const [filter, select] = useState<Observation['status']>('candidate');
  if (q.isPending) return <Loading label="Checking equipment reports…" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const { observations, impacts } = q.data;
  const rows = observations.filter((r) => r.status === filter);
  return (
    <>
      {impacts.length > 0 && (
        <section className="card card-pad eng-source stack">
          <h2 className="eng-heading">Affected work · {impacts.length}</h2>
          {impacts.map((i) => (
            <div key={i.url} className="eng-example">
              <a className="eng-link" href={i.url}>
                {i.title} ›
              </a>{' '}
              <span className="small muted">
                {i.visit ? 'Visit ' + i.visit + ' · ' : ''}
                {i.stage}
              </span>
              {i.warnings.map((w) => (
                <p key={w} className="small">
                  {w}
                </p>
              ))}
            </div>
          ))}
        </section>
      )}
      <details className="card card-pad eng-source eng-observations">
        <summary>Equipment lessons · {observations.filter((r) => r.status === 'candidate').length} to review</summary>
        <div className="stack">
          <p className="small muted">
            Reports flag possible problems. Confirm each check against a test or a technical document before relying on
            it.
          </p>
          <div className="row eng-between">
            {(['candidate', 'confirmed', 'retired'] as const).map((k, i) => (
              <Button
                key={k}
                aria-pressed={filter === k}
                size="s"
                variant={filter === k ? 'primary' : 'default'}
                onClick={() => select(k)}
              >
                {['To review', 'Confirmed', 'Retired'][i]}
              </Button>
            ))}
          </div>
          {!rows.length && <p className="small muted">No equipment reports in this view.</p>}
          {rows.map((row) => (
            <Review row={row} key={row.revision} />
          ))}
        </div>
      </details>
    </>
  );
}
