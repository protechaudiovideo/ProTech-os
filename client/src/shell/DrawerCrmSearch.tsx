import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchSurface } from '@/components/ui/design-surface';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Search } from 'lucide-react';
import { Link } from 'wouter';
import type { CustomerRow, Paged } from '@/pages/crm/common';

export function DrawerCrmSearch({ onPick }: { onPick: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const [query, setQuery] = useState('');
  const term = value.trim();
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(term), 200);
    return () => window.clearTimeout(timer);
  }, [term]);

  const ready = term.length >= 2 && term === query;
  const { data, isPending, isError, refetch } = useQuery<Paged<CustomerRow>>({
    queryKey: [`/api/crm/customers?active=all&q=${encodeURIComponent(query)}`],
    enabled: ready,
  });
  const items = ready ? data?.items ?? [] : [];
  const status = !term ? 'Find a client by name, contact, phone or address.'
    : term.length < 2 ? 'Enter at least two characters.'
    : !ready || isPending ? 'Searching…'
    : isError ? 'Couldn’t load clients.'
    : !items.length ? 'No clients found.'
    : data && data.total > items.length ? `Showing ${items.length} of ${data.total} clients. Refine your search for more precise results.`
    : '';

  return (
    <>
      <button
        type="button"
        id="button-crm-search"
        data-testid="button-crm-search"
        aria-label="Search CRM"
        aria-haspopup="dialog"
        className="flex size-11 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-surface-sunk hover:text-ink focus-visible:outline-2 focus-visible:outline-brand"
        onClick={() => {
          dialog.current?.showModal();
          // Focus synchronously in the tap gesture so iOS brings up the keyboard.
          input.current?.focus({ preventScroll: true });
        }}
      >
        <Search aria-hidden className="size-5" />
      </button>
      {createPortal(
        <dialog
          ref={dialog}
          data-crm-search=""
          aria-label="Search CRM"
          className="fixed inset-x-0 bottom-auto mx-auto my-0 w-[calc(100%-1.5rem)] max-w-md overflow-hidden rounded-3xl border border-line bg-surface text-ink shadow-sheet backdrop:bg-black/55 backdrop:backdrop-blur-sm"
          style={{
            top: 'calc(var(--vv-top, 0px) + var(--control-top) + 16px)',
            maxHeight: 'calc(var(--vv-height, 100dvh) - var(--control-top) - env(safe-area-inset-bottom) - 32px)',
          }}
          onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close(); }}
          onKeyDown={e => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              e.currentTarget.close();
            }
          }}
          onClose={() => { setValue(''); setQuery(''); }}
        >
          <div className="flex max-h-[inherit] flex-col px-4 pb-3 pt-1">
            <div className="mb-1 flex shrink-0 items-center justify-between">
              <h2 className="text-base font-semibold">Search CRM</h2>
              <Button type="button" variant="link" size="inline" onClick={() => dialog.current?.close()}>Cancel</Button>
            </div>
            <SearchSurface variant="crm" className="mb-2 flex h-11 shrink-0 items-center gap-2 px-3">
              <Search aria-hidden className="size-4 shrink-0 text-ink-muted" />
              <Input variant="embedded"
                ref={input}
                type="search"
                aria-label="Search clients"
                placeholder="Search clients"
                data-testid="input-crm-search"
                className="h-full flex-1 outline-none! placeholder:text-ink-muted"
                autoComplete="off"
                spellCheck={false}
                maxLength={100}
                value={value}
                onChange={e => setValue(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    dialog.current?.querySelector('a')?.focus();
                  }
                }}
              />
            </SearchSurface>
            <div className="min-h-0 overflow-y-auto overscroll-contain">
              <p role="status" className="px-1 py-2 text-sm text-ink-muted empty:hidden">{status}</p>
              {ready && isError && <Button type="button" variant="link" size="inline" onClick={() => refetch()}>Try again</Button>}
              <ul className="divide-y divide-line">
                {items.map(client => (
                  <li key={client.id}>
                    <Link
                      href={`/customers/${client.id}`}
                      className="flex min-h-11 items-center gap-2 px-1 py-2 focus-visible:-outline-offset-2"
                      onClick={() => { dialog.current?.close(); onPick(); }}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{client.displayName}</span>
                        <span className="block truncate text-xs text-ink-muted">
                          {[client.city, client.phone || client.mobile || client.email].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      <ChevronRight aria-hidden className="size-4 text-ink-muted" />
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </dialog>,
        document.body,
      )}
    </>
  );
}
