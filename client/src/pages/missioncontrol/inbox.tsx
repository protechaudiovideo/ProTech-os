// Mission Control: the app's `src/pages/inbox.tsx`, the live container (queries, answers, sync) of what a TV or wall
// screen shows (D-30b). ProTech OS changes:
//  - only a device screen opens it: the copy inside the ProTech OS shell was removed (cut list A5, Ben Dec 14 2026);
//    people answer the same questions in the main Inbox (/inbox)
//  - "Sign in" goes to the ProTech OS login; "Log out" / "Switch account" end the screen's login
//  - calls go to /api/missioncontrol/... through the module's small fetch helper instead of the Orval client
//  - a sync request saved while ProTech OS sending is off shows as saved
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AnswerResult, QuestionList, SyncResult, TaskList } from '@shared/missioncontrol/api';
import { useAuth } from '@/hooks/use-auth';
import { TvDashboard, type DashboardView, type SyncState } from './components/tv-dashboard';
import { McError, mcFetch } from './lib/api';

const QUESTIONS_KEY = ['missioncontrol', 'questions'];
const TASKS_KEY = ['missioncontrol', 'tasks'];

function statusOf(err: unknown): number | undefined {
  return err instanceof McError ? err.status : undefined;
}

const retry = (count: number, err: unknown) => !(err instanceof McError && err.status < 500) && count < 2;

export async function signOut() {
  try {
    await mcFetch('POST', '/api/auth/logout', {});
  } finally {
    window.location.assign('/');
  }
}

/** LIVE container: auth + API calls. All rendering lives in TvDashboard. */
export default function Inbox() {
  const { user } = useAuth();
  const qc = useQueryClient();
  // MC-033: every 10 seconds and when the window regains focus.
  const q = useQuery<QuestionList>({
    queryKey: QUESTIONS_KEY, queryFn: () => mcFetch('GET', '/api/missioncontrol/questions'),
    refetchInterval: 10_000, refetchOnWindowFocus: true, staleTime: 0, retry,
  });
  const t = useQuery<TaskList>({
    queryKey: TASKS_KEY, queryFn: () => mcFetch('GET', '/api/missioncontrol/tasks'),
    refetchInterval: 10_000, refetchOnWindowFocus: true, staleTime: 0, retry,
  });

  const [syncing, setSyncing] = useState(false);
  const syncInFlight = useRef(false);
  const [syncState, setSyncState] = useState<SyncState>(null);
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    if (syncState?.kind !== 'limited') return;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [syncState]);

  const syncWithGrok = async () => {
    void q.refetch();
    void t.refetch();
    if (syncInFlight.current) return;
    syncInFlight.current = true;
    setSyncing(true);
    try {
      const result = await mcFetch<SyncResult>('POST', '/api/missioncontrol/sync-request', {});
      setSyncState(result.held ? { kind: 'held', at: result.requested_at! } : { kind: 'sent', at: result.requested_at! });
    } catch (error) {
      const data = error instanceof McError ? (error.data as { requested_at?: unknown; retry_after_seconds?: unknown } | null) : null;
      if (statusOf(error) === 429 && typeof data?.requested_at === 'string' && typeof data.retry_after_seconds === 'number') {
        const now = Date.now();
        setClock(now);
        setSyncState({ kind: 'limited', at: data.requested_at, until: now + data.retry_after_seconds * 1000 });
      } else setSyncState({ kind: 'failed' });
    } finally {
      syncInFlight.current = false;
      setSyncing(false);
    }
  };

  const onSendAnswer = useCallback(
    (question_id: string, answer: string, questionVersion?: string) =>
      mcFetch<AnswerResult>('POST', '/api/missioncontrol/answer', { question_id, answer, questionVersion }),
    [],
  );
  const onAnswerSettled = useCallback(() => {
    void qc.invalidateQueries({ queryKey: QUESTIONS_KEY });
  }, [qc]);

  const status = statusOf(q.error);
  const view: DashboardView =
    q.isLoading ? 'loading'
      : status === 401 ? 'login'
        : status === 403 ? 'forbidden'
          : q.isError ? 'error'
            : 'ready';

  return (
    <TvDashboard
      delivery={q.data?.delivery}
      view={view}
      userName={user ? (user.kind === 'device' ? user.name : user.name.split(/\s+/)[0]) : null}
      showLogout={Boolean(user)}
      onLogin={() => window.location.assign('/login')}
      onLogout={() => void signOut()}
      onRetryLoad={() => void q.refetch()}
      syncing={syncing}
      fetching={q.isFetching || t.isFetching}
      syncState={syncState}
      syncNow={clock}
      onSync={() => void syncWithGrok()}
      lastPushAt={q.data?.last_push_at}
      tasks={t.data?.tasks}
      tasksLoading={t.isLoading}
      tasksError={t.isError && !t.data}
      onRetryTasks={() => void t.refetch()}
      open={q.data?.open ?? []}
      older={q.data?.older ?? []}
      onSendAnswer={onSendAnswer}
      onAnswerSettled={onAnswerSettled}
    />
  );
}
