import { NetworkPlanner } from '@/components/network/NetworkPlanner';
// A job's racks (D-42): /rack-builder/jobs/:coreProjectId. Open from a job; "New rack" picks mount and height.
import { useEffect, useState } from 'react';
import { Link, useSearch } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { get } from '@/lib/api';
import { PageHeader } from '@/pages/main';
import { API, categoryLabel, useRackAccess, type JobPageData } from './api';
import { DeviceHeightDialog, type HeightDevice, NewRackDialog, RackNav, RackRow } from './common';

export default function JobPage({ coreProjectId }: { coreProjectId: string }) {
  const { canEdit } = useRackAccess();
  const search = useSearch();
  const [heightDevice, setHeightDevice] = useState<HeightDevice | null>(null);
  const [creating, setCreating] = useState(false);
  const { data, isLoading, error } = useQuery<JobPageData>({ queryKey: ['rb-job', coreProjectId], queryFn: () => get<JobPageData>(`${API}/jobs/${coreProjectId}`) });
  useEffect(() => {
    if (canEdit && new URLSearchParams(search).get('new') === '1') setCreating(true);
  }, [search, canEdit]);

  if (isLoading) return <p className="p-6 text-sm text-muted-foreground">Loading…</p>;
  if (error || !data) return <p className="p-6 text-sm text-muted-foreground">{(error as Error | null)?.message ?? 'Job not found.'}</p>;
  const { job, racks, equipment } = data;
  return (
    <div className="mx-auto max-w-5xl">
      <Link href="/" className="mb-2 inline-flex items-center gap-0.5 text-small font-medium text-brand"><ChevronLeft className="size-4" /> All racks</Link>
      <PageHeader title={job.name} description={[job.number, job.customerName, job.address].filter(Boolean).join(' · ')}
        actions={canEdit ? <Button size="sm" onClick={() => setCreating(true)} data-testid="button-job-new-rack"><Plus /> New rack</Button> : null} />
      <RackNav />
      <NetworkPlanner projectId={job.id} className="mb-4 flex min-h-10 items-center gap-2 rounded-xl border border-line bg-surface px-3 text-sm font-medium text-brand" />
      <h2 className="mb-1.5 px-1 text-small font-semibold text-ink-muted">Racks</h2>
      <div className="mb-5 divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-card">
        {racks.length ? <div className="divide-y divide-line">{racks.map((r) => <RackRow key={r.id} rack={r} />)}</div>
          : <p className="py-6 text-center text-small text-ink-muted">No racks on this job yet.</p>}
      </div>
      <h2 className="px-1 text-small font-semibold text-ink-muted">Rack equipment on this job</h2>
      <p className="mb-1.5 px-1 text-xs text-ink-muted">Equipment lines from the job that match a device in Rack Builder. {canEdit && racks.length > 0 && (racks.length === 1 ? <Link href={`/racks/${racks[0]!.id}`} className="text-brand underline">Open rack to place devices</Link> : 'Choose a rack above to place devices.')}</p>
      <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-card">
        {equipment.lines.length ? (
          <ul className="divide-y divide-line" data-testid="list-job-equipment">
            {equipment.lines.map((l) => (
              <li key={l.itemId} className="flex items-center justify-between gap-3 px-3.5 py-2 text-sm">
                <span className="min-w-0">
                  <span className="font-medium">{l.device!.manufacturer} {l.device!.model}</span>
                  <span className="block text-xs text-ink-muted">{categoryLabel(l.device!.category)}{l.device!.ru ? ` · ${l.device!.ru}U` : canEdit ? '' : ' · Height needed'}</span>
                </span>
                {canEdit && !l.device!.ru && <Button variant="outline" size="sm" className="ml-auto shrink-0" onClick={() => setHeightDevice(l.device)}
                  data-testid={`set-height-${l.itemId}`}>Set height</Button>}
                <span className="shrink-0 tabular-nums">× {l.qty}</span>
              </li>
            ))}
          </ul>
        ) : <p className="py-6 text-center text-small text-ink-muted">No rack equipment found on this job’s equipment list.</p>}
        {equipment.unmatched > 0 && (
          <p className="px-3.5 py-2 text-xs text-ink-muted">
            {equipment.unmatched} other {equipment.unmatched === 1 ? 'line is' : 'lines are'} not in the device list (or not rack-mounted). <Link href="/devices" className="underline">Add a device</Link> to use it in racks.
          </p>
        )}
      </div>
      {canEdit && heightDevice && <DeviceHeightDialog device={heightDevice} onClose={() => setHeightDevice(null)} />}
      {canEdit && <NewRackDialog job={job} open={creating} onOpenChange={setCreating} />}
    </div>
  );
}
