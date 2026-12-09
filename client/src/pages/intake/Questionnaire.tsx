// The intake questionnaire, ported from the Replit app's App.tsx (same markup and class names, so
// the layout is unchanged). Shared by the staff page and the client's link page.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { answerText, EARLIER_ANSWER, isAnswered, QUESTIONS, SECTIONS, SENSITIVE_IDS, sectionCompletion, type Answer, type Answers, type Question, type Section } from '@shared/intake/logic';
import './intake.css';

export { SECTIONS };
export type { Answer, Answers, Section };

type Patch = Record<string, Answer | null>;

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
  const saveRef = useRef(save);
  saveRef.current = save;

  const flash = useCallback((s: 'saved' | 'error') => {
    setStatus(s);
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
    if (s === 'saved') flashTimer.current = window.setTimeout(() => setStatus('idle'), 1200);
  }, []);

  const flush = useCallback(async (opts?: { keepalive?: boolean }) => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    const batch = pending.current;
    if (!Object.keys(batch).length) return;
    pending.current = {};
    try {
      await saveRef.current(batch, opts);
      flash('saved');
    } catch (err) {
      pending.current = { ...batch, ...pending.current };
      flash('error');
      // Network trouble and "too many requests" retry on their own; a refused save waits for the next edit.
      const status = (err as { status?: number }).status ?? 0;
      if (!status || status >= 500 || status === 429) timer.current = window.setTimeout(() => void flush(), 3000);
    }
  }, [flash]);

  const queue = useCallback((qid: string, answer: Answer | null) => {
    pending.current[qid] = answer;
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), 400);
  }, [flush]);

  useEffect(() => {
    const onHide = () => void flush({ keepalive: true });
    window.addEventListener('pagehide', onHide);
    const onVis = () => document.visibilityState === 'hidden' && onHide();
    document.addEventListener('visibilitychange', onVis);
    return () => {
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

export function Sidebar({ open, children, sections, answers, sectionIndex, onSection, footer }: {
  open: boolean; children: ReactNode; sections: Section[]; answers: Answers; sectionIndex: number; onSection: (i: number) => void; footer: ReactNode;
}) {
  let answered = 0;
  let total = 0;
  for (const s of sections) {
    const c = sectionCompletion(s, answers);
    answered += c.answered;
    total += c.total;
  }
  const pct = total ? Math.round((answered / total) * 100) : 0;
  return (
    <aside className={'sidebar' + (open ? ' open' : '')} data-testid="intake-sidebar">
      <div className="brand">elevate<span className="dot">.</span></div>
      <div className="brand-sub">project intake — phase 01</div>
      {children}
      <div className="progress" data-testid="text-intake-progress">
        progress · <span>{pct}</span>%
        <div className="progress-bar"><div className="progress-bar-fill" style={{ width: pct + '%' }} /></div>
      </div>
      <ul className="nav">
        {sections.map((sec, i) => {
          const c = sectionCompletion(sec, answers);
          return (
            <li key={sec.id} className={'nav-section' + (i === sectionIndex ? ' active' : '')} onClick={() => onSection(i)} data-testid={`nav-intake-${sec.id}`}>
              <span className="nav-num">{String(SECTIONS.indexOf(sec) + 1).padStart(2, '0')}</span>
              <span className="nav-label">{sec.title}</span>
              <span className="nav-check">{c.answered}/{c.total}</span>
            </li>
          );
        })}
      </ul>
      <div className="sidebar-footer">{footer}</div>
    </aside>
  );
}

export function Header({ name }: { name: string | null }) {
  return (
    <div className="header">
      <div className="header-meta">
        <span className="pill">phase 01</span>
        <span data-testid="text-intake-name">{name ?? '— no project —'}</span>
      </div>
      <h1>the <em>intake</em></h1>
      <p className="lede">a comprehensive site walkthrough — every question that needs an answer before a quote, a plan, or a promise.</p>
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
            <span className="section-num">{String(SECTIONS.indexOf(sec) + 1).padStart(2, '0')} —</span>
            <h2 className="section-title">{sec.title}</h2>
          </div>
          <p className="section-desc">{sec.desc}</p>
          <div className="questions">
            {sec.questions.map((q, qi) => (
              <QuestionView
                key={q.id} q={q} idx={qi + 1} secId={sec.id} answer={answers[q.id]} answers={answers}
                onChange={(patch) => onAnswer(q.id, { ...answers[q.id], ...patch })}
                notesOpen={openNotes.has(q.id)} onToggleNotes={() => toggle(q.id)}
                readOnly={readOnly} locked={SENSITIVE_IDS.has(q.id) ? (secretsHidden ? 'hidden' : secretsDisabled ? 'off' : undefined) : undefined} notesField={notesField} showClientNotes={showClientNotes}
              />
            ))}
          </div>
        </div>
      ))}
      <div className="nav-buttons">
        <button disabled={sectionIndex === 0} onClick={() => onSection(Math.max(0, sectionIndex - 1))} data-testid="button-intake-previous">← previous</button>
        <button disabled={sectionIndex === sections.length - 1} onClick={() => onSection(Math.min(sections.length - 1, sectionIndex + 1))} data-testid="button-intake-next">next →</button>
      </div>
    </>
  );
}

function QuestionView({ q, idx, secId, answer, answers, onChange, notesOpen, onToggleNotes, readOnly, locked, notesField, showClientNotes }: {
  q: Question; idx: number; secId: string; answer?: Answer; answers: Answers; onChange: (patch: Partial<Answer>) => void; notesOpen: boolean; onToggleNotes: () => void;
  readOnly?: boolean; locked?: 'hidden' | 'off'; notesField: 'notes' | 'clientNotes'; showClientNotes?: boolean;
}) {
  const a = answer || {};
  const isOther = q.type !== 'multi' && a.value === 'Other';
  const earlierId = EARLIER_ANSWER[q.id];
  const earlier = earlierId ? answers[earlierId] : undefined;
  const earlierQ = earlierId ? QUESTIONS.get(earlierId) : undefined;
  const notes = a[notesField] ?? '';
  return (
    <div className="question" data-testid={`question-${q.id}`}>
      <div className="q-label">
        <span className="q-num">{secId}.{String(idx).padStart(2, '0')}</span>
        <span>{q.label}</span>
      </div>
      {q.hint && <div className="q-hint">{q.hint}</div>}
      {earlierQ && isAnswered(earlierQ, earlier) && <div className="q-earlier">asked earlier: {answerText(earlierQ, earlier)}</div>}

      {locked ? (
        <div className="q-locked" data-testid={`locked-${q.id}`}>
          {locked === 'hidden' ? 'hidden — codes and passwords need intake edit access' : 'codes and passwords are switched off until the encryption key is set up'}
        </div>
      ) : (
        <>
          {q.type === 'text' && (
            <input className="q-input" type="text" placeholder={q.placeholder} value={a.value || ''} disabled={readOnly} onChange={(e) => onChange({ value: e.target.value })} data-testid={`input-${q.id}`} />
          )}
          {q.type === 'textarea' && (
            <textarea className="q-textarea" placeholder={q.placeholder} value={a.value || ''} disabled={readOnly} onChange={(e) => onChange({ value: e.target.value })} data-testid={`input-${q.id}`} />
          )}
          {q.type === 'select' && (
            <>
              <select className="q-select" value={a.value || ''} disabled={readOnly} onChange={(e) => onChange({ value: e.target.value })} data-testid={`input-${q.id}`}>
                <option value="">—</option>
                {q.options?.map((opt) => <option key={opt} value={opt}>{opt}</option>)}
                <option value="Other">Other (specify)</option>
              </select>
              {isOther && (
                <div className="q-other">
                  <div className="q-other-label">other — specify</div>
                  <input className="q-input" type="text" value={a.other || ''} disabled={readOnly} onChange={(e) => onChange({ other: e.target.value })} data-testid={`other-${q.id}`} />
                </div>
              )}
            </>
          )}
          {q.type === 'multi' && (
            <>
              <div className="q-multi">
                {q.options?.map((opt) => {
                  const selected = a.values?.includes(opt) ?? false;
                  return (
                    <span
                      key={opt}
                      className={'q-chip' + (selected ? ' selected' : '')}
                      role="checkbox"
                      aria-checked={selected}
                      onClick={() => {
                        if (readOnly) return;
                        const current = a.values || [];
                        onChange({ values: selected ? current.filter((v) => v !== opt) : [...current, opt] });
                      }}
                    >
                      {opt}
                    </span>
                  );
                })}
              </div>
              <div className="q-other">
                <div className="q-other-label">other — specify</div>
                <input className="q-input" type="text" value={a.other || ''} disabled={readOnly} onChange={(e) => onChange({ other: e.target.value })} data-testid={`other-${q.id}`} />
              </div>
            </>
          )}
        </>
      )}

      {!locked && (
        <div className="q-notes">
          <button className="q-notes-toggle" onClick={onToggleNotes} data-testid={`notes-toggle-${q.id}`}>{notesOpen ? '− hide notes' : '+ add notes'}</button>
          {notesOpen && (
            <textarea className="q-notes-input" placeholder="any context, exceptions, or details to remember…" value={notes} disabled={readOnly} onChange={(e) => onChange({ [notesField]: e.target.value })} data-testid={`notes-${q.id}`} />
          )}
          {notes.trim() && <div className="q-notes-print">notes: {notes}</div>}
          {showClientNotes && a.clientNotes?.trim() && <div className="q-hint" data-testid={`client-notes-${q.id}`}>client's note: {a.clientNotes}</div>}
        </div>
      )}
    </div>
  );
}

export function StatusTags({ status, message }: { status: 'idle' | 'saved' | 'error'; message?: string }) {
  return (
    <>
      <div className={'save-indicator' + (status === 'saved' ? ' show' : '')} data-testid="text-intake-saved">{message ?? 'saved'}</div>
      {status === 'error' && <div className="error-indicator" role="alert" data-testid="text-intake-error">not saved — retrying</div>}
    </>
  );
}

export function Modal({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog">{children}</div>
    </div>
  );
}

/** Scroll to the top and close the phone drawer when the section changes (INT-017). */
export function useSection() {
  const [sectionIndex, setSectionIndex] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const goto = (i: number) => {
    setSectionIndex(i);
    setSidebarOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  return { sectionIndex, setSectionIndex, sidebarOpen, setSidebarOpen, goto };
}
