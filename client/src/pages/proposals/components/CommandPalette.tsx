import { useQuery } from '@tanstack/react-query';
import { portalContainer } from '../lib/portal';
import { SearchSurface } from '@/components/ui/design-surface';
import { Button, Input } from './ui';
import { menuItemClass, menuLabelClass } from '@/components/ui/kit-styles';
import { FilePlus2, Search, Target, UserPlus, Loader2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const dq = useDebounced(q.trim(), 160);
  const search = useQuery({
    queryKey: ['search', dq],
    queryFn: ({ signal }) => apiFetch<{ groups: SearchGroup[] }>(`/api/search?q=${encodeURIComponent(dq)}`, { signal }),
    enabled: open && dq.length > 0,
    staleTime: 10_000,
  });

  useEffect(() => {
    if (open) {
      restoreRef.current = document.activeElement as HTMLElement | null;
      setQ('');
      setActive(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    } else {
      restoreRef.current?.focus?.();
    }
  }, [open]);

  const flat = useMemo(() => {
    if (!dq) return QUICK_ACTIONS.map((a) => ({ ...a, group: 'Quick actions' }));
    return (search.data?.groups ?? []).flatMap((g) => g.items.map((it) => ({ ...it, group: g.label, icon: undefined })));
  }, [dq, search.data]);

  useEffect(() => setActive(0), [dq, search.data]);

  // Escape closes the palette wherever focus is: a page behind it can take focus after it opens (e.g. the Clients
  // page focusing a ?focus= row once its data loads), and the dialog's own key handler would then never see it.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  const go = (href: string) => {
    onClose();
    navigate(href);
  };
  let lastGroup = '';
  return createPortal(
    <>
      <div data-covers-bar="" className="dialog-overlay" onClick={onClose} aria-hidden />
      <div
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label="Search proposals"
        onKeyDown={(e) => {
          if (e.target !== inputRef.current && e.key !== 'Tab') return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, flat.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            const item = flat[active];
            if (item) go(item.href);
          } else if (e.key === 'Tab' && (e.shiftKey === (e.target === inputRef.current))) {
            e.preventDefault();
            if (e.shiftKey) e.currentTarget.querySelector<HTMLElement>("button")?.focus();
            else inputRef.current?.focus();
          }
        }}
      >
        <div className="palette-input">
          <SearchSurface className="flex flex-1 items-center" variant="inline">
            <span aria-hidden className="pointer-events-none absolute left-3 z-10">
              {search.isFetching ? <Loader2 className="spin" size={16} /> : <Search size={16} />}
            </span>
            <Input
              ref={inputRef}
              type="search"
              className="pl-9"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search Proposals…"
              aria-label="Search"
              role="combobox"
              aria-expanded="true"
              aria-controls="palette-list"
              aria-activedescendant={flat[active] ? `pi-${active}` : undefined}
            />
          </SearchSurface>
          <Button size="s" onClick={onClose}>Close</Button>
        </div>
        <div className="palette-results" id="palette-list" role="listbox" aria-label="Results">
          {search.isError && <div className="small muted" style={{ padding: 12 }}>{errorMessage(search.error)}</div>}
          {dq && !search.isFetching && search.data && flat.length === 0 && (
            <div className="small muted" style={{ padding: 16 }}>No matches for “{dq}”.</div>
          )}
          {flat.map((it, i) => {
            const header = it.group !== lastGroup ? it.group : null;
            lastGroup = it.group;
            const Icon = 'icon' in it ? it.icon : undefined;
            return (
              <div key={`${it.group}-${it.id}`}>
                {header && <div className={menuLabelClass}>{header}</div>}
                <div
                  id={`pi-${i}`}
                  role="option"
                  aria-selected={i === active}
                  className={menuItemClass}
                  data-highlighted={i === active ? '' : undefined}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => go(it.href)}
                >
                  {Icon && <Icon size={16} aria-hidden />}
                  <div className="min-w-0 grow">
                    <div className="truncate font-semibold">{it.title}</div>
                    {it.subtitle && <div className="truncate text-xs text-ink-muted">{it.subtitle}</div>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        <div className="palette-foot max-md:!hidden">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> to move
          </span>
          <span>
            <kbd>Enter</kbd> to open
          </span>
          <span>Shows up to 30 results; the full catalog is searched on the server.</span>
        </div>
      </div>
    </>,
    portalContainer(),
  );
}
