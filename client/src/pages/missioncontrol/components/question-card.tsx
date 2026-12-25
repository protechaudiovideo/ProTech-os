// Mission Control: the app's `src/components/question-card.tsx`. ProTech OS changes (marked "ProTech OS:"):
//  - A-MC-05: an answer to a question that was already answered (e.g. in the Grok chat) shows "Already answered",
//    not "Sent"
//  - A-MC-04: a question Grok closed while Ben was answering shows "This question was closed by Grok" instead of a
//    retry bar that can never succeed
//  - an answer given while ProTech OS sending is off shows "Saved" (it goes to Grok once sending is switched on)
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AnswerResult, Question } from '@shared/missioncontrol/api';
import { ASK_MORE } from '@shared/missioncontrol/api';
import { Check, PenLine, RotateCw } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { plainLanguage, plainOrOriginal } from '../lib/plain-language';
import { McError } from '../lib/api';

// ProTech OS: 'already', 'held' and 'closed' (see above).
type Phase = 'idle' | 'sending' | 'sent' | 'failed' | 'pending' | 'already' | 'held' | 'closed';
const DONE_TEXT: Partial<Record<Phase, string>> = { sent: 'Sent', already: 'Already answered', held: 'Saved, sends to Grok when sending is on' };

/**
 * Presentational answer card. The parent supplies `onSend` (live: API mutation,
 * preview: local promise) and `onSettled` (live: refetch questions).
 * Raw option/answer strings are sent untouched; only display text is cleaned.
 */
export function QuestionCard({
  question,
  showClient = false,
  measuring = false,
  onInteractionChange,
  onDone,
  onSend,
  onSettled,
}: {
  question: Question;
  showClient?: boolean;
  measuring?: boolean;
  onInteractionChange?: (questionId: string, active: boolean) => void;
  onDone: (id: string) => void;
  onSend: (questionId: string, answer: string) => Promise<AnswerResult>;
  onSettled?: () => void;
}) {
  const sendRef = useRef(onSend);
  sendRef.current = onSend;
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  const settledRef = useRef(onSettled);
  settledRef.current = onSettled;
  const interactionRef = useRef(onInteractionChange);
  interactionRef.current = onInteractionChange;

  const la = question.last_attempt;
  const [phase, setPhase] = useState<Phase>(
    la?.status === 'failed' ? 'failed' : la?.status === 'pending' ? 'pending' : 'idle',
  );
  const [answer, setAnswer] = useState<string>(la && la.status !== 'sent' ? la.answer : '');
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [clamped, setClamped] = useState(false);
  const textRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    setPhase((p) => {
      if (p === 'sending' || p === 'sent' || p === 'already' || p === 'held' || p === 'closed') return p;
      if (la?.status === 'failed') return 'failed';
      if (la?.status === 'pending') return 'pending';
      return p === 'failed' ? p : 'idle';
    });
    if (la && la.status !== 'sent') setAnswer((a) => (a ? a : la.answer));
  }, [la?.status, la?.answer]);

  const id = question.question_id;
  const interacting = typing || expanded || phase === 'sending';
  useEffect(() => {
    if (measuring) return;
    interactionRef.current?.(id, interacting);
    return () => interactionRef.current?.(id, false);
  }, [id, interacting, measuring]);

  const cleanedQ = plainLanguage(question.q);
  useLayoutEffect(() => {
    if (measuring || expanded) return;
    const el = textRef.current;
    if (!el) return;
    const check = () => setClamped(el.scrollHeight > el.clientHeight + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [cleanedQ, expanded, measuring]);

  const fire = async (text: string) => {
    setAnswer(text);
    setPhase('sending');
    try {
      const result = await sendRef.current(question.question_id, text);
      setPhase(result?.already_answered ? 'already' : result?.held ? 'held' : 'sent');
      setTimeout(() => {
        onDoneRef.current(question.question_id);
        settledRef.current?.();
      }, 1400);
    } catch (error) {
      // ProTech OS (A-MC-04): Grok closed the question; a retry would never succeed.
      if (error instanceof McError && error.status === 404) {
        setPhase('closed');
        setTimeout(() => {
          onDoneRef.current(question.question_id);
          settledRef.current?.();
        }, 4000);
        return;
      }
      setPhase('failed');
    }
  };

  const done = phase === 'sent' || phase === 'already' || phase === 'held';
  const locked = phase === 'sending' || done || phase === 'pending' || phase === 'closed';
  const shownAnswer = answer ? plainOrOriginal(answer) : '';
  const cleanedClient = plainLanguage(question.client);
  const cleanedName = plainOrOriginal(question.name);
  const tid = (name: string) => (measuring ? undefined : name);

  return (
    <article
      data-testid={tid(`card-question-${id}`)}
      aria-busy={phase === 'sending'}
      className={cn(
        'relative overflow-hidden rounded-xl border border-[color:var(--tv-secondary)]/35 bg-card transition-[opacity,scale] duration-[var(--pt-results-enter)] ease-[var(--pt-ease-out)]',
        !measuring && 'mc-rise',
        done && 'scale-[0.98] opacity-60',
        phase === 'failed' && 'border-destructive/60',
      )}
    >
      <span
        className={cn(
          'absolute inset-y-0 left-0 w-1.5',
          phase === 'failed' || phase === 'closed' ? 'bg-destructive' : done ? 'bg-chart-3' : 'bg-[var(--tv-heading)]',
        )}
      />
      <div className="px-4 py-3 pl-5 lg:px-4 lg:py-3 lg:pl-5">
        {showClient && cleanedClient && (
          <div className="tv-label mb-1 truncate font-mono tv-h" data-testid={tid(`text-client-${id}`)}>
            {cleanedClient}
          </div>
        )}
        {/* TV pagination measures the collapsed card before truncation is known.
            Keep More on the title line so it cannot push a reply off screen. */}
        <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_auto]">
          <div
            className="tv-qname truncate font-bold text-[color:var(--tv-text)]"
            data-testid={tid(`text-name-${id}`)}
            title={cleanedName}
          >
            {cleanedName}
          </div>
          <p
            ref={textRef}
            className={cn(
              'tv-qtext mt-1 whitespace-pre-wrap break-words text-[color:var(--tv-text)]/95 lg:col-span-2',
              !expanded && 'line-clamp-3',
            )}
            data-testid={tid(`text-q-${id}`)}
          >
            {cleanedQ}
          </p>
          {!measuring && (clamped || expanded) && (
            <Button
              type="button"
              variant="link"
              size="inline"
              data-testid={tid(`button-more-${id}`)}
              aria-expanded={expanded}
              onClick={() => setExpanded((e) => !e)}
              className="mt-1 lg:col-start-2 lg:row-start-1 lg:ml-2 lg:mt-0 lg:self-center"
            >
              {expanded ? 'Less' : 'More'}
            </Button>
          )}
        </div>

        {done ? (
          <div
            className="tv-btn mt-3 flex min-h-10 items-center justify-center gap-2 rounded-lg bg-chart-3/15 px-3 py-2 font-bold text-chart-3"
            data-testid={tid(`status-${phase}-${id}`)}
          >
            <Check className="h-4 w-4" /> {DONE_TEXT[phase]}
          </div>
        ) : phase === 'closed' ? (
          <div
            className="tv-btn mt-3 flex min-h-10 items-center justify-center gap-2 rounded-lg bg-destructive/15 px-3 py-2 font-bold"
            data-testid={tid(`status-closed-${id}`)}
          >
            This question was closed by Grok
          </div>
        ) : (
          <>
            {(phase === 'pending' || phase === 'sending') && (
              <div
                className="tv-meta mt-2.5 flex items-center gap-2 rounded-lg bg-secondary px-3 py-1.5"
                data-testid={tid(`status-pending-${id}`)}
              >
                <span className="mc-pulse h-2 w-2 shrink-0 rounded-full bg-[var(--tv-heading)]" />
                <span className="min-w-0 truncate">
                  {phase === 'sending' ? 'Sending' : 'Delivery pending'}:{' '}
                  <span className="font-medium">{shownAnswer}</span>
                </span>
              </div>
            )}
            {phase === 'failed' && (
              <Button
                type="button"
                variant="destructive"
                data-testid={tid(`button-retry-${id}`)}
                onClick={() => fire(answer)}
                className="mt-2.5 min-h-10 w-full justify-start text-left text-danger"
              >
                <RotateCw className="h-4 w-4 shrink-0" />
                <span className="min-w-0 truncate">
                  Not sent, <span className="max-[360px]:sr-only">tap to </span>retry{shownAnswer ? `: ${shownAnswer}` : ''}
                </span>
              </Button>
            )}

            <fieldset
              disabled={locked}
              className={cn('mt-3 transition-opacity', locked && 'opacity-50')}
            >
              <div className="flex flex-wrap gap-2">
                {question.opts.map((o, i) => (
                  <Button
                    key={i}
                    type="button"
                    data-testid={tid(`button-option-${id}-${i}`)}
                    onClick={() => fire(o)}
                    variant="outline" className="max-w-full whitespace-normal text-left [overflow-wrap:anywhere]"
                  >
                    {phase === 'sending' && answer === o ? 'Sending…' : plainOrOriginal(o)}
                  </Button>
                ))}
                <Button
                  type="button"
                  data-testid={tid(`button-ask-more-${id}`)}
                  onClick={() => fire(ASK_MORE)}
                  variant="outline" className="max-w-full whitespace-normal text-left [overflow-wrap:anywhere]"
                >
                  {phase === 'sending' && answer === ASK_MORE ? 'Sending…' : 'I have a question'}
                </Button>
                {!typing && (
                  <Button
                    type="button"
                    data-testid={tid(`button-type-own-${id}`)}
                    onClick={() => setTyping(true)}
                    variant="outline" className="max-w-full whitespace-normal text-left [overflow-wrap:anywhere]"
                  >
                    <PenLine className="h-4 w-4 shrink-0" /> Type my own answer
                  </Button>
                )}
              </div>

              {typing && (
                <div className="mc-rise mt-2.5 space-y-2">
                  <Textarea
                    autoFocus
                    aria-label="Your answer"
                    data-testid={tid(`input-own-${id}`)}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    maxLength={5000}
                    rows={2}
                    placeholder="Your answer"
                    className="min-h-0 resize-y"
                  />
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      data-testid={tid(`button-cancel-own-${id}`)}
                      onClick={() => {
                        setTyping(false);
                        setDraft('');
                      }}
                      variant="outline" className="flex-1"
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      data-testid={tid(`button-send-own-${id}`)}
                      disabled={!draft.trim()}
                      onClick={() => fire(draft)}
                      className="flex-[2]"
                    >
                      Send
                    </Button>
                  </div>
                </div>
              )}
            </fieldset>
          </>
        )}
      </div>
    </article>
  );
}
