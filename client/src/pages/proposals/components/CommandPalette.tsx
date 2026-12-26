import { useQuery } from '@tanstack/react-query';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Command, CommandInput, CommandList, CommandItem, CommandGroup } from '@/components/ui/command';
import { FilePlus2, Target, UserPlus, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { apiFetch, errorMessage } from '../lib/api';

interface SearchGroup {
  type: string;
  label: string;
  items: { id: string; title: string; subtitle: string; href: string }[];
}

const QUICK_ACTIONS = [
  { id: 'new-opportunity', title: 'New opportunity', subtitle: 'Start a lead for an existing client', href: '/opportunities?new=1', icon: Target },
  { id: 'new-proposal', title: 'New proposal', subtitle: 'Draft a proposal for an open opportunity', href: '/quotes?new=1', icon: FilePlus2 },
  { id: 'add-client', title: 'Add client', subtitle: 'Create a client record', href: '/clients?new=1', icon: UserPlus },
];

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Global search (Cmd/Ctrl+K). Searches proposals, projects, clients, opportunities and the full catalog server-side. */
export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 160);
  const search = useQuery({
    queryKey: ['search', dq],
    queryFn: ({ signal }) => apiFetch<{ groups: SearchGroup[] }>(`/api/search?q=${encodeURIComponent(dq)}`, { signal }),
    enabled: open && dq.length > 0,
    staleTime: 10_000,
  });

  useEffect(() => {
    if (!open) setQ('');
  }, [open]);

  if (!open) return null;
  const loading = dq !== q.trim() || search.isFetching;
  const groups = !q.trim()
    ? [{ type: 'quick', label: 'Quick actions', items: QUICK_ACTIONS }]
    : dq === q.trim() ? search.data?.groups ?? [] : [];

  return (
    <Dialog open onOpenChange={next => { if (!next) onClose(); }}>
      <DialogContent viewport="dynamic" inset="none" className="max-w-xl overflow-hidden" aria-describedby={undefined}>
        <DialogTitle className="sr-only">Search proposals</DialogTitle>
        <Command label="Search" shouldFilter={false}>
          <div className="flex items-center gap-2 border-b border-line py-1.5 pl-2 pr-14">
            <div className="min-w-0 flex-1">
              <CommandInput inputMode="search" value={q} onValueChange={setQ} placeholder="Search Proposals…" />
            </div>
            {loading && <Loader2 aria-label="Searching" className="size-icon animate-spin text-ink-muted" />}
          </div>
          <CommandList label="Results" aria-busy={loading}>
            {search.isError && <div className="p-3 text-sm text-ink-muted">{errorMessage(search.error)}</div>}
            {dq && !loading && search.data && !groups.some(group => group.items.length) && (
              <div className="p-4 text-sm text-ink-muted">No matches for “{dq}”.</div>
            )}
            {groups.map(group => (
              <CommandGroup key={group.type} heading={group.label}>
                {group.items.map(item => {
                  const Icon = group.type === 'quick' ? QUICK_ACTIONS.find(action => action.id === item.id)?.icon : undefined;
                  return (
                    <CommandItem
                      key={item.id}
                      value={group.type + ':' + item.id}
                      onSelect={() => { onClose(); navigate(item.href); }}
                    >
                      {Icon && <Icon aria-hidden />}
                      <div className="min-w-0 grow">
                        <div className="truncate font-semibold">{item.title}</div>
                        {item.subtitle && <div className="truncate text-xs text-ink-muted">{item.subtitle}</div>}
                      </div>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            ))}
          </CommandList>
          <div className="hidden flex-wrap gap-x-3 gap-y-1 border-t border-line px-3 py-2 text-xs text-ink-muted md:flex">
            <span><kbd>↑</kbd> <kbd>↓</kbd> to move</span>
            <span><kbd>Enter</kbd> to open</span>
            <span>Up to 30 matches. Searches the full catalog.</span>
          </div>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
