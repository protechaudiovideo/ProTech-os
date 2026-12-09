import { useEffect, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { FileInput, FolderOpen, Plus, Search } from 'lucide-react';
import { useListProjects } from '@/pages/rackbuilder/api';
import { ProjectFormDialog } from '@/pages/rackbuilder/components/projects/project-form-dialog';
import { ErrorBox, SkeletonRows, StatusBadge, inputCls } from '@/pages/rackbuilder/components/projects/bits';
import { errMessage, fmtWhen } from '@/pages/rackbuilder/lib/projects/adapters';
import { cn } from '@/lib/utils';
import { useCanEdit } from '@/pages/rackbuilder/lib/auth';

export default function ProjectsPage() {
  const canEdit = useCanEdit();
  const [, setLocation] = useLocation();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [archived, setArchived] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim().slice(0, 100)), 250);
    return () => clearTimeout(t);
  }, [q]);

  const list = useListProjects({ q: debounced || undefined, archived: archived || undefined });

  return (
    <div className="max-w-6xl">
      <div className="flex flex-wrap items-end gap-3 justify-between">
        <div>
          <p className="page-eyebrow">Projects</p>
          <h1 className="page-title mt-1">Saved jobs and their racks</h1>
        </div>
        <div className="flex gap-2">
        {canEdit && <><Link href="/import" className="h-8 px-3 rounded-[8px] btn-plain text-[12.5px] font-medium inline-flex items-center gap-1.5" data-testid="link-import-proposal"><FileInput className="h-3.5 w-3.5" /> Import proposal</Link>
        <button onClick={() => setCreateOpen(true)} className="h-8 px-3 rounded-[8px] btn-primary text-[12.5px] font-medium inline-flex items-center gap-1.5" data-testid="button-new-project">
          <Plus className="h-3.5 w-3.5" /> New project
        </button></>}
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, client, address, D-Tools number" className={cn(inputCls, 'field-search h-9 pl-8')} data-testid="input-search-projects" />
        </div>
        <div className="seg text-[12.5px]" role="tablist">
          {[false, true].map((a) => (
            <button key={String(a)} role="tab" aria-selected={archived === a} onClick={() => setArchived(a)} className={cn('h-7 px-2.5 rounded', archived === a ? 'seg-on font-medium' : 'text-muted-foreground hover:text-foreground')} data-testid={`tab-archived-${a}`}>
              {a ? 'Archived' : 'Active'}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-4">
        {list.isLoading ? <SkeletonRows n={5} /> : list.isError ? (
          <ErrorBox message={`Projects could not load: ${errMessage(list.error)}`} onRetry={() => list.refetch()} />
        ) : !list.data?.length ? (
          <div className="empty-state px-6 py-12 text-center">
            <FolderOpen className="h-6 w-6 mx-auto text-muted-foreground" />
            <p className="mt-3 font-medium">{debounced ? `No ${archived ? 'archived ' : ''}projects match "${debounced}".` : archived ? 'No archived projects.' : 'No projects yet.'}</p>
            <p className="text-[13px] text-muted-foreground mt-1">Create one here, or use "Save to project" from the editor to file your browser draft.</p>
          </div>
        ) : (
          <div className="list-surface border overflow-hidden">
            <div className="hidden md:grid grid-cols-[minmax(0,2fr)_minmax(0,1.3fr)_110px_90px_60px_140px] gap-3 px-4 py-2 border-b text-[10.5px] uppercase tracking-[0.12em] text-muted-foreground font-semibold">
              <span>Project</span><span>Client / address</span><span>D-Tools</span><span>Status</span><span>Racks</span><span>Updated</span>
            </div>
            {list.data.map((p) => (
              <Link key={p.id} href={`/projects/${p.id}`} className="grid md:grid-cols-[minmax(0,2fr)_minmax(0,1.3fr)_110px_90px_60px_140px] gap-x-3 gap-y-1 px-4 py-2.5 border-b last:border-b-0 hover:bg-muted/60 items-center" data-testid={`row-project-${p.id}`}>
                <span className="min-w-0"><span className="font-medium text-[13.5px] truncate block">{p.name}</span>{p.archived && <span className="text-[10.5px] text-muted-foreground">Archived</span>}</span>
                <span className="min-w-0 text-[12.5px]"><span className="truncate block">{p.clientName}</span><span className="truncate block text-muted-foreground text-[11.5px]">{p.jobAddress}</span></span>
                <span className="font-mono text-[12px] text-muted-foreground">{p.dtoolsProjectNumber || '-'}</span>
                <span><StatusBadge status={p.status} /></span>
                <span className="font-mono tnum text-[12px]">{p.racks.length}</span>
                <span className="text-[11.5px] text-muted-foreground">{fmtWhen(p.updatedAt)}</span>
              </Link>
            ))}
          </div>
        )}
      </div>
      <ProjectFormDialog open={createOpen} onOpenChange={setCreateOpen} onSaved={(p) => setLocation(`/projects/${p.id}`)} />
    </div>
  );
}
