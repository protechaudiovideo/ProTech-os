import { Button } from '@/components/ui/button';
import { MenuSelectionMark } from '@/components/ui/menu-selection-mark';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, ArrowUp, CalendarDays, MapPin, Maximize, Menu, Minimize, MoveDown, X } from 'lucide-react';
import type { CustomerDocument } from '@shared/proposals/document';
import { proposalGallery } from '@shared/proposals/artwork';
import { formatDateOnly } from '@shared/proposals/dates';
import { showMore, type Presenter } from './presentation';
import './cover.css';

type CoverProps = {
  presenter: Presenter | null;
  doc: CustomerDocument;
  destinations: string[][];
  toolbar?: ReactNode;
  accepted?: boolean;
};

const count = (n: number) => String(n).padStart(2, '0');

/** Prefer a natural break before the second room or system. Retain every word. */
function splitTitle(title: string) {
  const words = title.trim().split(/\s+/);
  if (words.length <= 1) return [title];
  let best = 1;
  let cost = Infinity;
  for (let i = 1; i < words.length; i++) {
    const difference = Math.abs(words.slice(0, i).join(' ').length - words.slice(i).join(' ').length);
    const penalty = /^(?:and|&|–|—|-|for)$/i.test(words[i]) ? 14 : 0;
    if (difference + penalty < cost) {
      best = i;
      cost = difference + penalty;
    }
  }
  return [words.slice(0, best).join(' '), words.slice(best).join(' ')];
}

export function ProposalCover({ doc, destinations, toolbar, accepted, presenter }: CoverProps) {
  const { proposal: p, preparedBy, preparedFor } = doc;
  const [failed, setFailed] = useState('');
  const [position, setPosition] = useState(0);
  const [visited, setVisited] = useState(false);
  const cover = useRef<HTMLElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const requestedSection = useRef<string | null>(null);
  const start = useRef<{x: number; y: number} | null>(null);
  const photos = proposalGallery(doc, failed === p.coverImageUrl ? '' : p.coverImageUrl);
  const step = presenter?.step ?? 0;
  const index = position % photos.length;
  const [more, setMore] = useState(false);
  const presenting = !!presenter;
  const [fullScreen, setFullScreen] = useState(false);
  useEffect(() => {
    if (!presenting) return;
    const update = () => setFullScreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, [presenting]);
  useEffect(() => {
    if (!presenting) return;
    const heading = step ? document.querySelector<HTMLElement>('.proposal-deck h2') : cover.current;
    heading?.focus({preventScroll: true});
    if (cover.current) cover.current.scrollTop = 0;
    const end = document.querySelector('.proposal-deck .deck-end');
    if (!end || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver(([entry]) => setMore(!entry.isIntersecting));
    observer.observe(end);
    return () => observer.disconnect();
  }, [step, presenting]);
  const advance = (delta: number) => {
    setVisited(true);
    setPosition(i => (i + delta + photos.length) % photos.length);
  };
  const brand = preparedBy.logoUrl || (/protech/i.test(preparedBy.name) ? '/brand/protech-logo-trim-dark.png' : '');
  const wordmark = brand
    ? <img src={brand} className="pc-logo" alt={preparedBy.name} referrerPolicy="no-referrer" />
    : <strong>{preparedBy.name}</strong>;
  const title = p.title || p.projectName;
  const project = p.projectName && ![title, preparedFor.name].includes(p.projectName) ? p.projectName : '';
  const [line, italic] = splitTitle(title);
  const length = Math.max(line.length, italic?.length ?? 0);
  const size = length < 13 ? 'short' : length < 25 ? 'medium' : 'long';

  function go(id: string) {
    if (presenter) {
      presenter.go(destinations.findIndex(([target]) => target === id) + 1);
      return;
    }
    const root = cover.current?.closest('article');
    const el = id === 'cover' ? cover.current : root?.querySelector<HTMLElement>('#pdoc-' + id);
    if (!el) return;
    el.focus({ preventScroll: true });
    // A sticky chapter heading may already be pinned halfway through the text.
    // Scroll its section into view so revisiting Scope or Terms starts at the beginning.
    const destination = el.closest('section[data-chapter]') ?? el;
    destination.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }

  const toggleFullScreen = () => {
    setMenuOpen(false);
    const change = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
    void change.catch(() => {}); // Continue in the window when the browser disallows fullscreen.
  };
  // Move focus after the modal releases its focus trap. Escape and outside
  // clicks instead return to the trigger, including on a touch-only device.
  function chooseSection(id: string) {
    requestedSection.current = id;
    setMenuOpen(false);
  }
  const contents = (
    <SheetTrigger asChild>
      {presenter && !step ? (
        <Button type="button" variant="media" size="row" aria-label="Contents" className="pc-contents">
          Contents <Menu aria-hidden />
        </Button>
      ) : (
        <Button surface="media-command" data-tap="inline" type="button" className="pc-contents" aria-label="Contents">
          <span className={presenter ? 'ps-2' : toolbar ? '@max-xs:hidden' : undefined}>Contents</span> <Menu aria-hidden />
        </Button>
      )}
    </SheetTrigger>
  );
  return (
    <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
      {!step && <header className="pc-hero" data-testid="section-cover" ref={cover} tabIndex={-1}
        aria-label="Proposal cover"
        onTouchStart={e => {
          const touch = e.touches[0];
          start.current = e.touches.length === 1 ? {x: touch.clientX, y: touch.clientY} : null;
        }}
        onTouchCancel={() => { start.current = null; }}
        onTouchEnd={e => {
          if (!presenter || !start.current || photos.length < 2) return;
          const dx = e.changedTouches[0].clientX - start.current.x;
          const dy = e.changedTouches[0].clientY - start.current.y;
          if (Math.abs(dx) > Math.max(56, 1.6 * Math.abs(dy))) advance(dx < 0 ? 1 : -1);
          start.current = null;
        }}>
        <div className="pc-photos" data-custom={!!p.coverImageUrl && failed !== p.coverImageUrl}>
          {(presenter ? photos : photos.slice(0, 1)).map((file, i) => (
            <img key={file} className={i === index ? 'is-current' : ''} src={file} alt=""
              referrerPolicy="no-referrer" fetchPriority={i === 0 ? 'high' : 'low'}
              onError={() => { if (file === p.coverImageUrl) setFailed(file); }} />
          ))}
        </div>
        <div className="pc-top">
          {wordmark}
          {presenter ? contents : <span className="pc-number">{p.number} · v{p.version}</span>}
        </div>
        <div className="pc-identity">
          <p>Prepared for {preparedFor.name || preparedFor.contact}</p>
          <h1 data-size={size} data-testid="text-proposal-title">{presenter ? <>{line}{italic && <> <em>{italic}</em></>}</> : title}</h1>
        </div>
        {presenter && <div className="pc-controls">
          <Button variant="media" size="row" type="button" onClick={() => go(destinations[0][0])}>
            <MoveDown aria-hidden /> Explore proposal
          </Button>
          {photos.length > 1 && (
            <div className="pc-gallery" role="group" aria-label="Cover photos"
              onKeyDown={e => {
                if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                  e.preventDefault();
                  advance(e.key === 'ArrowLeft' ? -1 : 1);
                }
              }}>
              <Button variant="media" size="row" iconOnly="always" type="button" aria-label="Previous photo" onClick={() => advance(-1)}><ArrowLeft strokeWidth={1.3} /></Button>
              <progress aria-label="Gallery position" value={index + 1} max={photos.length} />
              <span aria-live={visited ? 'polite' : 'off'} aria-atomic>{count(index + 1)} / {count(photos.length)}</span>
              <Button variant="media" size="row" iconOnly="always" type="button" aria-label="Next photo" onClick={() => advance(1)}><ArrowRight strokeWidth={1.3} /></Button>
            </div>
          )}
        </div>}
      </header>}
      {!presenter && <div className="pc-navigation pc-glass">
        <Button surface="media-command" data-tap="inline" className="pc-back" type="button" aria-label="Return to cover" onClick={() => go('cover')}><ArrowUp aria-hidden />Back to top</Button>
        {toolbar}
        {contents}
      </div>}
      {presenter && step > 0 && (
        <nav aria-label="Presentation controls" className="deck-nav">
          <div className="deck-brand">{wordmark}</div>
          <div className="deck-paging pc-glass">
            {contents}
            <div className="deck-position">
              <span aria-live="polite">{count(step)} <span>/ {count(destinations.length)}</span></span>
              <span className="deck-track" aria-hidden><span style={{transform: `scaleX(${step/destinations.length})`}} /></span>
            </div>
            <Button surface="camera-tool" type="button" onClick={() => presenter.go(step - 1)} aria-label="Previous section"><ArrowLeft strokeWidth={1.2} /></Button>
            {step < destinations.length ?
              <Button size="row" iconOnly="always" type="button" aria-label="Next section" onClick={() => presenter.go(step + 1)}><ArrowRight strokeWidth={1.2} /></Button>
              : <Button size="row" iconOnly="always" type="button" onClick={() => presenter.go(0)} aria-label="Return to cover"><ArrowUp strokeWidth={1.2} /></Button>}
          </div>
          {more && <Button variant="media" size="row" type="button" onClick={showMore} aria-label="Show more of this section" className="deck-more">More <MoveDown size={17} strokeWidth={1.35}/></Button>}
          <div className="deck-actions pc-glass">
            {document.fullscreenEnabled && <Button surface="media-command" data-tap="inline" type="button" onClick={toggleFullScreen} aria-label={fullScreen ? 'Exit full screen' : 'Full screen'}>
              {fullScreen ? <Minimize strokeWidth={1.25}/> : <Maximize strokeWidth={1.25}/>}
            </Button>}
            <Button surface="media-command" data-tap="inline" type="button" aria-label="Exit presentation" onClick={presenter.exit}><span>Exit</span><X strokeWidth={1.25}/></Button>
          </div>
        </nav>
      )}
      <SheetContent tone="media" data-proposal-contents="" className="w-11/12 max-w-sm overflow-y-auto"
        onCloseAutoFocus={event => {
          const id = requestedSection.current;
          requestedSection.current = null;
          if (id && (!presenter || destinations[step - 1]?.[0] !== id)) {
            event.preventDefault();
            go(id);
          }
        }}>
        <SheetHeader>
          <SheetTitle><span className="sr-only">Proposal </span>Contents</SheetTitle>
          <SheetDescription>{preparedBy.name} · {p.number} · v{p.version}</SheetDescription>
        </SheetHeader>
        <nav aria-label="Chapters" className="mt-3">
          {destinations.map(([id, name], i) => (
            <Button surface="picker-row" type="button" tabIndex={0} key={id} className="relative"
              aria-current={step === i + 1 ? 'step' : undefined} onClick={() => chooseSection(id)}>
              <span className="text-label text-ink-muted tabular-nums">{count(i + 1)}</span>
              <span className="min-w-0 flex-1 pe-5">{name}</span>
              {step === i + 1 && <MenuSelectionMark />}
            </Button>
          ))}
        </nav>
        {presenter && <div className="mt-3 flex flex-wrap gap-2 border-t border-line pt-3">
          {step > 0 && <Button variant="outline" size="sm" tabIndex={0} type="button" onClick={() => chooseSection('cover')}>Cover</Button>}
          {document.fullscreenEnabled && <Button variant="outline" size="sm" tabIndex={0} type="button" onClick={toggleFullScreen}>{fullScreen ? 'Exit full screen' : 'Full screen'}</Button>}
          <Button variant="outline" size="sm" tabIndex={0} type="button" onClick={presenter.exit}>Exit presentation</Button>
        </div>}
      </SheetContent>
      {!presenter && <div className="pc-details light">
        <div className="pc-facts">
          {(project || preparedFor.address || (preparedFor.contact && preparedFor.contact !== preparedFor.name)) &&
            <div className="pc-property">
              {project && <strong>{project}</strong>}
              {preparedFor.contact && preparedFor.contact !== preparedFor.name && <div>{preparedFor.contact}</div>}
              {preparedFor.address && <div className="pc-fact">
                <MapPin aria-hidden className="size-icon shrink-0" />
                <div>{preparedFor.address}</div>
              </div>}
            </div>}
          {p.expiresOn && !accepted && <div className="pc-fact">
            <CalendarDays aria-hidden className="size-icon shrink-0" />
            <div>Valid through <time dateTime={p.expiresOn}>{formatDateOnly(p.expiresOn)}</time></div>
          </div>}
        </div>
        <Button variant="link" size="inline" type="button" onClick={() => go('investment')}>View pricing <MoveDown size={17} strokeWidth={1.4} /></Button>
      </div>}
    </Sheet>
  );
}
