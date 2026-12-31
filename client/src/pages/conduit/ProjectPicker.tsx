import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { SearchField } from '@/components/ui/search-field';
import { post } from '@/lib/api';

export async function conduitTool<T>(action: 'projects' | 'get' | 'save' | 'handoff', args: object) {
  const data = await post<{ result: T }>('/api/agent/tools/projects_conduit_' + action, args);
  return data.result;
}

export function ProjectPicker({ attach, onSelect, onClose }: {
  attach: boolean; onSelect: (project: string) => void; onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const projects = useQuery({
    queryKey: ['conduit-projects', query.trim()],
    queryFn: () => conduitTool<{ projects: { id: string; name: string }[] }>('projects', { query: query.trim() }),
    retry: false,
  });
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent closeFirst inset="compact" className="flex flex-col gap-3">
      <DialogHeader>
        <DialogTitle>Open project</DialogTitle>
        <DialogDescription>{attach
          ? 'Bring your runs into the project as drafts. Save when ready.'
          : 'Load saved runs or choose devices by floor and room.'}</DialogDescription>
      </DialogHeader>
      <SearchField label="Search projects" value={query} maxLength={255} onChange={e => setQuery(e.target.value)} />
      <div className="min-h-0 overflow-y-auto divide-y divide-line">
        {projects.isPending && <p role="status">Finding projects…</p>}
        {projects.isError && <p role="alert">{projects.error.message}</p>}
        {projects.data?.projects.length === 0 && <p>No matching projects.</p>}
        {projects.data?.projects.map(p => <div key={p.id} className="py-2">
          <Button variant="link" size="inline" className="text-left" onClick={() => onSelect(p.id)}>{p.name}</Button>
        </div>)}
      </div>
    </DialogContent>
  </Dialog>;
}
