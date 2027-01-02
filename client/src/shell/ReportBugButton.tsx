import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import { Link } from 'wouter';
import { Camera, Eraser, ImageOff, Send, Undo2 } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { isSensitiveBug } from '@shared/feedback';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { OverlayLayersProvider } from '@/components/ui/overlay-layers';
import { FieldStack } from '@/components/ui/field-stack';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { post } from '@/lib/api';
import { attachment, captureViewport, paintPreview, reportPath, type Area } from './bug-capture';

const eventName = 'protech:report-bug';
const layers = { overlay: 'z-300', dialog: 'z-301', fitVisualViewport: true };
type Capture = { width: number; height: number; page: string; revision?: string; image?: HTMLCanvasElement; privatePage: boolean };
type Point = { x: number; y: number };
type Report = Pick<Capture, 'width' | 'height' | 'page' | 'revision'> & {
  clientId: string; message: string; app: string; sensitive: boolean; screenshot?: string;
};

export function reportBug() {
  window.dispatchEvent(new Event(eventName));
}

async function takePicture(): Promise<Capture> {
  const width = innerWidth, height = innerHeight, page = reportPath();
  const revision = fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(3000) })
    .then(r => r.headers.get('X-ProTech-Revision') ?? undefined).catch(() => undefined);
  const photo = await captureViewport(width, height).catch(() => undefined);
  return { width, height, page, revision: await revision, image: photo?.canvas, privatePage: photo?.privatePage ?? true };
}

function area(a: Point, b: Point): Area {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}
function point(e: PointerEvent<HTMLCanvasElement>) {
  const canvas = e.currentTarget;
  const r = canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left) * canvas.width / r.width, y: (e.clientY - r.top) * canvas.height / r.height };
}

export function BugComposer({ app, admin }: { app: string; admin: boolean }) {
  const cache = useQueryClient();
  const [state, setState] = useState<'idle' | 'capturing' | 'review' | 'sending' | 'sent'>('idle');
  const [image, setImage] = useState<Capture>();
  const [draft, setDraft] = useState('');
  const [manual, setManual] = useState(false);
  const [editing, setEditing] = useState(false);
  const [marks, setMarks] = useState<Area[]>([]);
  const [failed, setFailed] = useState('');
  const [sent, setSent] = useState('');
  const lastSubmission = useRef<Report | null>(null);
  const preview = useRef<HTMLCanvasElement>(null);
  const start = useRef<Point | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const busy = state === 'sending';
  const required = !!image && (image.privatePage || isSensitiveBug(image.page, draft));
  const sensitive = required || manual;

  useEffect(() => {
    if (state !== 'idle') return;
    function open() {
      trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setState('capturing');
    }
    window.addEventListener(eventName, open);
    return () => window.removeEventListener(eventName, open);
  }, [state]);

  useEffect(() => {
    if (state !== 'capturing') return;
    let active = true;
    // A retake first unmounts the report and its scrim, keeping the draft intact.
    const frame = requestAnimationFrame(() => {
      void takePicture().then(result => {
        if (!active) return;
        setImage(result);
        setMarks([]);
        setFailed(result.image ? '' : 'Couldn’t capture the screen. Try again or send the description alone.');
        setState('review');
      });
    });
    return () => { active = false; cancelAnimationFrame(frame); };
  }, [state]);

  // Radix mounts the portal after this component's layout effects. Draw when
  // the actual canvas arrives so a report sent without editing is never blank.
  const draw = useCallback((canvas: HTMLCanvasElement | null) => {
    preview.current = canvas;
    if (canvas && image?.image) paintPreview(canvas, image.image, marks);
  }, [image, marks]);

  function close() {
    if (busy) return;
    setState('idle');
    setImage(undefined);
    setDraft('');
    setManual(false);
    setMarks([]);
    setEditing(false);
    setSent('');
    setFailed('');
    lastSubmission.current = null;
    start.current = null;
    trigger.current?.focus({ preventScroll: true });
  }

  async function submit() {
    const message = draft.trim();
    if (!message || !image || busy || editing) return;
    let screenshot: string | undefined;
    try {
      if (image.image && preview.current) screenshot = attachment(preview.current);
    } catch {
      setFailed('The image could not be attached. Remove it or retake it.');
      return;
    }
    // Retry unchanged submissions with the same id, including after a lost response.
    const prior = lastSubmission.current;
    const { width, height, page, revision } = image;
    const clientId = prior && prior.message === message && prior.sensitive === sensitive && prior.screenshot === screenshot
      && prior.width === width && prior.height === height && prior.revision === revision ? prior.clientId : crypto.randomUUID();
    const body: Report = { app: app.replace(/[?#/\\]/g, ' ').trim().slice(0, 80) || 'ProTech OS', message, screenshot, sensitive, clientId, width, height, page, revision };
    lastSubmission.current = body;
    setState('sending');
    setFailed('');
    try {
      const answer = await post<{ id: string }>('/api/feedback/bugs', body);
      setSent(answer.id);
      setState('sent');
      setImage(undefined);
      lastSubmission.current = null;
      void cache.invalidateQueries({ queryKey: ['/api/feedback'] });
      void cache.invalidateQueries({ queryKey: ['/api/admin/feedback'] });
    } catch {
      setFailed('Couldn’t confirm the report. Your draft is here. Try again.');
      setState('review');
    }
  }

  if (state === 'idle') return null;
  if (state === 'capturing') return <div data-bug-skip="" role="status" className="fixed inset-x-0 top-0 z-301 mx-auto w-fit rounded-pill bg-surface px-3 py-2 text-small shadow">
    Capturing screen…
  </div>;

  return <OverlayLayersProvider layers={layers}>
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent data-bug-skip="" data-testid="bug-composer" inset="compact" className="max-w-lg gap-3"
        onOpenAutoFocus={e => { e.preventDefault(); title.current?.focus({ preventScroll: true }); }}>
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1}>{sent ? 'Bug reported' : editing ? 'Hide private details' : 'Report a bug'}</DialogTitle>
          <DialogDescription>
            {sent ? 'Find your report in Feedback under Bugs.' : editing ? 'Drag a box over anything you want to hide.'
              : <>On {app} · <Link className="text-brand hover:underline" href={(admin ? '/admin/feedback' : '/feedback') + '?kind=bug'} onClick={close}>View bugs</Link></>}
          </DialogDescription>
        </DialogHeader>
        {sent ? <>
          <p role="status" className="text-body">You can add more details in the conversation.</p>
          <DialogFooter layout="compact">
            <Button variant="outline" onClick={close}>Done</Button>
            <Button asChild><Link href={'/feedback/' + sent} onClick={close}>Open report</Link></Button>
          </DialogFooter>
        </> : <>
          <div className={image?.image && !editing && image.height > image.width ? 'flex items-center justify-center gap-3' : 'flex flex-col items-center gap-2'}>
          {image?.image && <div className="flex min-w-0 justify-center overflow-hidden rounded-surface border bg-surface-sunk">
            <canvas ref={draw} aria-label="Screenshot preview" data-testid="bug-preview"
              className={editing ? 'max-h-[60dvh] max-w-full touch-none cursor-crosshair' : 'max-h-[26dvh] max-w-full'}
              onPointerDown={e => {
                if (!editing || !e.isPrimary || e.button !== 0) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                start.current = point(e);
              }}
              onPointerMove={e => {
                if (start.current && e.isPrimary && image.image) paintPreview(e.currentTarget, image.image, [...marks, area(start.current, point(e))]);
              }}
              onPointerUp={e => {
                if (!start.current || !e.isPrimary) return;
                const rect = area(start.current, point(e));
                start.current = null;
                setMarks([...marks, rect]);
              }}
              onPointerCancel={() => { start.current = null; setMarks([...marks]); }}
            />
          </div>}
          {!editing && <LayoutRow space="tight" className={image?.image && image.height > image.width ? 'flex-col items-start' : 'justify-center'}>
              {image?.image && <Button variant="ghost" size="sm" inset="compact" data-testid="bug-redact" disabled={busy} onClick={() => setEditing(true)}>
                <Eraser />Redact
              </Button>}
              <Button variant="ghost" size="sm" inset="compact" disabled={busy} onClick={() => setState('capturing')}>
                <Camera />{image?.image ? 'Retake' : 'Capture screen'}
              </Button>
              {image?.image && <Button variant="ghost" size="sm" inset="compact" disabled={busy} onClick={() => {
                setImage({ ...image, image: undefined }); setFailed(''); setMarks([]); lastSubmission.current = null;
              }}><ImageOff />Remove</Button>}
            </LayoutRow>}
          </div>
          {editing ? <DialogFooter layout="compact">
            <Button variant="outline" disabled={!marks.length} onClick={() => setMarks(marks.slice(0, -1))}><Undo2 />Undo</Button>
            <Button onClick={() => { start.current = null; setEditing(false); }}>Done</Button>
          </DialogFooter> : <>
            <FieldStack>
              <Label htmlFor="bug-message">What went wrong?</Label>
              <Textarea id="bug-message" data-testid="input-bug" rows={3} maxLength={2000} value={draft} readOnly={busy}
                placeholder="What did you try and what did you expect?"
                onChange={e => setDraft(e.target.value)} />
            </FieldStack>
            <LayoutStack space="tight">
              <label className="flex items-center gap-2 text-control">
                <Checkbox density="compact" disabled={required || busy} checked={sensitive} onCheckedChange={setManual} />
                Contains sensitive information
              </label>
              <p className="text-small text-ink-muted">
                {sensitive ? 'Ben reviews this report before Codex can assess it.' : 'Codex will assess your report after you send it.'}
                {' '}Admins see the text. Only you and Ben can view an attached screenshot.
              </p>
              {failed && <p role="alert" className="text-small text-danger">{failed}</p>}
            </LayoutStack>
            <DialogFooter layout="compact">
              <Button variant="outline" disabled={busy} onClick={close}>Cancel</Button>
              <Button data-testid="button-submit-bug" disabled={busy || !draft.trim()} onClick={submit}><Send />{busy ? 'Sending…' : 'Send report'}</Button>
            </DialogFooter>
          </>}
        </>}
      </DialogContent>
    </Dialog>
  </OverlayLayersProvider>;
}
