import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link, useLocation } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { SidebarMenuButton, useSidebar } from '@/components/ui/sidebar';
import { cn } from '@/lib/utils';
import { GlassLayer, GlassSurfaceLayer, SURFACE_STYLE, surfaceHostProps, useGlassHost } from '@/components/ui/glass';
import type { GlassOptics } from '@/components/liquid-glass/glass-layer';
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
      if (isMobile) flushSync(() => setOpenMobile(true));
      else if (!open) flushSync(() => setOpen(true));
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

/** The search pill samples its own sidebar header. */
const SEARCH_OPTICS: GlassOptics = { borderColor: '#000000', borderAlpha: 0.1, borderWidth: 0.5, dark: { tint: 0.6, borderColor: '#ffffff', borderAlpha: 0.18 } };

interface SearchGroup { type: string; label: string; items: Array<{ id: string; title: string; subtitle: string | null; url: string }> }

// Federated search (TOD-040..TOD-043) only returns results for modules the person can open.
function SearchField() {
  const pill = useGlassHost<HTMLDivElement>(true);
  const results = useGlassHost<HTMLDivElement>(true);
  const { isMobile, setOpenMobile } = useSidebar();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [, navigate] = useLocation();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 200);
    return () => clearTimeout(t);
  }, [q]);
  const { data, isFetching } = useQuery<{ groups: SearchGroup[] }>({
    queryKey: [`/api/search?q=${encodeURIComponent(debounced)}`],
    enabled: debounced.length >= 2,
  });
  useEffect(() => {
    const close = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, []);
  const showResults = open && q.trim().length >= 2;
  const [availableHeight, setAvailableHeight] = useState<number>();
  // On iOS the keyboard can cover part of the layout viewport.
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!isMobile || !viewport || !showResults) return;
    const fit = () => {
      const bottom = box.current?.getBoundingClientRect().bottom ?? 0;
      setAvailableHeight(Math.max(0, viewport.offsetTop + viewport.height - bottom - 16));
    };
    fit();
    viewport.addEventListener('resize', fit);
    viewport.addEventListener('scroll', fit);
    return () => {
      viewport.removeEventListener('resize', fit);
      viewport.removeEventListener('scroll', fit);
    };
  }, [isMobile, showResults]);
  const groups = showResults && debounced === q.trim() ? data?.groups ?? [] : [];
  const flat = groups.flatMap((g) => g.items.map((i) => ({ ...i, type: g.type })));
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
    if (!flat.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((a) => (a + 1) % flat.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a - 1 + flat.length) % flat.length); }
    else if (e.key === 'Enter' && hit) { e.preventDefault(); go(hit.url); }
  };
  const activeId = hit ? `search-hit-${hit.type}-${hit.id}` : undefined;
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);
  let index = -1;
  return (
    <div ref={box} className="relative min-w-0 flex-1">
      <div
        ref={pill.ref}
        data-glass-host={pill.on ? '' : undefined}
        className={cn('relative', pill.on && 'rounded-full border border-input bg-background/70')}
        style={pill.on ? SURFACE_STYLE : undefined}
      >
      {pill.on && <GlassLayer material="clear" tint={0.55} swell={false} pull={false} backdrop="[data-sidebar-search-area]" optics={SEARCH_OPTICS} />}
      <Search className="pointer-events-none absolute left-2.5 top-1/2 z-10 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        id="global-search-input"
        type="search"
        value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        placeholder="Search ProTech OS"
        className={cn('peer h-11 rounded-full! pl-8 pr-8 text-base [&::-webkit-search-cancel-button]:hidden md:h-9 md:text-sm', pill.on && 'border-transparent bg-transparent shadow-none')}
        aria-label="Search ProTech OS"
        aria-keyshortcuts="/"
        role="combobox"
        aria-expanded={showResults}
        aria-controls={showResults ? 'global-search-results' : undefined}
        aria-activedescendant={activeId}
        data-testid="input-search"
      />
      {q && <button type="button" aria-label="Clear search" className="absolute right-0 top-1/2 z-10 flex size-10 -translate-y-1/2 items-center justify-center rounded-full text-lg"
        onClick={() => { setQ(''); setActive(0); focusSearch(); }}>×</button>}
      {!q && <kbd aria-hidden className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 text-xs text-ink-muted md:[@media(pointer:fine)]:block peer-focus:invisible">/</kbd>}
      </div>
      <span role="status" className="sr-only">{showResults && !isFetching && debounced === q.trim() ? flat.length + ' search results' : ''}</span>
      {showResults && (
        <div
          ref={results.ref}
          id="global-search-results"
          role="listbox"
          className={cn('absolute left-0 right-0 top-[calc(100%+0.375rem)] z-30 max-h-[70dvh] overflow-y-auto overscroll-contain rounded-xl border bg-popover text-popover-foreground shadow-md', results.on && 'flex flex-col overflow-visible')}
          data-testid="search-results"
          {...surfaceHostProps(results.on, availableHeight === undefined ? undefined : { maxHeight: `min(70dvh, ${availableHeight}px)` })}
        >
          {results.on && <GlassSurfaceLayer />}
          <div className={results.on ? 'min-h-0 overflow-y-auto overscroll-contain rounded-[inherit]' : 'contents'}>
          {groups.length === 0 ? (
            <p className="px-3 py-2 text-sm text-muted-foreground">{isFetching || debounced !== q.trim() ? 'Searching…' : 'No matches. Try a client, project or file name.'}</p>
          ) : (
            groups.map((g) => (
              <div key={g.type} role="group" aria-label={g.label} data-testid={`search-group-${g.type}`}>
                <p className="border-t px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground first:border-t-0">{g.label}</p>
                {g.items.map((r) => {
                  index += 1;
                  const i = index;
                  return (
                    <button
                      key={`${g.type}-${r.id}`}
                      id={`search-hit-${g.type}-${r.id}`}
                      role="option"
                      tabIndex={-1}
                      aria-selected={i === active}
                      className={cn('flex min-h-11 w-full flex-col items-start justify-center px-3 py-1.5 text-left text-sm [overflow-wrap:anywhere]', i === active ? 'bg-accent text-accent-foreground ring-1 ring-inset ring-brand' : 'hover-elevate')}
                      onMouseMove={() => { if (i !== active) setActive(i); }}
                      onClick={() => go(r.url)}
                      data-testid={`search-result-${g.type}-${r.id}`}
                    >
                      <span className="font-medium">{r.title}</span>
                      {r.subtitle && <span className="text-xs text-muted-foreground">{r.subtitle}</span>}
                    </button>
                  );
                })}
              </div>
            ))
          )}
          </div>
        </div>
      )}
    </div>
  );
}
