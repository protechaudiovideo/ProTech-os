// A calculator design's job, picked when saving (plan 5.11 "one calculator that saves to the job", DES-003/004).
// Before the first save the design has no record yet, so the chosen job is held here and attached right after the
// save (PUT /api/jobs/links/<module>/<id>, which lets a design's owner with calculator "edit" set it). Opening the
// calculator from a job (?job=<id>) starts with that job chosen.
import { useEffect, useState } from 'react';
import { Briefcase, Link2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { get, put } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { JobRef } from '@shared/job-links';
import { JobPicker, jobLabel } from './job-link';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The job named in the address (?job=<id>), when the calculator was opened from a job or a customer. */
export function usePresetJob(): [JobRef | null, (job: JobRef | null) => void] {
  const [job, setJob] = useState<JobRef | null>(null);
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('job');
    if (!id || !UUID.test(id)) return;
    let live = true;
    get<{ id: string; name: string; number: string | null; customerId: string | null; customerName: string | null }>(`/api/crm/projects/${id}`)
      .then((p) => live && setJob({ id: p.id, name: p.name, number: p.number, customerId: p.customerId, customerName: p.customerName }))
      .catch(() => undefined);
    return () => { live = false; };
  }, []);
  return [job, setJob];
}

/** Attaches a just-saved design to the chosen job. */
export async function attachDesignToJob(module: 'origin' | 'kgear', recordId: number | string, coreProjectId: string) {
  await put(`/api/jobs/links/${module}/${encodeURIComponent(String(recordId))}`, { coreProjectId });
}

/** "Job: <name> · <customer>" with Pick / Change / Remove, for a design that is not saved yet. */
export function PendingJobField({ value, onChange, className }: { value: JobRef | null; onChange: (job: JobRef | null) => void; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={cn('flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm', className)} data-testid="field-design-job">
      <Briefcase className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      {value ? (
        <span className="min-w-0 truncate font-medium" data-testid="text-pending-job">Job: {jobLabel(value)}</span>
      ) : (
        <span className="text-muted-foreground" data-testid="text-pending-no-job">No job yet</span>
      )}
      <Button type="button" variant="ghost" size="sm" className="h-7 px-2" onClick={() => setOpen(true)} data-testid="button-pick-design-job">
        <Link2 className="size-3.5" /> {value ? 'Change' : 'Pick job'}
      </Button>
      {value && (
        <Button type="button" variant="ghost" size="sm" className="h-7 px-2" onClick={() => onChange(null)} aria-label="No job" data-testid="button-clear-design-job">
          <X className="size-3.5" />
        </Button>
      )}
      {open && (
        <JobPicker
          current={value}
          onClose={() => setOpen(false)}
          onPick={async (_id, job) => {
            onChange(job);
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}
