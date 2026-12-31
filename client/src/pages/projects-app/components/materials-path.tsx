import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronRight } from "lucide-react";
import { RoomIcon } from "./room-icon";

type Path = { room: string; system?: string };

// Like Inventory's folder path, this lives outside the page's overflow wrappers.
// Read only the section boundaries needed to locate the first visible items.
function atEdge(sections: NodeListOf<HTMLElement>, y: number) {
  let low = 0, high = sections.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (sections[mid].getBoundingClientRect().top <= y) low = mid + 1;
    else high = mid;
  }
  return sections[low - 1];
}

export function MaterialsPath() {
  const anchor = useRef<HTMLSpanElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [path, setPath] = useState<Path>();

  useLayoutEffect(() => {
    const list = anchor.current?.parentElement;
    const bar = frame.current;
    const header = document.querySelector<HTMLElement>("[data-shell-header]");
    if (!list || !bar || !header) return;

    let rooms = list.querySelectorAll<HTMLElement>("[data-material-room]");
    let systems = list.querySelectorAll<HTMLElement>("[data-material-system]");
    let previous: Path | undefined;
    let raf = 0;
    const measure = () => {
      raf = 0;
      const edge = bar.getBoundingClientRect();
      // Once pinned, the bar covers the next room title before that title
      // reaches the shell header. Follow the first unobscured content.
      const section = atEdge(rooms, edge.top) && atEdge(rooms, edge.bottom);
      const room = section?.dataset.materialRoom;
      const group = atEdge(systems, edge.bottom);
      const system = group && section?.contains(group) && group.dataset.state === "open" &&
        group.getBoundingClientRect().bottom > edge.bottom ? group.dataset.materialSystem : undefined;
      // Hold the room through the gap before the next room heading.
      const atEnd = section && section === rooms[rooms.length - 1] &&
        section.getBoundingClientRect().bottom <= edge.top;
      const next = room && !atEnd ? { room, system } : undefined;
      if (previous?.room === next?.room && previous?.system === next?.system) return;
      previous = next;
      setPath(next);
    };
    function schedule() {
      if (!raf) raf = requestAnimationFrame(measure);
    }
    const position = () => {
      const { left, width, bottom } = header.getBoundingClientRect();
      Object.assign(bar.style, { left: left + "px", width: width + "px", top: bottom + "px" });
      schedule();
    };
    const sizes = new ResizeObserver(position);
    sizes.observe(header);
    sizes.observe(list);
    const changes = new MutationObserver(() => {
      rooms = list.querySelectorAll<HTMLElement>("[data-material-room]");
      systems = list.querySelectorAll<HTMLElement>("[data-material-system]");
      schedule();
    });
    changes.observe(list, { subtree: true, childList: true, attributeFilter: ["data-material-room", "data-material-system", "data-state"] });
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", position);
    position();
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", position);
      sizes.disconnect();
      changes.disconnect();
      cancelAnimationFrame(raf);
    };
  }, []);

  return <>
    <span ref={anchor} hidden />
    {createPortal(
      <div ref={frame} className="fixed z-10 h-10 empty:pointer-events-none">
        {path && <div className="h-full border-b border-line/60 bg-background" data-testid="materials-path">
          <div className="mx-auto flex h-full max-w-7xl items-center gap-1 px-4 text-[13px] sm:px-6">
            <RoomIcon room={path.room} className="mr-1 size-icon shrink-0 text-brand" />
            <span title={path.room} className="min-w-0 truncate font-semibold">{path.room}</span>
            {path.system && <>
              <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <span title={path.system} className="min-w-0 truncate font-medium text-brand-ink">{path.system}</span>
            </>}
          </div>
        </div>}
      </div>, document.body)}
  </>;
}
