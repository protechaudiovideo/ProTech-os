// Mission Control: the app's `src/components/tv-dashboard.tsx`, the same layout on phone and TV. ProTech OS changes
// (marked "ProTech OS:"):
//  - `standalone`: a device screen (D-30b) fills the window as the app did; inside the ProTech OS shell the dashboard
//    fills the space under the shell's header, and Full screen shows just the dashboard
//  - the sync status also says when a sync request was saved because ProTech OS sending is off, and the meta line
//    says when answers are waiting for sending to be switched on
//  - imports: types from the shared API contract, the module's own copies of the app's helpers
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { AnswerResult, Question, QuestionGroup, QuestionList, Task } from '@shared/missioncontrol/api';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Inbox as InboxIcon,
  LockKeyhole,
  LogOut,
  Maximize,
  Minimize,
  RefreshCw,
  ShieldX,
} from 'lucide-react';
import { QuestionCard } from './question-card';
import { plainLanguage } from '../lib/plain-language';
import { getColumnCount, packPages } from '../lib/paginate-cards';
import { formatDateNY, formatDue, formatLastPushNY, formatTimeNY } from '../lib/time-format';
import { cn } from '@/lib/utils';

export { formatDue };
const AUTO_ADVANCE_MS = 20_000;

export type SyncState =
  | { kind: 'sent'; at: string }
  | { kind: 'limited'; at: string; until: number }
  | { kind: 'failed' }
  // ProTech OS: saved while sending to Grok is off.
  | { kind: 'held'; at: string }
  | null;

export type DashboardView = 'loading' | 'login' | 'forbidden' | 'error' | 'ready';

export interface TvDashboardProps {
  /** ProTech OS: a device screen fills the window; otherwise the dashboard sits inside the shell. */
  standalone?: boolean;
  /** ProTech OS: whether answers go to Grok now (OUTBOUND_ENABLED) and how many are waiting. */
  delivery?: QuestionList['delivery'];
  view: DashboardView;
  userName?: string | null;
  showLogout?: boolean;
  onLogin: () => void;
  onLogout: () => void;
  onRetryLoad: () => void;
  // sync
  syncing: boolean;
  fetching: boolean;
  syncState: SyncState;
  syncNow: number;
  onSync: () => void;
  lastPushAt: string | null | undefined;
  // tasks
  tasks: Task[] | undefined;
  tasksLoading: boolean;
  tasksError: boolean;
  onRetryTasks: () => void;
  // questions
  open: QuestionGroup[];
  older: Question[];
  onSendAnswer: (questionId: string, answer: string) => Promise<AnswerResult>;
  onAnswerSettled?: () => void;
}

export function sortTasks(tasks: Task[]): Task[] {
  const due = (task: Task) => (task.due ? Date.parse(task.due) : Number.POSITIVE_INFINITY);
  return [...tasks].sort((a, b) => a.priority - b.priority || (due(a) - due(b) || 0) || a.sort_order - b.sort_order);
}

const time = (at: string) => formatTimeNY(at);

/* ---------- live clock + fullscreen + viewport ---------- */
function useNow(ms: number) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return now;
}

// ProTech OS: full screen shows the dashboard element (inside the shell the page also holds the sidebar).
function useFullscreen(target: RefObject<HTMLElement | null>) {
  const [fs, setFs] = useState(() => typeof document !== 'undefined' && !!document.fullscreenElement);
  useEffect(() => {
    const on = () => setFs(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  const supported = typeof document !== 'undefined' && !!document.documentElement.requestFullscreen;
  const toggle = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void (target.current ?? document.documentElement).requestFullscreen().catch(() => undefined);
  };
  return { fs, toggle, supported };
}

function useViewportWidth() {
  const [w, setW] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1280));
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return w;
}

interface FlatCardItem {
  question: Question;
  client: string;
  groupTotal?: number;
}

/* ---------- dashboard ---------- */
export function TvDashboard(p: TvDashboardProps) {
  const now = useNow(1000);
  const rootRef = useRef<HTMLDivElement>(null);
  const full = useFullscreen(rootRef);
  const viewportWidth = useViewportWidth();
  const cols = getColumnCount(viewportWidth);
  const isTv = cols >= 2;

  const [done, setDone] = useState<Set<string>>(new Set());
  const [olderOpen, setOlderOpen] = useState(false);
  const [page, setPage] = useState(0);
  const [pages, setPages] = useState<number[][]>([]);
  const [measureWidth, setMeasureWidth] = useState(0);
  const [interactingIds, setInteractingIds] = useState<Set<string>>(() => new Set());

  const lowerAreaRef = useRef<HTMLElement>(null);
  const gridAreaRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const pointerInside = useRef(false);

  const markDone = useCallback((id: string) => setDone((s) => new Set(s).add(id)), []);
  const onInteractionChange = useCallback((id: string, active: boolean) => {
    setInteractingIds((prev) => {
      const has = prev.has(id);
      if (has === active) return prev;
      const next = new Set(prev);
      if (active) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const open = useMemo(
    () =>
      p.open
        .map((g) => ({ client: g.client, qs: g.qs.filter((x) => !done.has(x.question_id)) }))
        .filter((g) => g.qs.length > 0),
    [p.open, done],
  );
  const older = useMemo(() => p.older.filter((x) => !done.has(x.question_id)), [p.older, done]);
  const openCount = open.reduce((n, g) => n + g.qs.length, 0);
  const top = useMemo(() => sortTasks(p.tasks ?? []).slice(0, 7), [p.tasks]);

  // If older becomes empty while viewing older on TV, return to open view
  useEffect(() => {
    if (olderOpen && older.length === 0) setOlderOpen(false);
  }, [olderOpen, older.length]);

  const activeItems: FlatCardItem[] = useMemo(() => {
    if (olderOpen && isTv) {
      return older.map((q) => ({ question: q, client: q.client }));
    }
    const list: FlatCardItem[] = [];
    for (const g of open) {
      for (const q of g.qs) {
        list.push({ question: q, client: g.client, groupTotal: g.qs.length });
      }
    }
    return list;
  }, [open, older, olderOpen, isTv]);

  const gapPx = cols === 3 ? 16 : 12;

  // Measure column width + available height and pack whole rows into pages on TV
  const recomputePages = useCallback(() => {
    if (!isTv) return;
    const viewport = gridAreaRef.current;
    if (!viewport) return;
    const availW = viewport.clientWidth;
    const availH = viewport.clientHeight;
    if (availW <= 0) return;

    const colW = Math.floor((availW - gapPx * (cols - 1)) / cols);
    if (colW !== measureWidth) {
      setMeasureWidth(colW);
    }

    const mirror = measureRef.current;
    if (!mirror || activeItems.length === 0) {
      setPages([]);
      return;
    }

    const children = Array.from(mirror.children) as HTMLElement[];
    if (children.length !== activeItems.length) return;
    const heights = children.map((el) => Math.ceil(el.getBoundingClientRect().height));
    const nextPages = packPages(heights, cols, availH, gapPx);
    setPages(nextPages);
  }, [isTv, cols, gapPx, activeItems.length, measureWidth]);

  useLayoutEffect(() => {
    recomputePages();
  }, [recomputePages, activeItems, cols, measureWidth]);

  useEffect(() => {
    if (!isTv) return;
    const viewport = gridAreaRef.current;
    if (!viewport) return;
    const ro = new ResizeObserver(() => recomputePages());
    ro.observe(viewport);
    let cancelled = false;
    if (document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!cancelled) recomputePages();
      });
    }
    return () => {
      cancelled = true;
      ro.disconnect();
    };
  }, [isTv, recomputePages]);

  // Reset to page 0 when switching between open and older
  useEffect(() => {
    setPage(0);
  }, [olderOpen]);

  const totalPages = pages.length;
  const safePage = totalPages > 0 ? Math.min(page, totalPages - 1) : 0;
  useEffect(() => {
    if (page !== safePage) setPage(safePage);
  }, [page, safePage]);

  // Auto-advance every 20 seconds when idle on TV
  useEffect(() => {
    if (!isTv || totalPages <= 1) return;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const timer = window.setInterval(() => {
      const area = lowerAreaRef.current;
      if (
        document.hidden ||
        reducedMotion.matches ||
        pointerInside.current ||
        interactingIds.size > 0 ||
        (area && area.contains(document.activeElement))
      ) {
        return;
      }
      setPage((prev) => (prev + 1) % totalPages);
    }, AUTO_ADVANCE_MS);
    return () => window.clearInterval(timer);
  }, [isTv, totalPages, interactingIds.size]);

  const visibleIndices = useMemo(() => {
    if (!isTv) return activeItems.map((_, i) => i);
    if (pages.length > 0) return pages[safePage] ?? [];
    // Conservative first-paint fallback before measurement: at most 1 row
    return activeItems.slice(0, cols).map((_, i) => i);
  }, [isTv, pages, safePage, activeItems, cols]);

  const dateStr = formatDateNY(now);
  const timeStr = formatTimeNY(now);
  const userLabel = plainLanguage(p.userName);

  const iconBtn =
    'grid h-10 w-10 place-items-center rounded-full border border-[color:var(--tv-secondary)]/40 text-[color:var(--tv-text)] transition-colors hover:border-[color:var(--tv-heading)] hover:text-[color:var(--tv-heading)] lg:h-[2.6vw] lg:w-[2.6vw] lg:min-h-10 lg:min-w-10';

  return (
    <div
      ref={rootRef}
      data-testid="mission-control"
      className={cn(
        // Inside the ProTech OS shell the inbox takes the shell's light/dark look (plan 5.11, `mc-in-app`); the TV and
        // device-link screen keep the dark TV design.
        'mc-root flex flex-col bg-[var(--tv-bg)] text-[color:var(--tv-text)] lg:overflow-hidden',
        p.standalone ? 'tv-grain' : 'mc-in-app',
        p.standalone ? 'min-h-[100dvh] lg:h-[100dvh]' : 'min-h-0 flex-1',
      )}
    >
      {/* ---------- fixed header ---------- */}
      <header className="shrink-0 border-b border-[color:var(--tv-secondary)]/30 px-5 py-2.5 lg:px-[2.5vw] lg:py-[0.9vh]">
        <div className="flex items-center gap-4">
          <div className="flex min-w-0 flex-1 flex-col items-start gap-1 sm:flex-row sm:items-baseline sm:gap-4">
            {/* The ProTech wordmark is for the TV screen; inside the shell the shell's logo is enough. */}
            {p.standalone && (
              <>
                <span className="tv-mark font-display font-extrabold tracking-tight" data-testid="text-wordmark">
                  Pro<span className="tv-h">Tech</span>
                </span>
                <span className="hidden h-[1.2em] w-px self-center bg-[var(--tv-secondary)]/50 sm:block" />
              </>
            )}
            <h1 className="tv-label max-w-full truncate font-mono tv-muted">
              Mission Control{userLabel ? ` / ${userLabel}` : ''}
            </h1>
          </div>
          <div className="text-right" data-testid="text-clock">
            <div className="tv-clock font-display font-extrabold leading-none tabular-nums">{timeStr}</div>
            <div className="tv-label mt-0.5 font-mono tv-muted">{dateStr}</div>
          </div>
          <button
            type="button"
            data-testid="button-refresh"
            aria-label="Sync with Grok"
            title="Sync with Grok"
            onClick={p.onSync}
            disabled={p.syncing}
            className={iconBtn}
          >
            <RefreshCw className={cn('h-5 w-5', (p.fetching || p.syncing) && 'animate-spin')} />
          </button>
          {full.supported && (
            <button
              type="button"
              data-testid="button-fullscreen"
              aria-label={full.fs ? 'Exit full screen' : 'Full screen'}
              title={full.fs ? 'Exit full screen' : 'Full screen'}
              onClick={full.toggle}
              className={cn(iconBtn, 'hidden md:grid')}
            >
              {full.fs ? <Minimize className="h-5 w-5" /> : <Maximize className="h-5 w-5" />}
            </button>
          )}
          {p.showLogout && (
            <button type="button" data-testid="button-logout" aria-label="Log out" onClick={p.onLogout} className={iconBtn}>
              <LogOut className="h-5 w-5" />
            </button>
          )}
        </div>
        <div className="tv-meta mt-1 flex flex-wrap gap-x-6 gap-y-1 tv-muted">
          <p data-testid="text-last-push">
            {p.lastPushAt
              ? `Last update from Grok: ${formatLastPushNY(p.lastPushAt)}`
              : 'No update from Grok yet'}
          </p>
          <div role="status" aria-live="polite" data-testid="status-sync" className="text-[color:var(--tv-heading)]">
            {p.syncing ? (
              'Requesting sync…'
            ) : p.syncState?.kind === 'sent' ? (
              `Sync requested at ${time(p.syncState.at)}, the list updates when Grok pushes`
            ) : p.syncState?.kind === 'limited' ? (
              `Sync already requested at ${time(p.syncState.at)}, try again in ${Math.max(0, Math.ceil((p.syncState.until - p.syncNow) / 1000))}s`
            ) : p.syncState?.kind === 'failed' ? (
              <button type="button" data-testid="button-retry-sync" className="min-h-10 text-left underline" onClick={p.onSync}>
                Sync not sent, tap to retry
              </button>
            ) : p.syncState?.kind === 'held' ? (
              `Sync request saved at ${time(p.syncState.at)}, it goes to Grok when sending is switched on`
            ) : null}
          </div>
          {p.delivery && !p.delivery.outbound && (
            <p data-testid="text-outbound-off" className="text-[color:var(--tv-warn)]">
              Sending to Grok is off in ProTech OS
              {p.delivery.held > 0 ? `: ${p.delivery.held} ${p.delivery.held === 1 ? 'answer is' : 'answers are'} waiting` : ''}
            </p>
          )}
        </div>
      </header>

      {p.view === 'loading' ? (
        <Skeleton />
      ) : p.view === 'login' ? (
        <Gate
          icon={<LockKeyhole className="h-7 w-7" />}
          title="Sign in to continue"
          body="Mission Control is private. Sign in to see your tasks and questions."
          action={{ label: 'Sign in', onClick: p.onLogin, testId: 'button-login' }}
        />
      ) : p.view === 'forbidden' ? (
        <Gate
          icon={<ShieldX className="h-7 w-7" />}
          title="Not allowed"
          body="This account isn't allowed into Mission Control."
          action={{ label: 'Switch account', onClick: p.onLogout, testId: 'button-switch-account' }}
        />
      ) : p.view === 'error' ? (
        <Gate
          icon={<RefreshCw className="h-7 w-7" />}
          title="Couldn't load questions"
          body="Check your connection and try again."
          action={{ label: 'Try again', onClick: p.onRetryLoad, testId: 'button-retry-load' }}
        />
      ) : (
        <>
          {/* ---------- fixed top tasks ---------- */}
          <section
            className="shrink-0 border-b border-[color:var(--tv-secondary)]/30 px-5 py-2.5 lg:px-[2.5vw] lg:py-[0.9vh]"
            aria-labelledby="h-tasks"
          >
            <div className="mb-1.5 flex items-baseline gap-4">
              <h2 id="h-tasks" className="tv-label font-mono font-medium tv-h">
                Your top tasks
              </h2>
              <span className="h-px flex-1 bg-[var(--tv-secondary)]/30" />
            </div>
            {p.tasksLoading ? (
              <div className="space-y-2" data-testid="status-tasks-loading">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="mc-skel h-10 rounded-lg" />
                ))}
              </div>
            ) : p.tasksError ? (
              <div className="tv-meta flex items-center gap-4 tv-muted" data-testid="status-tasks-error">
                Couldn't load tasks.
                <button
                  type="button"
                  data-testid="button-retry-tasks"
                  onClick={p.onRetryTasks}
                  className="min-h-10 rounded-lg border border-[color:var(--tv-secondary)]/50 px-4 text-[color:var(--tv-text)] hover:border-[color:var(--tv-heading)]"
                >
                  Try again
                </button>
              </div>
            ) : top.length === 0 ? (
              <p className="tv-meta py-2 tv-muted" data-testid="status-tasks-empty">
                No tasks pushed yet. Your priorities land here when Grok sends them.
              </p>
            ) : (
              <ol className="tv-tasks">
                {top.map((t, i) => (
                  <TaskRow key={t.id} task={t} index={i} now={now} />
                ))}
              </ol>
            )}
          </section>

          {/* ---------- lower questions area ---------- */}
          <main
            ref={lowerAreaRef}
            data-testid="lower-questions-area"
            onPointerEnter={() => {
              pointerInside.current = true;
            }}
            onPointerLeave={() => {
              pointerInside.current = false;
            }}
            className={cn(
              'min-h-0 flex-1 px-5 pb-12 pt-3 lg:flex lg:flex-col lg:overflow-hidden lg:px-[2.5vw] lg:pb-3 lg:pt-2.5',
            )}
          >
            {/* Header bar for lower section */}
            <div className="mb-2.5 flex shrink-0 flex-wrap items-center gap-3">
              <h2 className="tv-label font-mono font-medium tv-h">
                {isTv && olderOpen ? 'Older questions' : 'Needs your answer'}
              </h2>
              <span className="tv-label font-mono tv-muted" data-testid="text-open-count">
                {isTv && olderOpen ? older.length : openCount}
              </span>
              <span className="h-px flex-1 bg-[var(--tv-secondary)]/30" />

              {/* TV pagination controls */}
              {isTv && totalPages > 1 && (
                <div className="flex items-center gap-2" data-testid="pagination-controls">
                  <span className="tv-meta font-mono tabular-nums tv-muted" data-testid="text-page-indicator">
                    Page {safePage + 1} of {totalPages}
                  </span>
                  <button
                    type="button"
                    data-testid="button-page-prev"
                    aria-label="Previous page"
                    onClick={() => setPage((prev) => (prev - 1 + totalPages) % totalPages)}
                    className="grid h-9 w-9 place-items-center rounded-lg border border-[color:var(--tv-secondary)]/45 text-[color:var(--tv-text)] hover:border-[color:var(--tv-heading)] hover:text-[color:var(--tv-heading)]"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    data-testid="button-page-next"
                    aria-label="Next page"
                    onClick={() => setPage((prev) => (prev + 1) % totalPages)}
                    className="grid h-9 w-9 place-items-center rounded-lg border border-[color:var(--tv-secondary)]/45 text-[color:var(--tv-text)] hover:border-[color:var(--tv-heading)] hover:text-[color:var(--tv-heading)]"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              )}

              {/* TV older questions toggle sits in the lower header bar so it never clips */}
              {isTv && older.length > 0 && (
                <button
                  type="button"
                  data-testid="button-toggle-older"
                  onClick={() => setOlderOpen((o) => !o)}
                  className={cn(
                    'tv-meta inline-flex min-h-9 items-center gap-2 rounded-lg border px-3 py-1 font-medium transition-colors',
                    olderOpen
                      ? 'border-[color:var(--tv-heading)] bg-[var(--tv-heading)]/15 text-[color:var(--tv-heading)]'
                      : 'border-[color:var(--tv-secondary)]/45 bg-card text-[color:var(--tv-text)] hover:border-[color:var(--tv-heading)]/70',
                  )}
                >
                  <span>{olderOpen ? 'Back to open' : `Older questions (${older.length})`}</span>
                  <ChevronDown className={cn('h-4 w-4 transition-transform', olderOpen && 'rotate-180')} />
                </button>
              )}
            </div>

            {/* TV paginated whole-card viewport */}
            {isTv ? (
              activeItems.length === 0 ? (
                <div
                  className="mc-rise rounded-2xl border border-dashed border-[color:var(--tv-secondary)]/50 px-6 py-10 text-center"
                  data-testid="status-empty"
                >
                  <InboxIcon className="mx-auto h-8 w-8 text-[color:var(--tv-heading)]" />
                  <p className="tv-qtext mt-3 font-display font-extrabold">No open questions</p>
                  <p className="tv-meta mt-1 tv-muted">You're all caught up. New ones appear here automatically.</p>
                </div>
              ) : (
                <div
                  ref={gridAreaRef}
                  data-testid="questions-viewport"
                  className={cn('min-h-0 flex-1', interactingIds.size > 0 ? 'overflow-y-auto' : 'overflow-hidden')}
                >
                  <div
                    className={cn('grid items-start', cols === 3 ? 'grid-cols-3 gap-4' : 'grid-cols-2 gap-3')}
                    data-testid="questions-grid"
                  >
                    {visibleIndices.map((idx) => {
                      const item = activeItems[idx];
                      if (!item) return null;
                      return (
                        <QuestionGridSlot
                          key={item.question.question_id}
                          item={item}
                          onDone={markDone}
                          onSend={p.onSendAnswer}
                          onSettled={p.onAnswerSettled}
                          onInteractionChange={onInteractionChange}
                        />
                      );
                    })}
                  </div>
                </div>
              )
            ) : (
              /* Narrow phone: normal vertical scroll layout */
              <>
                {open.length === 0 ? (
                  <div
                    className="mc-rise rounded-2xl border border-dashed border-[color:var(--tv-secondary)]/50 px-6 py-12 text-center"
                    data-testid="status-empty"
                  >
                    <InboxIcon className="mx-auto h-8 w-8 text-[color:var(--tv-heading)]" />
                    <p className="tv-qtext mt-3 font-display font-extrabold">No open questions</p>
                    <p className="tv-meta mt-1 tv-muted">You're all caught up. New ones appear here automatically.</p>
                  </div>
                ) : (
                  <div className="space-y-6">
                    {open.map((g) => {
                      const clientHeading = plainLanguage(g.client);
                      return (
                        <div key={g.client} className="space-y-3">
                          {clientHeading && (
                            <div className="flex items-center gap-3">
                              <span
                                className="tv-label font-mono font-medium text-[color:var(--tv-soft)]"
                                data-testid={`text-group-${g.client}`}
                              >
                                {clientHeading}
                              </span>
                              <span className="h-px flex-1 bg-[var(--tv-secondary)]/25" />
                              <span className="tv-label font-mono tv-muted">{g.qs.length}</span>
                            </div>
                          )}
                          {g.qs.map((x) => (
                            <QuestionCard
                              key={x.question_id}
                              question={x}
                              onDone={markDone}
                              onSend={p.onSendAnswer}
                              onSettled={p.onAnswerSettled}
                            />
                          ))}
                        </div>
                      );
                    })}
                  </div>
                )}

                {older.length > 0 && (
                  <section className="mt-8">
                    <button
                      type="button"
                      data-testid="button-toggle-older"
                      onClick={() => setOlderOpen((o) => !o)}
                      className="flex min-h-14 w-full items-center gap-3 rounded-xl border border-[color:var(--tv-secondary)]/40 bg-card px-5 text-left hover:border-[color:var(--tv-heading)]/60"
                    >
                      <span className="tv-meta flex-1 font-display font-extrabold">Older questions</span>
                      <span className="tv-meta font-mono tv-muted">{older.length}</span>
                      <ChevronDown className={cn('h-5 w-5 transition-transform', olderOpen && 'rotate-180')} />
                    </button>
                    {olderOpen && (
                      <div className="mt-4 space-y-3">
                        {older.map((x) => (
                          <QuestionCard
                            key={x.question_id}
                            question={x}
                            showClient
                            onDone={markDone}
                            onSend={p.onSendAnswer}
                            onSettled={p.onAnswerSettled}
                          />
                        ))}
                      </div>
                    )}
                  </section>
                )}
              </>
            )}

            {/* Offscreen measurement mirror for exact whole-card pagination on TV */}
            {isTv && activeItems.length > 0 && measureWidth > 0 && (
              <div
                ref={measureRef}
                aria-hidden="true"
                className="pointer-events-none invisible fixed left-[-9999px] top-0"
                style={{ width: measureWidth }}
              >
                {activeItems.map((item) => (
                  <div key={item.question.question_id}>
                    <QuestionGridSlot
                      item={item}
                      measuring
                      onDone={markDone}
                      onSend={p.onSendAnswer}
                      onSettled={p.onAnswerSettled}
                    />
                  </div>
                ))}
              </div>
            )}
          </main>
        </>
      )}
    </div>
  );
}

function QuestionGridSlot({
  item,
  measuring = false,
  onDone,
  onSend,
  onSettled,
  onInteractionChange,
}: {
  item: FlatCardItem;
  measuring?: boolean;
  onDone: (id: string) => void;
  onSend: (questionId: string, answer: string) => Promise<AnswerResult>;
  onSettled?: () => void;
  onInteractionChange?: (questionId: string, active: boolean) => void;
}) {
  const clientHeading = plainLanguage(item.client);
  return (
    <div className="min-w-0">
      {clientHeading && (
        <div className="mb-1.5 flex items-center gap-2">
          <span
            className="tv-label truncate font-mono font-medium text-[color:var(--tv-soft)]"
            data-testid={measuring ? undefined : `text-group-${item.client}`}
          >
            {clientHeading}
          </span>
          <span className="h-px flex-1 bg-[var(--tv-secondary)]/25" />
          {item.groupTotal !== undefined && (
            <span className="tv-label shrink-0 font-mono tv-muted">{item.groupTotal}</span>
          )}
        </div>
      )}
      <QuestionCard
        question={item.question}
        measuring={measuring}
        onDone={onDone}
        onSend={onSend}
        onSettled={onSettled}
        onInteractionChange={onInteractionChange}
      />
    </div>
  );
}

function TaskRow({ task, index, now }: { task: Task; index: number; now: Date }) {
  const due = formatDue(task.due, now);
  const client = plainLanguage(task.client);
  const note = plainLanguage(task.note);
  const strong = task.priority === 1;
  return (
    <li
      className="mc-rise grid grid-cols-[auto_1fr] items-center gap-x-4 border-b border-[color:var(--tv-secondary)]/15 py-1.5 last:border-0 lg:grid-cols-[auto_minmax(0,1fr)_auto] lg:gap-x-[1.1vw] lg:py-[0.45vh]"
      style={{ animationDelay: `${index * 60}ms` }}
      data-testid={`row-task-${task.id}`}
    >
      <span
        className={cn(
          'grid h-8 min-w-8 place-items-center rounded-md px-2 font-mono text-sm font-medium lg:h-[2.1vw] lg:min-w-[2.1vw] lg:text-[0.95vw]',
          strong
            ? 'bg-[var(--tv-heading)] text-[color:var(--tv-ink)]'
            : task.priority === 2
              ? 'border-2 border-[color:var(--tv-heading)] text-[color:var(--tv-heading)]'
              : 'border border-[color:var(--tv-secondary)] text-[color:var(--tv-muted)]',
        )}
        data-testid={`badge-priority-${task.id}`}
        aria-label={`Priority ${task.priority}`}
      >
        P{task.priority}
      </span>
      <div className="min-w-0">
        <div className="tv-title break-words font-display font-extrabold lg:truncate" data-testid={`text-task-title-${task.id}`}>
          {plainLanguage(task.title)}
        </div>
        {(client || note) && (
          <div className="tv-meta break-words tv-muted lg:truncate">
            {client && (
              <span className="text-[color:var(--tv-soft)]" data-testid={`text-task-client-${task.id}`}>
                {client}
              </span>
            )}
            {client && note && <span className="mx-2">/</span>}
            {note && <span data-testid={`text-task-note-${task.id}`}>{note}</span>}
          </div>
        )}
      </div>
      {due && (
        <span
          className={cn(
            'tv-meta col-start-2 whitespace-nowrap font-mono lg:col-start-3',
            due.overdue ? 'font-bold text-[color:var(--tv-danger)]' : 'tv-muted',
          )}
          data-testid={`text-task-due-${task.id}`}
        >
          {due.text}
        </span>
      )}
    </li>
  );
}

function Gate({
  icon,
  title,
  body,
  action,
}: {
  icon: ReactNode;
  title: string;
  body: string;
  action: { label: string; onClick: () => void; testId: string };
}) {
  return (
    <div className="grid flex-1 place-items-center px-5 py-10">
      <div className="mc-rise w-full max-w-md rounded-2xl border border-[color:var(--tv-secondary)]/40 bg-card px-8 py-10 text-center">
        <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-[var(--tv-fill)] text-[color:var(--tv-fill-ink)]">{icon}</div>
        <h2 className="mt-4 font-display text-3xl font-extrabold tv-h">{title}</h2>
        <p className="mt-2 tv-muted">{body}</p>
        <button
          type="button"
          data-testid={action.testId}
          onClick={action.onClick}
          className="mt-6 h-14 w-full rounded-xl bg-[var(--tv-heading)] font-bold text-[color:var(--tv-ink)] active:scale-[0.99]"
        >
          {action.label}
        </button>
      </div>
    </div>
  );
}

function Skeleton() {
  return (
    <div className="flex-1 space-y-4 px-5 py-6 lg:px-[2.5vw]" data-testid="status-loading">
      {[0, 1, 2, 3, 4].map((i) => (
        <div key={i} className="mc-skel h-12 rounded-lg" />
      ))}
      <div className="grid grid-cols-1 gap-6 pt-4 md:grid-cols-2 2xl:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="mc-skel h-64 rounded-2xl" />
        ))}
      </div>
    </div>
  );
}
