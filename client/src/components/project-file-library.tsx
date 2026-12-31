import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, Download, FileText, PanelsTopLeft, Pencil } from 'lucide-react';
import type { ProjectLibrary } from '@shared/projects/document-names';
import { DocumentRename } from '@/pages/projects-app/components/document-rename';
import { atLeast } from '@shared/modules';
import { useAuth } from '@/hooks/use-auth';
import { get } from '@/lib/api';
import { LoadError } from '@/components/load-error';
import { EmptyState } from '@/components/ds/empty-state';
import type { ModuleTab } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { groupedRows } from '@/components/ui/collection-styles';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { LayoutStack } from '@/components/ui/layout-stack';
import { NoGlass } from '@/components/ui/glass';
import { SearchField } from '@/components/ui/search-field';

const libraries = {
  'Vendor Quote': { module: 'purchasing', label: 'Vendor quotes', icon: FileText, testId: 'vendor-quotes',
    description: 'Dealer pricing is for administrators only.' },
  'Report Source': { module: 'drive', label: 'Report originals', icon: Archive, testId: 'report-originals',
    description: 'Private source files may cover several jobs. Open Reports for the crew’s copy.' },
  'Rack Design': { module: 'rackbuilder', label: 'Rack designs', icon: PanelsTopLeft, testId: 'rack-designs',
    description: 'Design files from all projects, including those without a linked job.' },
} as const;
type Entry = { id: string; fileName: string; projectName: string; createdAt: string | null };
const endpoint = '/api/projects/file-library';
const dateFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' });

// Section commands leave the open job, search and any unsaved changes in place.
export function useProjectFileLibrary(category: ProjectLibrary, jobId?: string) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLElement | null>(null);
  const { module, label, icon, testId, description } = libraries[category];
  const allowed = user && user.kind !== 'device' && atLeast(user.access.projects ?? 'none', 'view') &&
    atLeast(user.access[module] ?? 'none', 'view') && (category === 'Rack Design' || user.isAdmin);
  // The menu item unmounts before the dialog closes. Return keyboard focus
  // to the menu's persistent trigger when the user leaves the file list.
  function showFiles() {
    const opener = document.activeElement?.closest('[role="menu"]')?.getAttribute('aria-labelledby');
    trigger.current = opener ? document.getElementById(opener) : null;
    setOpen(true);
  }
  function restoreFocus(event: Event) {
    const button = trigger.current;
    if (button?.isConnected && button.getClientRects().length) {
      event.preventDefault();
      button.focus({ preventScroll: true });
    }
  }
  const more: ModuleTab[] = allowed ? [
    { label, icon, testId, href: '#' + testId, onSelect: showFiles },
  ] : [];
  const dialog = allowed && (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent closeFirst onCloseAutoFocus={restoreFocus} inset="compact" viewport="dynamic" className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>{jobId ? 'Design files for this job.' : description}</DialogDescription>
        </DialogHeader>
        <LibraryFiles category={category} jobId={jobId} />
      </DialogContent>
    </Dialog>
  );
  return { more, dialog };
}

function LibraryFiles({ category, jobId }: { category: ProjectLibrary; jobId?: string }) {
  const { user } = useAuth();
  const canRename = category !== 'Report Source' && atLeast(user?.access.projects ?? 'none', 'edit');
  const client = useQueryClient();
  const [renaming, setRenaming] = useState<Entry | null>(null);
  const [filter, setFilter] = useState('');
  const { label } = libraries[category];
  const params = new URLSearchParams({ category });
  if (jobId) params.set('jobId', jobId);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: [endpoint, category, jobId ?? null],
    queryFn: () => get<Entry[]>(endpoint + '?' + params),
    gcTime: 0, staleTime: 0, retry: false,
  });
  if (error) return <LoadError label={label.toLowerCase()} error={error} retry={() => void refetch()} />;
  if (isLoading || !data) return <p role="status" className="text-small text-ink-muted">Loading files…</p>;
  if (!data.length) return <EmptyState density="compact" title={jobId ? 'No designs for this job.' : 'No files yet.'} />;
  const query = filter.trim().toLowerCase();
  const results = data.filter(file => [file.projectName, file.fileName].some(s => s.toLowerCase().includes(query)));
  return (
    <LayoutStack>
      {data.length > 1 && (
        <NoGlass><SearchField label="Search by project or file name" value={filter} onChange={event => setFilter(event.target.value)} /></NoGlass>
      )}
      {!results.length ? <EmptyState density="compact" title="No matching files." onClearFilter={() => setFilter('')} /> :
        <div className={groupedRows}>
          {results.map(file => (
            <div key={file.id} className="flex min-w-0 items-center">
              <Button surface="detail-row" className="flex-1" asChild>
                <a href={'/api/projects/project-documents/' + encodeURIComponent(file.id) + '/file?download=1'}
                  aria-label={`Download ${file.fileName} for ${file.projectName}`}>
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    <span className="block text-row text-ink">{file.fileName}</span>
                    <span className="block text-small text-ink-muted">{file.projectName}{file.createdAt && ' · ' + dateFormat.format(new Date(file.createdAt))}</span>
                  </span>
                  <Download aria-hidden className="size-icon shrink-0 text-brand" />
                </a>
              </Button>
              {canRename && (
                <Button variant="ghost" tone="muted" size="sm" iconOnly="always" className="mr-2 shrink-0"
                  aria-label={`Rename ${file.fileName} for ${file.projectName}`} onClick={() => setRenaming(file)}>
                  <Pencil />
                </Button>
              )}
            </div>
          ))}
        </div>}
      {canRename && renaming && (
        <DocumentRename document={renaming} close={() => setRenaming(null)} saved={() => {
          setRenaming(null);
          setFilter('');
          void client.invalidateQueries({ queryKey: [endpoint, category] });
        }} />
      )}
    </LayoutStack>
  );
}
