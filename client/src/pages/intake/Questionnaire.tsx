// The staff and client questionnaires share the same labeled controls and compact action rows.
import { ChoiceField } from '@/components/ui/choice-field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { peerLabel, peerRow } from '@/components/ui/peer-row';
import { cn } from '@/lib/utils';
import { scrollPageTop } from '@/lib/scroll-page';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { answerText, EARLIER_ANSWER, isAnswered, QUESTIONS, SECTIONS, SENSITIVE_IDS, sectionCompletion, type Answer, type Answers, type Question, type Section } from '@shared/intake/logic';
import './intake.css';

export { SECTIONS };
export type { Answer, Answers, Section };

type Patch = Record<string, Answer | null>;

/** The section titles and descriptions are stored lower case (as in the Replit app); show them in sentence case. */
export const sentence = (s: string) => s.replace(/(^|[.!?]\s+\(?)([a-z])/g, (_m, p: string, c: string) => p + c.toUpperCase());

/**
 * Saves 400 ms after the last change, per question. "saved" shows only when the server confirmed
 * (audit A-INT-06); pending edits are flushed before switching intakes and when the page is hidden
 * (audit A-INT-05); a failed save is kept and retried.
 */
export function useAutosave(save: (patch: Patch, opts?: { keepalive?: boolean }) => Promise<void>) {
  const pending = useRef<Patch>({});
  const timer = useRef<number | null>(null);
  const flashTimer = useRef<number | null>(null);
  const [status, setStatus] = useState<'idle' | 'saved' | 'error'>('idle');
  const inFlight = useRef<Promise<boolean> | null>(null);
  const mounted = useRef(true);

  const flash = useCallback((s: 'saved' | 'error') => {
    if (!mounted.current) return;
    setStatus(s);
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
    if (s === 'saved') flashTimer.current = window.setTimeout(() => setStatus('idle'), 1200);
  }, []);

  // Each questionnaire is keyed by its record. A switch must join any outstanding
  // request, then save edits typed while it ran, without racing a second PATCH.
  const flush = useCallback(async (opts?: { keepalive?: boolean }): Promise<boolean> => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    while (inFlight.current || Object.keys(pending.current).length) {
      if (!inFlight.current) {
        const batch = pending.current;
        pending.current = {};
        inFlight.current = save(batch, opts).then(() => {
          if (!Object.keys(pending.current).length) flash('saved');
          return true;
        }, (err: unknown) => {
          pending.current = { ...batch, ...pending.current };
          flash('error');
          const code = (err as { status?: number })?.status ?? 0;
          if (mounted.current && (!code || code >= 500 || code === 429)) {
            if (timer.current) window.clearTimeout(timer.current);
            timer.current = window.setTimeout(() => void flush(), 3000);
          }
          return false;
        }).finally(() => { inFlight.current = null; });
      }
      if (!(await inFlight.current)) return false;
    }
    return true;
  }, [flash, save]);

  const queue = useCallback((qid: string, answer: Answer | null) => {
    pending.current[qid] = answer;
    setStatus('idle');
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), 400);
  }, [flush]);

  useEffect(() => {
    mounted.current = true;
    const onHide = () => void flush({ keepalive: true });
    window.addEventListener('pagehide', onHide);
    const onVis = () => document.visibilityState === 'hidden' && onHide();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      mounted.current = false;
      if (flashTimer.current) window.clearTimeout(flashTimer.current);
      if (timer.current) onHide();
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [flush]);

  return { queue, flush, status, flash };
}

export async function sendJson(method: string, url: string, body: unknown, keepalive = false) {
  const res = await fetch(url, { method, credentials: 'same-origin', keepalive, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw Object.assign(new Error(data?.error ?? `Request failed (${res.status})`), { status: res.status });
  }
  return res.json().catch(() => null);
}

export function Sidebar({ open, children, sections, answers, sectionIndex, onSection, onClose, footer }: {
  open: boolean; children: ReactNode; sections: Section[]; answers: Answers; sectionIndex: number; onSection: (i: number) => void; footer: ReactNode;
  onClose?: () => void;
}) {
  let answered = 0;
  let total = 0;
  for (const s of sections) {
    const c = sectionCompletion(s, answers);
    answered += c.answered;
    total += c.total;
  }
  const pct = total ? Math.round((answered / total) * 100) : 0;
  const next = sections.map((_, i) => (sectionIndex + i + 1) % sections.length).find(index => {
    const progress = sectionCompletion(sections[index], answers);
    return index !== sectionIndex && progress.answered < progress.total;
  });
  return (
    <aside id="intake-sections" aria-label="Intake sections" inert={!!onClose && !open}
      className={'sidebar' + (open ? ' open' : '')} data-testid="intake-sidebar"
      onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) onClose?.(); }}>
      {open && onClose && (
        <div className="sections-heading">
          <strong>Sections</strong>
          <Button type="button" autoFocus size="sm" variant="outline" aria-label="Close sections" onClick={onClose}>Close</Button>
        </div>
      )}
      {children}
      <div className="progress" data-testid="text-intake-progress">
        <span>{pct}</span>% answered
        <div className="progress-bar"><div className="progress-bar-fill" style={{ width: pct + '%' }} /></div>
      </div>
      {next != null && <Button type="button" size="sm" className="shrink-0 whitespace-normal" onClick={() => onSection(next)}>Next incomplete section →</Button>}
      <ul className="nav">
        {sections.map((sec, i) => {
          const c = sectionCompletion(sec, answers);
          return (
            <li key={sec.id}>
              <Button type="button" surface="section-step"
                aria-current={i === sectionIndex ? 'step' : undefined} onClick={() => onSection(i)} data-testid={`nav-intake-${sec.id}`}>
                <span className="nav-num">{SECTIONS.indexOf(sec) + 1}</span>
                <span className="nav-label">{sentence(sec.title)}</span>
                <span className="nav-check">{c.answered}/{c.total}</span>
              </Button>
            </li>
          );
        })}
      </ul>
      <div className="sidebar-footer">{footer}</div>
    </aside>
  );
}

/** The page's one title: the intake's name (or "Intake" when none is open), like PageHeader elsewhere. */
export function Header({ name }: { name: string | null }) {
  return (
    <div className="header">
      <h1 data-testid="text-intake-name">{name ?? 'Intake'}</h1>
      <p className="lede">Site intake: every question to answer before a quote, a plan or a promise.</p>
    </div>
  );
}

export function SectionsView({ sections, sectionIndex, answers, onAnswer, onSection, readOnly, secretsHidden, secretsDisabled, notesField, showClientNotes }: {
  sections: Section[]; sectionIndex: number; answers: Answers; onAnswer: (qid: string, a: Answer) => void; onSection: (i: number) => void;
  readOnly?: boolean; secretsHidden?: boolean; secretsDisabled?: boolean; notesField: 'notes' | 'clientNotes'; showClientNotes?: boolean;
}) {
  const [openNotes, setOpenNotes] = useState<Set<string>>(new Set());
  const toggle = (qid: string) => setOpenNotes((prev) => {
    const next = new Set(prev);
    if (next.has(qid)) next.delete(qid);
    else next.add(qid);
    return next;
  });
  return (
    <>
      {sections.map((sec, i) => (
        <div key={sec.id} className={'section' + (i === sectionIndex ? ' active' : '')} data-testid={`section-${sec.id}`}>
          <div className="section-header">
            <span className="section-num">{SECTIONS.indexOf(sec) + 1}.</span>
            <h2 className="section-title">{sentence(sec.title)}</h2>
          </div>
          <p className="section-desc">{sentence(sec.desc)}</p>
          <div className="questions">
            {sec.questions.map((q) => (
              <QuestionView
                key={q.id} q={q} answer={answers[q.id]} answers={answers}
                onChange={(patch) => onAnswer(q.id, { ...answers[q.id], ...patch })}
                notesOpen={openNotes.has(q.id)} onToggleNotes={() => toggle(q.id)}
                readOnly={readOnly} locked={SENSITIVE_IDS.has(q.id) ? (secretsHidden ? 'hidden' : secretsDisabled ? 'off' : undefined) : undefined} notesField={notesField} showClientNotes={showClientNotes}
              />
            ))}
          </div>
        </div>
      ))}
      <div className="nav-buttons">
        <Button variant="outline" size="sm" disabled={sectionIndex === 0} onClick={() => onSection(Math.max(0, sectionIndex - 1))} data-testid="button-intake-previous">Previous</Button>
        <Button size="sm" disabled={sectionIndex === sections.length - 1} onClick={() => onSection(Math.min(sections.length - 1, sectionIndex + 1))} data-testid="button-intake-next">Next</Button>
      </div>
    </>
  );
}

// A week is always one row. Longer phrases need fewer columns than equipment names.
function answerGrid(id: Question['id']) {
  if (id === 'days_allowed') return peerRow('fill');
  if (id === 'pets') return peerRow('wrap');
  if (id === 'floor_construction' || id === 'exterior_material' || id === 'smart_home_platforms') {
    return cn(peerRow('columns'), 'grid-cols-2 @xs:grid-cols-3 @lg:grid-cols-4', id === 'smart_home_platforms' && '@2xl:grid-cols-5');
  }
  return cn(peerRow('columns'), 'grid-cols-2 @md:grid-cols-3 @2xl:grid-cols-4');
}

function QuestionView({ q, answer, answers, onChange, notesOpen, onToggleNotes, readOnly, locked, notesField, showClientNotes }: {
  q: Question; answer?: Answer; answers: Answers; onChange: (patch: Partial<Answer>) => void; notesOpen: boolean; onToggleNotes: () => void;
  readOnly?: boolean; locked?: 'hidden' | 'off'; notesField: 'notes' | 'clientNotes'; showClientNotes?: boolean;
}) {
  const a = answer || {};
  const isOther = q.type !== 'multi' && a.value === 'Other';
  const earlierId = EARLIER_ANSWER[q.id];
  const earlier = earlierId ? answers[earlierId] : undefined;
  const earlierQ = earlierId ? QUESTIONS.get(earlierId) : undefined;
  const notes = a[notesField] ?? '';
  const density = notesField === 'notes' ? 'compact' : 'standard';
  const field = {
    id: 'intake-question-' + q.id,
    'aria-describedby': q.hint ? 'intake-hint-' + q.id : undefined,
    value: a.value || '',
    disabled: readOnly,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => onChange({ value: e.target.value }),
    'data-testid': 'input-' + q.id,
  };
  return (
    <div className={cn('question', q.type === 'multi' && '@container')} data-testid={`question-${q.id}`}>
      {q.type === 'multi' || locked
        ? <div id={field.id} className="q-label">{q.label}</div>
        : <label htmlFor={field.id} className="q-label">{q.label}</label>}
      {q.hint && <div id={field['aria-describedby']} className="q-hint">{q.hint}</div>}
      {earlierQ && isAnswered(earlierQ, earlier) && <div className="q-earlier">Asked earlier: {answerText(earlierQ, earlier)}</div>}

      {locked ? (
        <div className="q-locked" data-testid={`locked-${q.id}`}>
          {locked === 'hidden' ? 'Hidden: codes and passwords need intake edit access.' : 'Codes and passwords are switched off until the encryption key is set up.'}
        </div>
      ) : (
        <>
          {q.type === 'text' && <Input {...field} type="text" placeholder={q.placeholder} density={density} />}
          {q.type === 'textarea' && <Textarea {...field} placeholder={q.placeholder} className="resize-y" />}
          {q.type === 'select' && (
            <ChoiceField {...field} density={density} className="w-full">
              <option value="">—</option>
              {q.options?.map((opt) => <option key={opt} value={opt}>{opt}</option>)}
              <option value="Other">Other (specify)</option>
            </ChoiceField>
          )}
          {q.type === 'multi' && (
            <div className={cn('mt-1 gap-1', answerGrid(q.id))}
              role="group" aria-labelledby={field.id} aria-describedby={field['aria-describedby']}>
              {q.options?.map((opt) => {
                const selected = a.values?.includes(opt) ?? false;
                const weekday = q.id === 'days_allowed';
                return (
                  <Button
                    key={opt}
                    type="button"
                    size="sm"
                    variant={selected ? 'default' : 'outline'}
                    disabled={readOnly}
                    inset={weekday ? 'flush' : 'tight'}
                    aria-label={weekday ? opt : undefined}
                    className={peerLabel}
                    role="checkbox"
                    aria-checked={selected}
                    onClick={() => {
                      if (readOnly) return;
                      const current = a.values || [];
                      onChange({ values: selected ? current.filter((v) => v !== opt) : [...current, opt] });
                    }}
                  >
                    {weekday ? <span>{opt.slice(0, 3)}<span className="hidden @2xl:inline print:inline">{opt.slice(3)}</span></span> : opt}
                  </Button>
                );
              })}
            </div>
          )}
          {(q.type === 'multi' || (q.type === 'select' && isOther)) && (
            <div className="q-other">
              <label className="mb-1.5 block text-xs text-muted-foreground" htmlFor={field.id + '-other'}>Other (specify)</label>
              <Input density={density} id={field.id + '-other'} aria-label={'Other (specify) for ' + q.label} type="text" value={a.other || ''} disabled={readOnly} onChange={(e) => onChange({ other: e.target.value })} data-testid={`other-${q.id}`} />
            </div>
          )}
        </>
      )}

      {!locked && (
        <div className="q-notes">
          {(!readOnly || notes.trim()) && (
            <Button type="button" variant="link" size="inline" className="q-notes-toggle" aria-expanded={notesOpen}
              aria-label={(notesOpen ? 'Hide note' : notes.trim() ? 'Show note' : 'Add a note') + ' for ' + q.label}
              onClick={onToggleNotes} data-testid={`notes-toggle-${q.id}`}>
              {notesOpen ? 'Hide note' : notes.trim() ? 'Show note' : 'Add a note'}
            </Button>
          )}
          {notesOpen && (
            <Textarea aria-label={'Note for ' + q.label} className="q-notes-input mt-1.5 min-h-12 resize-y" placeholder="Any context, exceptions or details to remember…" value={notes} disabled={readOnly} onChange={(e) => onChange({ [notesField]: e.target.value })} data-testid={`notes-${q.id}`} />
          )}
          {notes.trim() && <div className="q-notes-print">Notes: {notes}</div>}
          {showClientNotes && a.clientNotes?.trim() && <div className="q-hint" data-testid={`client-notes-${q.id}`}>Client's note: {a.clientNotes}</div>}
        </div>
      )}
    </div>
  );
}

export function StatusTags({ status, message }: { status: 'idle' | 'saved' | 'error'; message?: string }) {
  return (
    <>
      <div className={'save-indicator' + (status === 'saved' ? ' show' : '')} data-testid="text-intake-saved">{message ?? 'Saved'}</div>
      {status === 'error' && <div className="error-indicator" role="alert" data-testid="text-intake-error">Not saved. Please try again.</div>}
    </>
  );
}

/** Scroll to the top and close the phone drawer when the section changes (INT-017). */
export function useSection() {
  const [sectionIndex, setSectionIndex] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const sectionsButton = useRef<HTMLButtonElement>(null);
  const [compact, setCompact] = useState(() => window.matchMedia('(max-width: 880px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 880px)');
    const resize = () => {
      setCompact(media.matches);
      if (!media.matches) setSidebarOpen(false);
    };
    media.addEventListener('change', resize);
    return () => media.removeEventListener('change', resize);
  }, [setSidebarOpen]);
  function closeSections() {
    setSidebarOpen(false);
    requestAnimationFrame(() => sectionsButton.current?.focus({ preventScroll: true }));
  }
  const goto = (i: number) => {
    setSectionIndex(i);
    setSidebarOpen(false);
    scrollPageTop('smooth');
  };
  return { sectionIndex, setSectionIndex, sidebarOpen, setSidebarOpen, goto, sectionsButton, compact, closeSections };
}
