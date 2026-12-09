import { Link } from 'wouter';
import { ChevronRight, FileInput } from 'lucide-react';
import { useListProjectProposalImports } from '@/pages/rackbuilder/api';
import { Tag } from '@/pages/rackbuilder/components/projects/bits';

/** Proposal import history and the persistent unplaced tray entry point for a project. */
export function ProposalImportsSection({ projectId }: { projectId: string }) {
  const q = useListProjectProposalImports(projectId);
  const list = q.data ?? [];
  if (q.isLoading) return <div className="mt-6 h-14 rounded-lg skeleton-shimmer" />;
  if (q.isError) return <p className="mt-6 text-[12px] text-muted-foreground">Proposal imports did not load. <button className="underline" onClick={() => q.refetch()} data-testid="button-retry-imports">Retry</button></p>;
  if (!list.length) return null;
  return (
    <section className="mt-6" data-testid="section-proposal-imports">
      <h2 className="text-[11px] uppercase tracking-[0.14em] font-semibold text-muted-foreground mb-2">Proposal imports</h2>
      <div className="list-surface border overflow-hidden divide-y">
        {list.map((imp) => (
          <Link key={imp.id} href={`/imports/${imp.id}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-muted/60" data-testid={`link-import-${imp.id}`}>
            <FileInput className="h-4 w-4 text-muted-foreground shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="text-[13px] font-medium block truncate">{imp.doc?.rack.name ?? 'Not generated yet'}</span>
              <span className="text-[11.5px] text-muted-foreground">{imp.rows.length} rows · {imp.rows.filter((r) => r.deviceId).length} matched</span>
            </span>
            {imp.rackId ? <Tag tone="ok">Rack saved</Tag> : <Tag tone="primary">In review</Tag>}
            {imp.unplaced.length > 0 && <Tag tone="warn">{imp.unplaced.length} unplaced</Tag>}
            <ChevronRight className="h-4 w-4 text-muted-foreground" />
          </Link>
        ))}
      </div>
    </section>
  );
}
