import { SearchSurface } from '@/components/ui/design-surface';
import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link, useLocation } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { SuggestionMenu, SuggestionLabel, SuggestionOption, navigateSuggestions } from '@/components/ui/suggestion-menu';
import { Button } from '@/components/ui/button';
import { Search, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { SidebarMenuButton, useSidebar } from '@/components/ui/sidebar';
import { cn } from '@/lib/utils';
import { SETTINGS_ITEM, isNavActive } from './nav-model';

export function SidebarSettings() {
  const [location] = useLocation();
  const { setOpenMobile } = useSidebar();
  const { icon: Icon, label, testId, href } = SETTINGS_ITEM;
  const active = isNavActive(SETTINGS_ITEM, location);
  return (
    <Link
      href={href}
      aria-label={label}
      title="OS settings"
      aria-current={active ? 'page' : undefined}
      data-testid={testId}
      onClick={() => setOpenMobile(false)}
      className={cn('flex size-11 shrink-0 items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-brand md:size-8',
        active ? 'bg-brand-soft text-brand-ink' : 'text-ink-muted hover:bg-surface-sunk hover:text-ink')}
    >
      <Icon className="size-5 md:size-[18px]" aria-hidden />
    </Link>
  );
}

// The phone panel unmounts when closed. Keep the shortcut in the shell and focus after the
// field mounts, in the original key gesture. A normal swipe or menu tap leaves the keyboard down.
function focusSearch() {
  document.getElementById('global-search-input')?.focus({ preventScroll: true });
}

export function SearchShortcut() {
  const { isMobile, open, setOpenMobile, setOpen } = useSidebar();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"]'))) return;
      if (document.querySelector('[data-covers-bar]:not([data-apps-panel-scrim]), [aria-modal="true"]:not([data-apps-panel-root] > *)')) return;
      e.preventDefault();
      if (isMobile) {
        flushSync(() => setOpenMobile(true));
        document.getElementById('button-crm-search')?.click();
        return;
      }
      if (!open) flushSync(() => setOpen(true));
      focusSearch();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isMobile, open, setOpen, setOpenMobile]);
  return null;
}

export function SidebarSearch() {
  const { isMobile, open, setOpen } = useSidebar();
  if (isMobile || open) return <SearchField />;
  return (
    <SidebarMenuButton
      aria-label="Search ProTech OS" tooltip="Search ProTech OS" data-testid="button-sidebar-search"
      onClick={() => {
        flushSync(() => setOpen(true));
        focusSearch();
      }}
    >
      <Search />
    </SidebarMenuButton>
  );
}

interface SearchGroup { type: string; label: string; items: Array<{ id: string; title: string; subtitle: string | null; url: string }> }

// Federated search (TOD-040..TOD-043) only returns results for modules the person can open.
function SearchField() {
  const { isMobile, setOpenMobile } = useSidebar();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [, navigate] = useLocation();
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 200);
    return () => clearTimeout(t);
  }, [q]);
  const { data, isFetching, isError } = useQuery<{ groups: SearchGroup[] }>({
    queryKey: [`/api/search?q=${encodeURIComponent(debounced)}`],
    enabled: debounced.length >= 2,
  });
  const showResults = open && q.trim().length >= 2;
  const groups = showResults && debounced === q.trim() ? data?.groups ?? [] : [];
  const flat = groups.flatMap((g) => g.items.map((i) => ({ ...i, type: g.type })));
  const searching = isFetching || debounced !== q.trim();
  // A new result list starts on its first result; a pointer resting where the list opens does not pick one.
  useEffect(() => setActive(0), [debounced, data]);
  const go = (url: string) => {
    setOpen(false);
    setQ('');
    if (isMobile) setOpenMobile(false);
    navigate(url);
  };
  const hit = flat[active];
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      (e.target as HTMLInputElement).blur();
      return;
    }
    if (e.key === 'Tab') setOpen(false);
    navigateSuggestions(e, active, flat.length, setActive, index => go(flat[index].url));
  };
  const activeId = hit ? `search-hit-${hit.type}-${hit.id}` : undefined;
  let index = -1;
  const field = (
    <div className="min-w-0 flex-1">
      <SearchSurface sidebar>
        <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 z-10 size-icon -translate-y-1/2 text-ink-muted" />
        <Input
          id="global-search-input" type="search" value={q}
          onChange={e => { setQ(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder="Search ProTech OS" leadingIconInset trailingIconInset
          className="peer [&::-webkit-search-cancel-button]:hidden"
          aria-label="Search ProTech OS" aria-keyshortcuts="/" role="combobox" aria-autocomplete="list"
          aria-expanded={showResults} aria-controls={showResults ? 'global-search-results' : undefined}
          aria-activedescendant={activeId} data-testid="input-search"
        />
        {q ? (
          <Button type="button" variant="ghost" size="icon" aria-label="Clear search"
            className="absolute right-0 top-1/2 z-10 -translate-y-1/2"
            onClick={() => { setQ(''); setActive(0); focusSearch(); }}>
            <X aria-hidden />
          </Button>
        ) : (
          <kbd aria-hidden className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 text-xs text-ink-muted md:[@media(pointer:fine)]:block peer-focus:invisible">/</kbd>
        )}
      </SearchSurface>
      <span role="status" className="sr-only">{showResults && !searching ? (isError ? 'Search unavailable' : flat.length + ' search results') : ''}</span>
    </div>
  );
  return (
    <SuggestionMenu anchor={field} open={showResults} onDismiss={() => setOpen(false)}
      id="global-search-results" label="Search results" activeId={activeId} testId="search-results">
      {!groups.length ? (
        <SuggestionLabel>{searching ? 'Searching…' : isError ? 'Search unavailable. Try again.' : 'No matches. Try a client, project or file name.'}</SuggestionLabel>
      ) : groups.map(g => (
        <div key={g.type} role="group" aria-label={g.label} data-testid={`search-group-${g.type}`}>
          <SuggestionLabel>{g.label}</SuggestionLabel>
          {g.items.map(r => {
            const i = ++index;
            return (
              <SuggestionOption
                key={`${g.type}-${r.id}`} id={`search-hit-${g.type}-${r.id}`}
                active={i === active} detail={r.subtitle} onClick={() => go(r.url)}
                onMouseMove={() => { if (i !== active) setActive(i); }}
                data-testid={`search-result-${g.type}-${r.id}`}>
                {r.title}
              </SuggestionOption>
            );
          })}
        </div>
      ))}
    </SuggestionMenu>
  );
}
