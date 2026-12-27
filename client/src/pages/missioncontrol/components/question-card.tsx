// Mission Control: the app's `src/components/question-card.tsx`. ProTech OS changes (marked "ProTech OS:"):
//  - A-MC-05: an answer to a question that was already answered (e.g. in the Grok chat) shows "Already answered",
//    not "Sent"
//  - A-MC-04: a question Grok closed while Ben was answering shows "This question was closed by Grok" instead of a
//    retry bar that can never succeed
//  - an answer receipt distinguishes local storage from webhook acknowledgement
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AnswerResult, Question, QuestionDelivery } from '@shared/missioncontrol/api';
import { ASK_MORE } from '@shared/missioncontrol/api';
import { Check, PenLine, RotateCw } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { plainLanguage, plainOrOriginal } from '../lib/plain-language';
import { toast } from '@/hooks/use-toast';
import { answerReceipt, staleQuestionToast } from '../lib/answer-receipt';
import { McError } from '../lib/api';

export type SendAnswer = (questionId: string, answer: string, questionVersion?: string) => Promise<AnswerResult>;

type Phase = 'idle' | 'sending' | 'saved' | 'failed' | 'pending' | 'already' | 'closed' | QuestionDelivery;
const DONE_TEXT: Partial<Record<Phase, string>> = { saved: 'Saved', already: 'Already answered', ...answerReceipt };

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
  onDone: (question: Question) => void;
  onSend: SendAnswer;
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
  const [answer, setAnswer] = useState('');
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [clamped, setClamped] = useState(false);
  const textRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    setPhase((p) => {
      if (p === 'sending' || DONE_TEXT[p] || p === 'closed') return p;
      if (la?.status === 'failed') return 'failed';
      if (la?.status === 'pending') return 'pending';
      return p === 'failed' ? p : 'idle';
    });
  }, [la?.status]);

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
      const result = await sendRef.current(question.question_id, text, question.questionVersion);
      if (!result?.ok) throw new Error('Answer unconfirmed');
      setPhase(result.already_answered ? 'already' : result.delivery ?? (result.held ? 'held' : 'saved'));
      setTimeout(() => {
        onDoneRef.current(question);
        settledRef.current?.();
      }, result.delivery || result.held ? 3000 : 1400);
    } catch (error) {
      if (error instanceof McError && error.status === 409 && error.data?.code === 'stale_question') {
        setAnswer('');
        setDraft('');
        setTyping(false);
        setPhase('idle');
        toast(staleQuestionToast);
        settledRef.current?.();
        return;
      }
      // ProTech OS (A-MC-04): Grok closed the question; a retry would never succeed.
      if (error instanceof McError && error.status === 404) {
        setPhase('closed');
        setTimeout(() => {
          onDoneRef.current(question);
          settledRef.current?.();
        }, 4000);
        return;
      }
      setPhase('failed');
      settledRef.current?.();
    }
  };

  const done = !!DONE_TEXT[phase];
  const caution = phase === 'held' || phase === 'not_sent' || phase === 'uncertain';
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
        done && 'scale-[0.98]',
        phase === 'failed' && 'border-destructive/60',
      )}
    >
      <span
        className={cn(
          'absolute inset-y-0 left-0 w-1.5',
          phase === 'failed' || phase === 'closed' ? 'bg-destructive' : caution ? 'bg-warn' : 'bg-[var(--tv-heading)]',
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
            role="status"
            className={cn('tv-btn mt-3 flex min-h-10 items-center justify-center gap-2 rounded-lg px-3 py-2 text-center font-bold',
              caution ? 'bg-warn-soft text-warn' : 'bg-secondary text-secondary-foreground')}
            data-testid={tid(`status-${phase}-${id}`)}
          >
            {!caution && <Check aria-hidden className="size-icon shrink-0" />} {DONE_TEXT[phase]}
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
                  {phase === 'sending' ? <>Sending: <span className="font-medium">{shownAnswer}</span></> : 'Delivery pending'}
                </span>
              </div>
            )}
            {phase === 'failed' && (
              <Button
                type="button"
                variant="outline"
                data-testid={tid(`button-check-${id}`)}
                onClick={() => settledRef.current?.()}
                className="mt-2.5 w-full justify-start text-left"
              >
                <RotateCw className="h-4 w-4 shrink-0" />
                <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">Answer unconfirmed · Refresh</span>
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
