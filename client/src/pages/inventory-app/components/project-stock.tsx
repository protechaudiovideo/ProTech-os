import { Link } from 'wouter';
import { Box, Boxes, Check, CheckCircle2, ChevronRight, FolderKanban, Package, Search, Undo2 } from 'lucide-react';
import type { ProjectStockLine, ReservationOverview } from '@shared/inventory/reservation-overview';
import { compareNames } from '@/components/alphabet-index';
import { StatusBadge } from '@/components/ds/status-badge';
import { Button } from '@/components/ui/button';
import { groupedRows } from '@/components/ui/collection-styles';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { Progress } from '@/components/ui/progress';
import { useProjectStaging } from '@/pages/projects-app/components/use-project-staging';
import { useShellUser } from './project-connection';
import { queryClient } from '../lib/queryClient';

export type ProjectView = 'reservations' | 'staging' | 'history';
export const jobPath = (id: string) => `~/jobs/projects/${encodeURIComponent(id)}`;
export const units = (lines: ProjectStockLine[]) => lines.reduce((n, line) => n + line.quantity, 0);

export interface StockProject {
  id: string;
  name: string;
  reserved: ProjectStockLine[];
  review: ProjectStockLine[];
  staged: ProjectStockLine[];
  rooms?: NonNullable<ReservationOverview['roomStock']>[number];
}

export function quantities(job: StockProject) {
  const reserved = units(job.reserved) + (job.rooms?.reserved ?? 0);
  const moved = units(job.staged) + (job.rooms?.pulled ?? 0);
  return { reserved, moved, complete: !reserved && !job.review.length };
}

export function stockProjects(data: ReservationOverview): StockProject[] {
  if (!data.connected) return [];
  const jobs = new Map<string, StockProject>();
  function getProject(row: { projectId: string; projectName: string }) {
    let job = jobs.get(row.projectId);
    if (!job) {
      job = { id: row.projectId, name: row.projectName, reserved: [], review: [], staged: [] };
      jobs.set(job.id, job);
    }
    return job;
  }
  // A pre-upgrade overview has no verified stock matches. Keep those requests read-only.
  const rows = data.stockLines ?? data.pending.map((line): ProjectStockLine => ({
    ...line, status: 'review', room: null, sku: null, reason: 'Check the stock match in Projects.',
    inventoryItemId: null, locationName: null, onHand: null, available: null,
    inBinReady: null, pickupLocation1: null, updatedAt: null, canStage: false, canUndo: false, stagedAt: null,
  }));
  for (const line of rows) getProject(line)[line.status].push(line);
  // A room allocation can be the last hold on an otherwise staged project.
  for (const room of data.roomStock ?? []) getProject(room).rooms = room;
  return [...jobs.values()].sort((a, b) => compareNames(a.name, b.name));
}

export function stockSummary(data: ReservationOverview) {
  const jobs = stockProjects(data);
  const rooms = data.roomStock ?? [];
  const reserved = data.folders.reduce((n, f) => n + f.unitCount, 0) +
    rooms.reduce((n, r) => n + r.reserved, 0) + units(jobs.flatMap(j => j.reserved));
  const checks = jobs.reduce((n, j) => n + j.review.length, 0);
  const staged = units(jobs.flatMap(j => j.staged));
  const custody = rooms.reduce((n, r) => n + r.pulled, 0);
  return [
    reserved && reserved + ' reserved', checks && checks + ' to check',
    staged && staged + ' staged', custody && custody + ' in custody',
  ].filter(Boolean).join(' · ');
}

function stageSnapshot(line: ProjectStockLine) {
  // Only the server's verified Inventory lines can be staged. Keep the version
  // the person actually saw for the Projects API's compare-and-set check.
  return {
    id: line.projectItemId, itemName: line.itemName, inBinReady: line.inBinReady,
    pickupLocation1: line.pickupLocation1, updatedAt: line.updatedAt,
    lastUpdatedStatus1: 'Inventory', whoSuppliesItem: null,
  };
}

async function refreshStock() {
  await queryClient.invalidateQueries({
    predicate: q => typeof q.queryKey[0] === 'string' && (
      q.queryKey[0].endsWith('/page-data') ||
      ['/api/reservation-overview', '/api/inventory/staging', '/api/items/search', '/api/stats', '/api/locations']
        .includes(q.queryKey[0])
    ),
  });
}

export function ProjectStockDetail({ job, view, stagingHref, keepSelection }: {
  job: StockProject;
  view: ProjectView;
  stagingHref: string;
  keepSelection: () => void;
}) {
  const user = useShellUser();
  const canEdit = user?.kind !== 'device' && (user?.access.projects === 'manage' || user?.access.projects === 'edit');
  const staging = useProjectStaging(job.id, () => {}, refreshStock);
  const { reserved, moved, complete } = quantities(job);
  const firstReady = job.reserved.find(line => line.canStage);
  const sections = [
    { rows: job.reserved, title: view === 'reservations' ? 'Reserved' : 'To stage', Icon: Package },
    { rows: job.review, title: view === 'staging' ? 'Stock checks' : 'Requested items', Icon: Box },
    { rows: job.staged, title: 'Staged', Icon: CheckCircle2 },
  ];
  return (
    <LayoutStack space="section" data-testid="project-stock-detail">
      <LayoutStack space="tight">
        <LayoutRow className="justify-between">
          <h2 className="min-w-0 flex-1 text-title">{job.name}</h2>
          {job.review.length > 0 ? <StatusBadge tone="warn" dot={false}>Needs review</StatusBadge>
            : complete && <StatusBadge tone="ok" dot={false}>{job.rooms ? 'Complete' : 'Staged'}</StatusBadge>}
        </LayoutRow>
        <p className="text-small text-ink-muted">
          {complete ? job.rooms ? 'No inventory holds remain for this project.' : 'All inventory items have been staged.'
            : job.review.length ? 'Verify the model and quantity before correcting the item or barcode.'
              : view === 'reservations' ? 'Reserved items stay on the shelf until staged.'
                : 'Staging takes these units off the shelf and clears their reservation.'}
        </p>
      </LayoutStack>
      {reserved + moved > 0 && (
        <LayoutStack space="tight">
          <LayoutRow className="justify-between text-small tabular-nums">
            <span>{reserved} reserved</span><span className="text-ok">{moved} {job.rooms?.pulled ? 'off shelf' : 'staged'}</span>
          </LayoutRow>
          <Progress aria-label={job.rooms?.pulled ? 'Units off shelf' : 'Units staged'} value={100 * moved / (reserved + moved)} />
        </LayoutStack>
      )}
      {job.rooms && (
        <div className={groupedRows}>
          <Button asChild surface="directory-row">
            <Link href={'/staging?projectId=' + encodeURIComponent(job.id)}>
              <Boxes className="size-icon shrink-0 text-brand-ink" />
              <span className="min-w-0 flex-1">
                <span className="block text-row">Room allocations</span>
                <span className="block text-label text-ink-muted">
                  {[job.rooms.reserved && job.rooms.reserved + ' reserved', job.rooms.pulled && job.rooms.pulled + ' in custody'].filter(Boolean).join(' · ')}
                </span>
              </span>
              <ChevronRight className="size-icon shrink-0 text-ink-muted" />
            </Link>
          </Button>
        </div>
      )}
      {sections.map(({ rows, title, Icon }) => rows.length > 0 && (
        <LayoutStack key={title} space="related">
          <LayoutRow className="justify-between">
            <h3 className="flex items-center gap-2 text-row">
              <Icon aria-hidden className="size-icon text-brand-ink" />{title}
            </h3>
            <span className="text-label text-ink-muted">{rows.length} {rows.length === 1 ? 'item' : 'items'}</span>
          </LayoutRow>
          <div className={groupedRows}>
            {rows.map(line => {
              const review = line.status === 'review';
              const meta = [line.locationName, line.room, line.sku,
                line.stagedAt && new Date(line.stagedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
              ].filter(Boolean).join(' · ');
              const counts = [line.onHand != null && line.onHand + ' on shelf', line.available != null && line.available + ' available'].filter(Boolean).join(' · ');
              const stage = line.status === 'reserved' && line.canStage && view === 'staging' && canEdit;
              const undo = line.status === 'staged' && line.canUndo && view !== 'reservations' && canEdit;
              return (
                <LayoutStack key={line.projectItemId} className="px-3 py-3 @4xl/stock:px-4" space="tight">
                  <LayoutRow wrap={false} className="justify-between text-row">
                    <span className="min-w-0">{line.itemName || 'Unnamed item'}</span>
                    <span className="shrink-0 tabular-nums">× {line.quantity}</span>
                  </LayoutRow>
                  {meta && <p className="text-label text-ink-muted">{meta}</p>}
                  {(review || line.reason || counts || stage || undo) && (
                    <LayoutRow className="justify-between">
                      <span className="min-w-0 flex-1 text-small tabular-nums text-ink-muted">
                        {counts}
                        {(line.reason || review) && <span className="block text-warn">{line.reason || 'Check stock'}</span>}
                      </span>
                      {review && <Button asChild size="sm" variant="ghost" tone="brand">
                        <Link href={'?location=all&q=' + encodeURIComponent(line.sku || line.itemName)}>
                          <Search /> Find stock
                        </Link>
                      </Button>}
                      {stage && <Button size="sm" variant={line === firstReady ? 'default' : 'secondary'}
                        aria-label={`Stage ${line.quantity} ${line.itemName}`} disabled={staging.pending}
                        onClick={() => { keepSelection(); staging.stageItems([stageSnapshot(line)]); }}>
                        <Check /> Stage {line.quantity}
                      </Button>}
                      {undo && <Button size="sm" variant="ghost" aria-label={'Undo staging ' + line.itemName}
                        disabled={staging.pending} onClick={() => {
                          keepSelection();
                          staging.undoItem(stageSnapshot(line), { inBinReady: 'No', pickupLocation1: line.pickupLocation1 });
                        }}>
                        <Undo2 /> Undo
                      </Button>}
                    </LayoutRow>
                  )}
                </LayoutStack>
              );
            })}
          </div>
        </LayoutStack>
      ))}
      <LayoutRow className="justify-between">
        <Button asChild variant="secondary" size="sm">
          <Link href={jobPath(job.id)}><FolderKanban /> Open in Projects</Link>
        </Button>
        {view === 'reservations' && !!job.reserved.length ?
          <Button asChild size="sm"><Link href={stagingHref}>View staging <ChevronRight /></Link></Button> :
          <Button asChild variant="ghost" size="sm"><Link href="?location=warehouse">Warehouse <ChevronRight /></Link></Button>}
      </LayoutRow>
      {staging.dialog}
    </LayoutStack>
  );
}
