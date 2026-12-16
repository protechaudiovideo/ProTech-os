// On a Proposals project (plan 5.9): "Created in ProTech OS", the job and equipment list acceptance made, and the
// payment milestones the invoicing tracker uses. Older projects get a button to make their job.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { formatCents } from '@shared/proposals/money';
import { Banner, Button } from '../ui';
import { errorMessage } from '../../lib/api';
import { osFetch, type HandoffView } from '../../lib/osApi';
import './protech-os.css';

export function ProjectHandoff({ projectId }: { projectId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['os-handoff', projectId], queryFn: () => osFetch<{ handoff: HandoffView | null }>(`/projects/${encodeURIComponent(projectId)}/handoff`) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const h = q.data?.handoff ?? null;
  const make = async () => {
    setBusy(true);
    setError(null);
    try {
      await osFetch(`/projects/${encodeURIComponent(projectId)}/handoff`, { body: {} });
      await qc.invalidateQueries({ queryKey: ['os-handoff', projectId] });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  if (q.isLoading) return null;
  return (
    <section className="card card-pad stack" aria-labelledby="handoff-h" data-testid="card-project-handoff">
      <div className="row-between">
        <h2 className="qe-h2" id="handoff-h">Job and milestones</h2>
        <span className="os-badge">Created in ProTech OS</span>
      </div>
      {!!error && <Banner kind="danger">{errorMessage(error)}</Banner>}
      {h ? (
        <>
          <p className="small">
            {h.equipmentLines} equipment line{h.equipmentLines === 1 ? '' : 's'} on the job’s equipment list, reconciled from the accepted proposal
            {h.method === 'e_signature' ? `, signed by ${h.signerName}` : ''}.
          </p>
          <div className="row"><a className="btn btn-s" href={`/projects/${h.coreProjectId}`} data-testid="link-project-job"><ExternalLink aria-hidden /> Open the job</a></div>
          <table className="os-milestones">
            <tbody>
              {h.milestones.map((m) => (
                <tr key={m.key}><td><strong>{m.label}</strong> <span className="muted">{m.percent}%</span><div className="xs muted">{m.due}</div></td><td className="r">{formatCents(m.amountCents)}</td></tr>
              ))}
            </tbody>
          </table>
        </>
      ) : (
        <div className="stack">
          <p className="small muted">This project was made before ProTech OS created jobs from proposals.</p>
          <div><Button pending={busy} onClick={() => void make()} data-testid="button-create-job">Create the job and equipment list</Button></div>
        </div>
      )}
    </section>
  );
}
