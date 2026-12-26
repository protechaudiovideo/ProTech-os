import { lazy, Suspense, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Network } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { get } from '@/lib/api';
import type { NetworkPlan, NetworkResult } from '@shared/network-types';

const Workspace = lazy(() => import('./Workspace'));
export const path = '/api/proposals/os/engineering/network-plan';
export type Snapshot = {
  plan: NetworkPlan;
  result: NetworkResult;
  prices: Record<string, number>;
  revision: string;
  canApply: boolean;
  saved: boolean;
  stale: boolean;
  drives?: { sku: string }[];
  retention?: {
    note: string;
    issue: string | null;
    requiredTB: number | null;
    capacityTB: number | null;
    sku: string | null;
  };
};
type Props = {
  proposalId?: string;
  projectId?: string;
  disabled?: boolean;
  /** Only a full-width project list row owns the entire hit surface. */
  row?: boolean;
  size?: 'default' | 'lg';
  variant?: 'outline' | 'link';
  className?: string;
};

export function NetworkPlanner({
  proposalId,
  projectId,
  disabled,
  row,
  variant = 'outline',
  size = 'default',
  className,
}: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const query = useQuery({
    queryKey: ['network-plan', proposalId, projectId],
    queryFn: () =>
      get<Snapshot>(
        path +
          (proposalId
            ? '?proposalId=' + encodeURIComponent(proposalId)
            : projectId
              ? '?projectId=' + encodeURIComponent(projectId)
              : ''),
      ),
    enabled: open,
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!busy) setOpen(v);
      }}
    >
      <DialogTrigger asChild type="button" disabled={disabled} data-testid="network-launch">
        {row ? (
          <Button surface="detail-row" type="button">
            <Network aria-hidden size={16} className="shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 text-small font-medium md:text-body">Network Planner</span>
            <ChevronRight aria-hidden size={16} className="shrink-0 text-muted-foreground" />
          </Button>
        ) : (
          <Button
            variant={variant}
            size={variant === 'link' ? 'inline' : size}
            className={className ?? 'max-[360px]:[&_svg]:hidden'}
          >
            <Network aria-hidden size={16} />
            Network Planner
          </Button>
        )}
      </DialogTrigger>
      <DialogContent
        inset="none"
        className="w-[calc(100%-1rem)] max-w-[1400px] max-h-[calc(100dvh-1rem)] gap-0"
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogTitle className="sr-only">Network Planner</DialogTitle>
        <DialogDescription className="sr-only">
          Check numbered ports, power and uplink speeds. Scenario edits stay private until applied.
        </DialogDescription>
        {open &&
          (query.isError ? (
            <p role="alert" className="p-6 pr-14 text-sm">
              {query.error.message}
            </p>
          ) : !query.data || query.isFetching ? (
            <Opening />
          ) : (
            <Suspense fallback={<Opening />}>
              <Workspace initial={query.data} proposalId={proposalId} projectId={projectId} onBusy={setBusy} />
            </Suspense>
          ))}
      </DialogContent>
    </Dialog>
  );
}
function Opening() {
  return (
    <p role="status" className="p-6 text-sm">
      Loading network…
    </p>
  );
}
