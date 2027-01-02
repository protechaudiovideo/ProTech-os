import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Download, FileText, ZoomIn, ZoomOut } from 'lucide-react';
import type { ChatFile, ChatPerson, Post } from '@shared/messages';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { cn } from '@/lib/utils';

// No HTML or user-provided link labels. Emphasis, inline code and URLs are
// independent text spans. Only names actually tagged by the sender get a mark.
function formatted(text: string, names: string[]): ReactNode[] {
  const marks = names.length
    ? new RegExp('(@(?:' + names.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + '))(?![\\p{L}\\p{N}_])', 'iu')
    : null;
  function tagged(value: string) {
    if (!marks) return value;
    return value.split(marks).map((part, i) => i % 2
      ? <strong key={i} className="rounded bg-brand-soft font-medium text-brand-ink">{part}</strong>
      : part);
  }
  return text.split(/(https?:\/\/[^\s<>"`]+|\*\*[^*\n]+\*\*|_[^_\n]+_|~[^~\n]+~|`[^`\n]+`)/gi).map((part, i) => {
    if (!(i % 2)) return <Fragment key={i}>{tagged(part)}</Fragment>;
    if (part.startsWith('**')) return <strong key={i}>{tagged(part.slice(2, -2))}</strong>;
    if (part.startsWith('_')) return <em key={i}>{tagged(part.slice(1, -1))}</em>;
    if (part.startsWith('~')) return <s key={i}>{tagged(part.slice(1, -1))}</s>;
    if (part.startsWith('`')) return <code key={i} className="rounded bg-surface-sunk px-1">{part.slice(1, -1)}</code>;
    const href = part.replace(/[.,:!?;]+$/, '');
    try {
      const url = new URL(href);
      if (url.username || url.password) return part;
      return <Fragment key={i}><a href={url.href} target="_blank" rel="noreferrer noopener"
        className="text-brand-ink underline">{href}</a>{part.slice(href.length)}</Fragment>;
    } catch { return part; }
  });
}

export function MessageText({ post, people }: { post: Post; people: ChatPerson[] }) {
  const names = people.filter(person => post.mentions.includes(person.id)).map(person => person.name);
  if (post.everyone) names.push('everyone');
  return <div dir="auto" className="whitespace-pre-wrap text-body [overflow-wrap:anywhere]">
    {formatted(post.text, names.sort((a, b) => b.length - a.length))}
    {post.edited && <span className="text-small text-ink-muted"> (edited)</span>}
  </div>;
}

function source(file: ChatFile) { return '/api/messages/files/' + encodeURIComponent(file.id); }
function size(bytes: number) {
  return bytes < 1048576 ? Math.max(1, Math.ceil(bytes / 1024)) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB';
}

function PhotoViewer({ photos, index, onClose }: {photos: ChatFile[]; index: number; onClose: () => void}) {
  const [current, setCurrent] = useState(index);
  const [zoom, setZoom] = useState(1);
  const [failed, setFailed] = useState(false);
  const file = photos[current];
  const viewport = useRef<HTMLDivElement>(null);
  const center = useRef({x: 0.5, y: 0.5});
  function zoomTo(scale: number) {
    const node = viewport.current;
    if (node) center.current = {
      x: (node.scrollLeft + node.clientWidth / 2) / node.scrollWidth,
      y: (node.scrollTop + node.clientHeight / 2) / node.scrollHeight,
    };
    setZoom(scale);
  }
  // The viewed detail should stay under the middle of the screen on zoom,
  // even when a wide photo is letterboxed on a portrait phone.
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node) return;
    node.scrollLeft = node.scrollWidth * center.current.x - node.clientWidth / 2;
    node.scrollTop = node.scrollHeight * center.current.y - node.clientHeight / 2;
  }, [zoom]);
  const move = (by: number) => {
    setCurrent(i => (i + by + photos.length) % photos.length);
    setZoom(1);
    setFailed(false);
  };
  if (!file) return null;
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent inset="compact" viewport="preview" closeFirst
      className="max-w-none grid-rows-[auto_minmax(0,1fr)_auto]" onKeyDown={event => {
        if (zoom !== 1 || photos.length < 2) return;
        if (event.key === 'ArrowLeft') move(-1);
        if (event.key === 'ArrowRight') move(1);
      }}>
      <DialogHeader className="min-w-0">
        <DialogTitle className="truncate" title={file.name}>{file.name}</DialogTitle>
        <DialogDescription>{current + 1} of {photos.length} · {size(file.size)}</DialogDescription>
      </DialogHeader>
      <div ref={viewport} key={file.id} className="min-h-0 min-w-0 overflow-auto overscroll-contain rounded-surface bg-surface-sunk"
        tabIndex={0} role="region" aria-label="Original photo">
        {failed ? <p className="p-4 text-body">Photo preview unavailable. Try downloading the original.</p>
          : <img src={source(file)} alt={file.name} onError={() => setFailed(true)}
              className="max-w-none object-contain" style={{ width: zoom * 100 + '%', height: zoom * 100 + '%' }} />}
      </div>
      <DialogFooter layout="compact">
        {photos.length > 1 && <>
          <Button variant="ghost" size="icon" aria-label="Previous photo" onClick={() => move(-1)}><ChevronLeft /></Button>
          <Button variant="ghost" size="icon" aria-label="Next photo" onClick={() => move(1)}><ChevronRight /></Button>
        </>}
        <Button variant="outline" size="icon" aria-label="Zoom out" disabled={failed || zoom === 1} onClick={() => zoomTo(zoom / 2)}><ZoomOut /></Button>
        <Button variant="outline" size="icon" aria-label="Zoom in" disabled={failed || zoom === 8} onClick={() => zoomTo(zoom * 2)}><ZoomIn /></Button>
        <Button asChild variant="secondary"><a href={source(file) + '?download=1'} download={file.name}><Download />Original</a></Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

function Photo({ file, open }: {file: ChatFile; open: () => void}) {
  const [failed, setFailed] = useState(false);
  return <Button surface="thumbnail" aria-label={'View ' + file.name} onClick={open}>
    {failed
      ? <span className="block truncate text-small text-brand-ink">{file.name}</span>
      : <img loading="lazy" alt={file.name} src={source(file) + '?preview=1'} className="aspect-video w-full object-cover"
          onError={() => setFailed(true)} />}
  </Button>;
}

export function MessageFiles({ files }: {files: ChatFile[]}) {
  const [selected, setSelected] = useState<number | null>(null);
  const photos = files.filter(file => file.type.startsWith('image/'));
  return <LayoutStack space="related">
    {photos.length > 0 && <div className={cn('grid gap-1', photos.length === 1 ? 'max-w-xs grid-cols-1' : 'max-w-sm grid-cols-2')}>
      {photos.map((file, i) => <Photo key={file.id} file={file} open={() => setSelected(i)} />)}
    </div>}
    {selected !== null && <PhotoViewer photos={photos} index={selected} onClose={() => setSelected(null)} />}
    {files.filter(file => !file.type.startsWith('image/')).map(file =>
      <LayoutRow key={file.id} wrap={false} className="max-w-sm">
        {file.type.startsWith('audio/')
          ? <audio controls preload="none" aria-label={file.name} className="min-w-0 flex-1" src={source(file)} />
          : <>
              <FileText className="size-icon-tool shrink-0 text-ink-muted" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-control [overflow-wrap:anywhere]">{file.name}</p>
                <p className="text-small text-ink-muted">{size(file.size)}</p>
              </div>
            </>}
        <Button asChild variant="outline" size="sm" iconOnly="always">
          <a href={source(file) + '?download=1'} download={file.name} aria-label={'Download ' + file.name}><Download /></a>
        </Button>
      </LayoutRow>)}
  </LayoutStack>;
}
