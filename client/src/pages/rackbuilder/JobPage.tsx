// A job's racks (D-42): /rack-builder/jobs/:coreProjectId. Open from a job; "New rack" picks a size chip.
import { useEffect, useState } from 'react';
import { Link, useSearch } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { get } from '@/lib/api';
import { PageHeader } from '@/pages/main';
import { API, categoryLabel, useRackAccess, type JobPageData } from './api';
import { NewRackDialog, RackNav, RackRow } from './common';

export default function JobPage({ coreProjectId }: { coreProjectId: string }) {
  const { canEdit } = useRackAccess();
  const search = useSearch();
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
      <Link href="/" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ChevronLeft className="size-4" /> All racks</Link>
      <PageHeader title={job.name} description={[job.number, job.customerName, job.address].filter(Boolean).join(' · ')}
        actions={canEdit ? <Button onClick={() => setCreating(true)} data-testid="button-job-new-rack"><Plus /> New rack</Button> : null} />
      <RackNav />
      <h2 className="mb-2 text-base font-semibold">Racks</h2>
      <Card className="mb-6">
        {racks.length ? <div className="divide-y">{racks.map((r) => <RackRow key={r.id} rack={r} />)}</div>
          : <CardContent className="py-8 text-center text-sm text-muted-foreground">No racks on this job yet.</CardContent>}
      </Card>
      <h2 className="mb-1 text-base font-semibold">Rack equipment on this job</h2>
      <p className="mb-2 text-sm text-muted-foreground">Equipment lines from the job that match a device in Rack Builder. Use “Add all” in the rack to place them.</p>
      <Card>
        {equipment.lines.length ? (
          <ul className="divide-y" data-testid="list-job-equipment">
            {equipment.lines.map((l) => (
              <li key={l.itemId} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                <span className="min-w-0">
                  <span className="font-medium">{l.device!.manufacturer} {l.device!.model}</span>
                  <span className="block text-muted-foreground">{categoryLabel(l.device!.category)} · {l.device!.ru ? `${l.device!.ru}U` : 'rack units not set'}</span>
                </span>
                <span className="shrink-0 tabular-nums">× {l.qty}</span>
              </li>
            ))}
          </ul>
        ) : <CardContent className="py-6 text-center text-sm text-muted-foreground">No rack equipment found on this job’s equipment list.</CardContent>}
        {equipment.unmatched > 0 && (
          <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">
            {equipment.unmatched} other {equipment.unmatched === 1 ? 'line is' : 'lines are'} not in the device list (or not rack-mounted). <Link href="/devices" className="underline">Add a device</Link> to use it in racks.
          </p>
        )}
      </Card>
      {canEdit && <NewRackDialog job={job} open={creating} onOpenChange={setCreating} />}
    </div>
  );
}
