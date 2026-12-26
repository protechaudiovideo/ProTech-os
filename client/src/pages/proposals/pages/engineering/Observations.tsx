import { DisclosureSummary } from '@/components/ui/disclosure';
import { Checkbox } from '@/components/ui/checkbox';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { cautions, type Observation, type ObservationsView, type Part } from '@shared/engineering-observations';
import { Banner, Button, Input, Segmented, Select, Textarea, Loading, ErrorState } from '../../components/ui';
import { errorMessage } from '../../lib/api';
import { osFetch } from '../../lib/osApi';
import './observations.css';

const api = '/engineering/observations';
function Review({ row }: { row: Observation }) {
  const qc = useQueryClient();
  const [parts, set] = useState<Part[]>(row.parts.length ? row.parts : [{ brand: '', model: '' }]);
  const [issue, select] = useState(row.issue);
  const [evidence, record] = useState(row.evidence);
  const [fix, setFix] = useState(row.review?.fix ?? '');
  const [standard, setStandard] = useState(row.review?.standardUrl ?? '');
  const [reference, cite] = useState(row.reference || (row.sources.includes('Bench test') ? 'bench-test' : ''));
  const action = useMutation({
    mutationFn: ({ status, verified }: { status: 'confirmed' | 'retired'; verified?: boolean }) =>
      osFetch(api, {
        body: {
          id: row.id,
          revision: row.revision,
          status,
          parts: status === 'retired' ? [] : parts,
          issue,
          reference,
          evidence,
          fix,
          ...(status === 'confirmed' && standard.trim() && { standardUrl: standard.trim(), standardVerified: verified }),
        },
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['engineering'] }),
  });
  const change = (n: number, item: Part) => set((old) => old.map((p, i) => (i === n ? item : p)));
  return (
    <details className="eng-observation">
      <DisclosureSummary density="row">
        {row.parts.map((p) => p.brand + ' ' + p.model).join(' + ') || 'Identify equipment'} · {cautions[row.issue][0]}{' '}
        <span className="small muted block mt-1 font-normal">
          {row.sources.length === 1 ? row.sources[0] : row.sources.length + ' sources'} ·{' '}
          {new Date(row.at).toLocaleDateString()}
          {row.recheck ? ' · Check again' : row.status === 'confirmed' && row.review?.standardUrl && ' · Standard linked'}
        </span>
      </DisclosureSummary>
      <div className="stack">
        {row.recheck && <Banner kind="warn">The bench result or configuration changed. Review current proof or retire this check.</Banner>}
        {row.review && <p className="small">Reviewed by {row.review.owner} · {new Date(row.review.at).toLocaleDateString()}</p>}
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
            action.mutate({ status: 'confirmed', verified: new FormData(e.currentTarget).has('standard') });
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
            <Select value={issue} onChange={(e) => select(e.target.value as Observation['issue'])}>
              {Object.entries(cautions).map(([k, v]) => (
                <option key={k} value={k}>
                  {v[0]}
                </option>
              ))}
            </Select>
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
            <Textarea
              value={evidence}
              onChange={(e) => record(e.target.value)}
              minLength={20}
              maxLength={1200}
              rows={3}
              required
            />
          </label>
          <label>
            Fix or next test
            <Textarea value={fix} onChange={e => setFix(e.target.value)} maxLength={1200} rows={2}
              placeholder="Record the working configuration or what still needs proof." />
          </label>
          <label>
            Approved standard in Notion (optional)
            <Input type="url" placeholder="https://www.notion.so/…" maxLength={500} value={standard}
              onChange={e => setStandard(e.target.value)} />
          </label>
          {!!standard.trim() && <label className="row">
            <Checkbox key={standard} name="standard" required />I verified the company standard was approved in Notion.
          </label>}
          <label className="row">
            <Checkbox required />I verified this evidence applies to this equipment.
          </label>
          <div className="row eng-between">
            <Button type="submit" variant="primary" disabled={action.isPending}>
              {row.status === 'confirmed' ? 'Update check' : 'Confirm check'}
            </Button>
            {row.status !== 'retired' && (
              <Button type="button" disabled={action.isPending} onClick={() => action.mutate({ status: 'retired' })}>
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
  const status = (row: Observation) => row.recheck ? 'candidate' : row.status;
  const rows = observations.filter((r) => status(r) === filter);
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
        <DisclosureSummary density="row">Equipment lessons · {observations.filter((r) => status(r) === 'candidate').length} to review</DisclosureSummary>
        <div className="stack">
          <p className="small muted">
            Confirm the exact setup with a test or technical document. Confirming a check leaves company standards in Notion unchanged.
          </p>
          <Segmented<Observation['status']>
            label="Equipment lesson status"
            value={filter}
            onChange={select}
            options={[
              { id: 'candidate', label: 'To review' },
              { id: 'confirmed', label: 'Confirmed' },
              { id: 'retired', label: 'Retired' },
            ]}
          />
          {!rows.length && <p className="small muted">No equipment reports in this view.</p>}
          {rows.map((row) => (
            <Review row={row} key={row.revision} />
          ))}
        </div>
      </details>
    </>
  );
}
