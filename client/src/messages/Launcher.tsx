import { lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation } from 'wouter';
import { Expand, MessagesSquare, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { get } from '@/lib/api';
import { createPortal } from 'react-dom';

const Messages = lazy(() => import('./Messages'));
// A fresh app load can still have drafts from this tab before the chat chunk loads.
window.addEventListener('protech:messages-logout', () => {
  try {
    for (const key of Object.keys(sessionStorage)) if (key.startsWith('pt-chat-draft:')) sessionStorage.removeItem(key);
  } catch { /* Session storage unavailable. */ }
});

const badge = '/api/messages/badge';

export function MessageLauncher({ userId, compact }: { userId: string; compact: boolean }) {
  const [path, navigate] = useLocation();
  const [panel, setPanel] = useState(false);
  const [target, setTarget] = useState('/messages');
  const full = path === '/messages';
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const fullPageLink = useRef<HTMLAnchorElement>(null);
  const open = panel && !compact && !full;
  // The panel lives at the end of the document, outside the header's tab order.
  useLayoutEffect(() => {
    if (open) fullPageLink.current?.focus({ preventScroll: true });
  }, [open]);
  const closePanel = () => {
    setPanel(false);
    trigger.current?.focus({ preventScroll: true });
  };
  const {data, refetch} = useQuery({
    queryKey:[badge,userId], queryFn:() => get<{unread:number}>(badge),
    refetchInterval: panel || full ? 10_000 : 20_000, retry:false,
  });
  useEffect(() => {
    if (compact || full) setPanel(false);
  }, [compact,full]);
  useEffect(() => {
    const update = () => { void refetch(); };
    window.addEventListener('protech:messages-change', update);
    return () => window.removeEventListener('protech:messages-change', update);
  }, [refetch]);
  const unread = data?.unread ?? 0;
  return <>
    <Button ref={trigger} aria-expanded={compact || full ? undefined : open} aria-controls={open ? panelId : undefined}
      variant={full || panel ? 'secondary' : 'ghost'} size="icon" className="relative"
      data-testid="button-messages" aria-label={unread ? `Messages, ${unread} unread` : 'Messages'}
      title="Messages" onClick={() => compact || full ? navigate('/messages') : setPanel(!panel)}>
      <MessagesSquare />
      {unread > 0 && <span className="absolute right-0 top-0 min-w-4 rounded-full bg-destructive px-1 text-center text-label font-semibold leading-4 text-destructive-foreground">{unread > 99 ? '99+' : unread}</span>}
    </Button>
    {open && createPortal(
      <aside id={panelId} aria-label="Quick messages" data-testid="quick-messages"
        className="fixed bottom-0 right-0 top-[var(--shell-header-height)] z-40 flex w-104 max-w-full flex-col border-l border-line bg-surface shadow-lg"
        onKeyDown={event => {
          if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('[role=dialog],[role=menu]')) {
            event.preventDefault();
            closePanel();
          }
        }}>
        <div className="flex items-center gap-1 border-b border-line px-3 py-1">
          <Button size="sm" variant="ghost" asChild><Link ref={fullPageLink} href={target}><Expand />Full page</Link></Button>
          <Button size="icon" variant="ghost" className="ml-auto" aria-label="Close messages" onClick={closePanel}><X /></Button>
        </div>
        <Suspense fallback={<span role="status" className="p-4 text-small">Opening messages…</span>}>
          <Messages panel={target} onTarget={setTarget} />
        </Suspense>
      </aside>, document.body)}
  </>;
}
