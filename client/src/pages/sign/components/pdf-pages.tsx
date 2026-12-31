import { useEffect, useRef, useState, type ReactNode } from "react";
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

type PdfDoc = Awaited<ReturnType<typeof pdfjs.getDocument>["promise"]>;

function PdfPage({ pdf, pageNumber, width, overlay, windowed }: { windowed: boolean; pdf: PdfDoc; pageNumber: number; width: number; overlay?: (page: number) => ReactNode }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [nearby, setNearby] = useState(!windowed);
  useEffect(() => {
    if (!windowed) return;
    const canvas = canvasRef.current!;
    const observer = new IntersectionObserver(([entry]) => setNearby(entry.isIntersecting), {
      root: canvas.closest("[data-pdf-scroll]"), rootMargin: "100% 0px",
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [windowed]);
  const [ratio, setRatio] = useState(1.294);
  useEffect(() => {
    const target = canvasRef.current;
    if (!nearby && target) {
      // Release offscreen bitmaps in long, zoomed reports. Keep each page's layout.
      target.width = target.height = 0;
      return;
    }
    let cancelled = false;
    let task: { cancel: () => void; promise: Promise<unknown> } | null = null;
    pdf.getPage(pageNumber).then((page) => {
      if (cancelled || !canvasRef.current) return;
      const base = page.getViewport({ scale: 1 });
      setRatio(base.height / base.width);
      const scale = width / base.width;
      // Limit a zoomed bitmap to four megapixels, including wide drawings.
      const limit = windowed ? Math.sqrt(4_000_000 / (base.width * base.height)) / scale : 2;
      const dpr = Math.min(window.devicePixelRatio || 1, 2, limit);
      const viewport = page.getViewport({ scale: scale * dpr });
      const canvas = canvasRef.current;
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      task = page.render({ canvas, viewport } as any);
      task.promise.catch(() => undefined);
    });
    return () => { cancelled = true; task?.cancel(); };
  }, [pdf, pageNumber, width, nearby, windowed]);
  return (
    <div className="relative mx-auto bg-white shadow-[0_1px_2px_hsl(222_38%_14%/0.08),0_8px_24px_-12px_hsl(222_38%_14%/0.2)] ring-1 ring-border" style={{ width, height: width * ratio, transitionProperty: windowed ? "none" : undefined }} data-page={pageNumber}>
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
      <div className="absolute inset-0">{overlay?.(pageNumber)}</div>
      <div className="absolute -left-0 -bottom-6 text-xs text-muted-foreground">Page {pageNumber}</div>
    </div>
  );
}

export const DEFAULT_PDF_MAX_WIDTH = 860;

/** `withCredentials: false` for addresses that may redirect to a signed storage URL on another host (Files). */
export function PdfPages({ url, overlay, maxWidth = DEFAULT_PDF_MAX_WIDTH, withCredentials = true, previewZoom }: { previewZoom?: number; url: string; overlay?: (page: number) => ReactNode; maxWidth?: number; withCredentials?: boolean }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [pdf, setPdf] = useState<PdfDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.min(maxWidth, Math.floor(entry.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [maxWidth]);

  useEffect(() => {
    let cancelled = false;
    setPdf(null); setError(null);
    const task = pdfjs.getDocument({ url, withCredentials });
    task.promise.then((d) => { if (!cancelled) setPdf(d); }).catch((e: Error) => { if (!cancelled) setError(e.message || "Could not load the document."); });
    return () => { cancelled = true; task.destroy(); };
  }, [url, attempt, withCredentials]);

  return (
    <div ref={wrapRef} className="w-full">
      {error ? (
        <div className="mx-auto flex max-w-md flex-col items-center gap-3 rounded-xl border border-dashed bg-card p-10 text-center">
          <AlertTriangle className="h-6 w-6 text-destructive" />
          <p className="text-sm font-medium">The document preview could not be loaded.</p>
          <p className="text-xs text-muted-foreground">{error}</p>
          <Button variant="outline" size="sm" onClick={() => setAttempt((a) => a + 1)} data-testid="button-retry-pdf">Try again</Button>
        </div>
      ) : !pdf || !width ? (
        <Skeleton className="mx-auto aspect-[1/1.294] w-full max-w-[860px] rounded-none" />
      ) : (
        <div className="flex flex-col gap-12 pb-8">
          {Array.from({ length: pdf.numPages }, (_, i) => (
            <PdfPage key={i} pdf={pdf} pageNumber={i + 1} windowed={previewZoom != null} width={width * (previewZoom ?? 100) / 100} overlay={overlay} />
          ))}
        </div>
      )}
    </div>
  );
}
