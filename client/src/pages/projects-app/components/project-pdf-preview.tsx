import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Download, Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const PdfPages = lazy(() => import("@/pages/sign/components/pdf-pages").then(m => ({ default: m.PdfPages })));
const clamp = (z: number) => Math.min(300, Math.max(100, Math.round(z)));

type Preview = { id: string; fileName: string };

export function ProjectPdfPreview({ document, onClose }: { document: Preview | null; onClose: () => void }) {
  return (
    <Dialog open={!!document} onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent inset="none" viewport="preview" className="flex w-[calc(100%-1.5rem)] max-w-6xl flex-col gap-0 overflow-hidden">
        {document && <Viewer key={document.id} document={document} />}
      </DialogContent>
    </Dialog>
  );
}

function Viewer({ document }: { document: Preview }) {
  const url = `/api/projects/project-documents/${encodeURIComponent(document.id)}/file`;
  const viewport = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(100);
  const anchor = useRef<{ page: HTMLElement; x: number; y: number; left: number; top: number } | null>(null);

  // Anchor the same spot on the same page even when the pages have different sizes.
  function resize(value: number, point?: { x: number; y: number }) {
    const view = viewport.current;
    if (!view || clamp(value) === zoom) return;
    const bounds = view.getBoundingClientRect();
    const x = point?.x ?? bounds.left + bounds.width / 2;
    const y = point?.y ?? bounds.top + bounds.height / 2;
    const pages = Array.from(view.querySelectorAll<HTMLElement>("[data-page]"));
    const page = pages.find(el => el.getBoundingClientRect().bottom >= y) ?? pages.at(-1);
    if (!page) return;
    const box = page.getBoundingClientRect();
    anchor.current = { page, x, y, left: (x - box.left) / box.width, top: (y - box.top) / box.height };
    setZoom(clamp(value));
  }

  useLayoutEffect(() => {
    const view = viewport.current;
    const spot = anchor.current;
    if (!view || !spot) return;
    anchor.current = null;
    const rect = spot.page.getBoundingClientRect();
    view.scrollLeft += rect.left + spot.left * rect.width - spot.x;
    view.scrollTop += rect.top + spot.top * rect.height - spot.y;
  }, [zoom]);

  const pinch = useRef<{ span: number; zoom: number } | null>(null);
  useEffect(() => {
    const view = viewport.current!;
    function gesture(event: TouchEvent) {
      if (event.touches.length !== 2) { pinch.current = null; return; }
      const [a, b] = Array.from(event.touches);
      const span = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      if (!span) return;
      if (event.cancelable) event.preventDefault();
      if (!pinch.current) { pinch.current = { span, zoom }; return; }
      resize(pinch.current.zoom * span / pinch.current.span, {
        x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2,
      });
    }
    const events = ["touchstart", "touchmove", "touchend", "touchcancel"] as const;
    for (const name of events) view.addEventListener(name, gesture, { passive: false });
    return () => { for (const name of events) view.removeEventListener(name, gesture); };
  }, [zoom]);

  return <>
    <DialogHeader className="flex shrink-0 flex-row items-center gap-1 border-b py-3 pl-3 pr-12">
      <DialogTitle className="min-w-0 flex-1 truncate text-left text-control" title={document.fileName}>{document.fileName}</DialogTitle>
      <DialogDescription className="sr-only">Pinch or use the zoom buttons. Select the percentage to fit the page.</DialogDescription>
      <div role="group" aria-label="PDF zoom" className="flex shrink-0 items-center">
        <Button size="sm" variant="ghost" iconOnly="always" aria-label="Zoom out" disabled={zoom <= 100} onClick={() => resize(zoom - 25)}><Minus /></Button>
        <Button size="sm" variant="ghost" inset="compact" aria-label="Fit to width" title="Fit to width" className="tabular-nums" onClick={() => resize(100)}>
          <span aria-live="polite">{zoom}%</span>
        </Button>
        <Button size="sm" variant="ghost" iconOnly="always" aria-label="Zoom in" disabled={zoom >= 300} onClick={() => resize(zoom + 25)}><Plus /></Button>
      </div>
      <Button variant="ghost" size="sm" iconOnly="always" asChild aria-label="Download document">
        <a href={`${url}?download=1`}><Download /></a>
      </Button>
    </DialogHeader>
    <div role="region" data-pdf-scroll ref={viewport} aria-label={`PDF preview of ${document.fileName}`} tabIndex={0}
      className="min-h-0 flex-1 overflow-auto overscroll-contain bg-surface-sunk p-3"
      style={{ touchAction: "pan-x pan-y", overflowAnchor: "none" }}>
      <Suspense fallback={<p role="status" className="text-small text-ink-muted">Loading document…</p>}>
        <PdfPages url={url} previewZoom={zoom} />
      </Suspense>
    </div>
  </>;
}
