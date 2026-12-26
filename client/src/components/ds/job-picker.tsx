import type { UseQueryResult } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { LoadError } from '@/components/load-error';
import { Button } from '@/components/ui/button';
import { rowMeta, rowTitle } from '@/components/ui/collection-styles';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

interface JobOption {
  id: string;
  name: string;
  number: string | null;
  customerName: string | null;
  address: string | null;
  status: string;
}

interface JobPickerProps<T extends JobOption> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  value: string;
  onValueChange: (value: string) => void;
  results: Pick<UseQueryResult<T[]>, 'data' | 'isLoading' | 'error' | 'refetch'>;
  onPick: (job: T) => void;
  busy?: boolean;
}

/** The caller owns job visibility, queries and actions. Return the original job unchanged. */
export function JobPicker<T extends JobOption>({
  open, onOpenChange, title, description, value, onValueChange, results, onPick, busy,
}: JobPickerProps<T>) {
  const { data: jobs = [], isLoading, error, refetch } = results;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
          <Input
            autoFocus leadingIconInset aria-label="Search jobs" placeholder="Job, number or customer"
            value={value} onChange={(e) => onValueChange(e.target.value)} data-testid="input-job-search"
          />
        </div>
        {error && !jobs.length ? (
          <LoadError label="jobs" error={error} retry={() => void refetch()} />
        ) : (
          // End at six standard two-line choices plus the list borders at default scale.
          <div className="max-h-77 overflow-y-auto rounded-surface border border-line" data-glass-off="">
            {isLoading || !jobs.length ? (
              <p role="status" className="p-4 text-small text-ink-muted">{isLoading ? 'Loading…' : 'No jobs match.'}</p>
            ) : jobs.map((job) => {
              const detail = [job.number, job.customerName, job.address].filter(Boolean).join(' · ');
              return (
                <Button
                  key={job.id} surface="choice-row" type="button" disabled={busy}
                  onClick={() => onPick(job)} data-testid={`option-job-${job.id}`}
                >
                  <span className="min-w-0 flex-1">
                    <span className={`block break-words ${rowTitle}`}>{job.name}</span>
                    {detail && <span className={`block truncate ${rowMeta}`} title={detail}>{detail}</span>}
                  </span>
                  {job.status !== 'active' && <span className={`shrink-0 ${rowMeta}`}>{job.status}</span>}
                </Button>
              );
            })}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
