import { lazy, Suspense, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocation, useSearch } from 'wouter';
import { FileText, Video } from 'lucide-react';
import type { SessionIndex } from '@shared/connect';
import { ListGroup, ListRow, StatusBadge, useIsPhone } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { LayoutStack } from '@/components/ui/layout-stack';
import { get } from '@/lib/api';
import { pathFor, shortDate, status } from './session';

const NewSession = lazy(() => import('./NewSession'));
const Session = lazy(() => import('./SessionPanel'));

function Waiting() {
  return <DialogHeader>
    <DialogTitle>Working sessions</DialogTitle>
    <DialogDescription role="status">Checking access…</DialogDescription>
  </DialogHeader>;
}

function SessionList({ index, phone, choose }: {
  index: SessionIndex; phone: boolean; choose: (selection: string) => void;
}) {
  return <>
    <DialogHeader>
      <DialogTitle>{phone ? 'Session recaps' : 'Working sessions'}</DialogTitle>
      <DialogDescription>{index.job ? [index.job.name, index.job.address].join(' · ') : 'Private to session members'}</DialogDescription>
    </DialogHeader>
    {index.unavailable && <p role="status" className="text-warn">{index.unavailable}</p>}
    {!phone && index.canCreate && <div>
      <Button data-testid="connect-new" onClick={() => choose('new')}><Video />Start working session</Button>
    </div>}
    {index.sessions.length > 0 ? <ListGroup className="@container">
      {index.sessions.map(s => <ListRow key={s.id} testId={'connect-session-' + s.id} className="@max-2xs:gap-1 @max-2xs:px-2 @max-[14rem]:flex-col @max-[14rem]:items-start"
        title={<span className="whitespace-normal">{s.purpose}</span>}
        meta={<span className="whitespace-normal">{shortDate(s.createdAt)}</span>} onClick={() => choose(s.id)}
        end={<StatusBadge dot={false} wrap className="@max-2xs:max-w-22 @max-2xs:text-center @max-[14rem]:max-w-full" tone={s.capture === 'stop_required' ? 'danger' : s.recap === 'ready' ? 'ok' : 'neutral'}>
          {status(s)}
        </StatusBadge>} />)}
    </ListGroup> : !index.unavailable && <p className="text-ink-muted">No working sessions are available to you on this job.</p>}
    {phone && <p className="text-small text-ink-muted">Use a computer to join a call or review plans together.</p>}
  </>;
}

/** Mounted once in the job header. The active Kickoff tab supplies the initial purpose. */
export default function JobConnect({ jobId, userId, kickoff }: { jobId: string; userId: string; kickoff: boolean }) {
  const params = new URLSearchParams(useSearch());
  const linked = params.get('connect');
  const [, navigate] = useLocation();
  const phone = useIsPhone() || /iPhone|iPod|Android.+Mobile|Windows Phone/i.test(navigator.userAgent);
  const [selection, select] = useState<string | null>(linked);
  useEffect(() => { if (linked !== null) select(linked); }, [linked]);
  const base = pathFor(jobId);
  const { data, error, refetch } = useQuery<SessionIndex>({
    queryKey: [base, userId], queryFn: () => get(base), retry: false, gcTime: 0, staleTime: 0,
    refetchInterval: q => q.state.data?.enabled ? 15_000 : false,
  });
  const index = !error && data?.userId === userId ? data : undefined;
  const hasSessions = !!index?.sessions.length;
  const canCreate = !phone && index?.canCreate;
  const visible = hasSessions || (!phone && !!index?.enabled && (!!index.unavailable || !!canCreate));
  const open = selection !== null;
  const label = phone ? 'Session recaps' : canCreate && !hasSessions ? 'Start working session'
    : hasSessions ? 'Working sessions (' + index?.sessions.length + ')' : 'Working sessions';

  function choose(next: string | null) {
    if (linked !== null && next !== linked) {
      params.delete('connect');
      params.delete('candidate');
      navigate(window.location.pathname + (params.size ? '?' + params : ''), { replace: true });
    }
    select(next);
  }
  function back() {
    choose(hasSessions ? 'list' : null);
  }
  if (!visible && !open) return null;
  let body;
  if (!index) {
    body = error || data ? <DialogHeader>
      <DialogTitle>Working session unavailable</DialogTitle>
      <DialogDescription>Check the job and your signed-in account.</DialogDescription>
      <Button variant="link" size="inline" onClick={() => void refetch()}>Check again</Button>
    </DialogHeader> : <Waiting />;
  } else if (selection === 'new' && canCreate) {
    body = <NewSession index={index} kickoff={kickoff} onCancel={back} onCreated={id => {
      select(current => current === 'new' ? id : current);
      void refetch();
    }} />;
  } else if (selection !== null && selection !== 'list' && selection !== 'new') {
    body = <Session key={selection} index={index} jobId={jobId} id={selection} phone={phone}
      onBack={back} onChange={() => void refetch()} />;
  } else {
    body = <SessionList index={index} phone={phone} choose={choose} />;
  }
  return <Dialog open={open} onOpenChange={value => choose(value ? canCreate && !hasSessions ? 'new' : 'list' : null)}>
    {visible && <DialogTrigger asChild>
      <Button data-testid="connect-open" size="sm" variant="secondary" iconOnly={phone ? 'always' : undefined}
        aria-label={label} title={label}>
        {phone ? <FileText /> : <><Video />{label}</>}
      </Button>
    </DialogTrigger>}
    <DialogContent data-glass-off="" data-testid="connect-dialog" closeFirst className="max-w-xl"
      onInteractOutside={event => event.preventDefault()}>
      {index?.simulated && <div><StatusBadge tone="warn">Test · Simulated providers</StatusBadge></div>}
      <LayoutStack className="break-words text-control">
        <Suspense fallback={<Waiting />}>{body}</Suspense>
      </LayoutStack>
    </DialogContent>
  </Dialog>;
}
