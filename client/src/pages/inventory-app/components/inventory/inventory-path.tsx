import { createContext, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Folder, MoreHorizontal } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

type Part = { name: string; href?: string };

type PinnedPath = { slot: HTMLElement; host: HTMLElement; group?: string };
const ActivePath = createContext<PinnedPath | null>(null);

// Sections are ordered vertically. Read only the bounds needed to find the
// last start above the threshold, even for very long inventory lists.
function sectionAt(sections: NodeListOf<HTMLElement>, y: number): HTMLElement | undefined {
  let lo = 0, hi = sections.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sections[mid].getBoundingClientRect().top <= y) lo = mid + 1;
    else hi = mid;
  }
  return sections[lo - 1];
}

// Keep one fixed surface outside the scrolling page. Each path leaves a
// same-height slot behind, so a folder boundary can only change the label.
export function InventoryPathLayer({ enabled, content, children }: {
  enabled: boolean;
  content: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<PinnedPath | null>(null);

  useEffect(() => {
    const host = frame.current;
    const list = content.current;
    if (!enabled || !host || !list) {
      setActive(null);
      return;
    }

    let slots = list.querySelectorAll<HTMLElement>("[data-path-slot]");
    let groups: NodeListOf<HTMLElement> | undefined;
    let previous: PinnedPath | null = null;
    let raf = 0;
    const measure = () => {
      raf = 0;
      const edge = host.getBoundingClientRect();
      let slot = sectionAt(slots, edge.top);
      const folder = slot?.parentElement;
      // Bridge the gap between cards, stopping at the end of the last folder.
      if (folder && slot === slots[slots.length - 1] && folder.getBoundingClientRect().bottom <= edge.top) {
        slot = undefined;
      }
      let group: string | undefined;
      if (slot && folder) {
        if (!groups || slot !== previous?.slot) {
          groups = folder.querySelectorAll<HTMLElement>("[data-inventory-group]:not([hidden])");
        }
        const items = sectionAt(groups, edge.bottom);
        if (items && items.getBoundingClientRect().bottom > edge.bottom) {
          group = items.dataset.inventoryGroup;
        }
      }
      if (slot === previous?.slot && group === previous?.group) return;
      previous = slot ? { slot, host, group } : null;
      setActive(previous);
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    const mutations = new MutationObserver(() => {
      slots = list.querySelectorAll<HTMLElement>("[data-path-slot]");
      groups = undefined;
      schedule();
    });
    mutations.observe(list, { subtree: true, childList: true, attributeFilter: ["hidden", "data-inventory-group"] });
    const sizes = new ResizeObserver(schedule);
    sizes.observe(list);
    sizes.observe(host);
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    measure();
    return () => {
      cancelAnimationFrame(raf);
      mutations.disconnect();
      sizes.disconnect();
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [enabled, content]);

  return (
    <ActivePath.Provider value={active}>
      {children}
      {enabled && createPortal(
        <div ref={frame} className="fixed inset-x-0 top-[var(--shell-header-height)] z-10 h-10 empty:pointer-events-none md:hidden" />,
        document.body,
      )}
    </ActivePath.Provider>
  );
}

export function InventoryPath({ parts, leading, trailing, currentTestId }: {
  parts: Part[];
  leading?: ReactNode;
  trailing?: ReactNode;
  currentTestId?: string;
}) {
  const slot = useRef<HTMLDivElement>(null);
  const active = useContext(ActivePath);
  const pinned = active?.slot === slot.current ? active : null;
  const group = pinned?.group;
  if (!parts.length) return null;
  const parents = parts.slice(0, -1);
  const current = parts[parts.length - 1];
  const root = parents[0];
  const label = parts.map(part => part.name).join(" › ");
  const separator = <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;

  const path = (
    <nav data-inventory-path="" aria-label={label}
      className="flex h-10 min-w-0 items-center gap-1 border-b border-line/60 bg-background px-4 text-[13px] md:hidden">
      {leading ?? <Folder aria-hidden className="mr-1 size-4 shrink-0 text-primary" />}
      {root && <>
        {root.href ? (
          <Link href={root.href} title={root.name} className="max-w-[37%] shrink truncate py-2.5 font-medium text-brand-ink">{root.name}</Link>
        ) : <span className="max-w-[37%] truncate text-muted-foreground">{root.name}</span>}
        {separator}
      </>}
      {parents.length > 1 && <>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="lg" iconOnly="always" inset="flush" tone="brand" aria-label="Parent folders">
              <MoreHorizontal aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-w-[80vw]">
            {parents.slice(1).map((part, index) => part.href ? (
              <DropdownMenuItem key={index} asChild>
                <Link className="min-h-11 [overflow-wrap:anywhere]" href={part.href}>{part.name}</Link>
              </DropdownMenuItem>
            ) : <DropdownMenuItem key={index} disabled>{part.name}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
        {separator}
      </>}
      {current.href ? (
        <Link href={current.href} title={current.name} data-testid={currentTestId}
          className="min-w-0 truncate py-2.5 font-semibold">{current.name}</Link>
      ) : (
        <h1 aria-current="page" title={current.name} data-testid={currentTestId}
          className="min-w-0 truncate font-semibold">{current.name}</h1>
      )}
      {group && <>
        {separator}
        <span data-path-group="" title={group} className="min-w-0 truncate font-medium text-brand-ink">{group}</span>
      </>}
      <span className="flex-1" />
      {trailing}
    </nav>
  );
  return (
    <div ref={slot} data-path-slot="" className="-mx-4 h-10 md:hidden">
      {pinned ? createPortal(path, pinned.host) : path}
    </div>
  );
}
