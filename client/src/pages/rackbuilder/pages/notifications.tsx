import { useState } from 'react';
import { Link } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { BellOff, Check } from 'lucide-react';
import { getListChangeNotificationsQueryKey, useListChangeNotifications, useReadChangeNotification } from '@/pages/rackbuilder/api';
import { ErrorBox, SkeletonRows, Tag } from '@/pages/rackbuilder/components/projects/bits';
import { useToast } from '@/hooks/use-toast';
import { errMessage, fmtWhen } from '@/pages/rackbuilder/lib/projects/adapters';
import { cn } from '@/lib/utils';

export default function NotificationsPage() {
  const q = useListChangeNotifications();
  const read = useReadChangeNotification();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [filter, setFilter] = useState<'unread' | 'all'>('unread');
  const [busy, setBusy] = useState<string | null>(null);
  const items = [...(q.data ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const shown = filter === 'unread' ? items.filter((n) => !n.readAt) : items;
  const unread = items.filter((n) => !n.readAt).length;

  const markRead = (id: string) => {
    setBusy(id);
    read.mutate({ id }, {
      onSuccess: () => qc.invalidateQueries({ queryKey: getListChangeNotificationsQueryKey() }),
      onError: (e) => toast({ title: 'Not marked read', description: errMessage(e), variant: 'destructive' }),
      onSettled: () => setBusy(null),
    });
  };

  return (
    <div className="max-w-4xl">
      <p className="page-eyebrow">Admin alerts</p>
      <h1 className="page-title mt-1">As-built changes to approved racks</h1>
      <p className="text-[13px] text-muted-foreground mt-1">Each entry is a new version saved after approval. The approved snapshot itself never changes.</p>

      <div className="mt-4 seg text-[12.5px]" role="tablist">
        {(['unread', 'all'] as const).map((f) => (
          <button key={f} role="tab" aria-selected={filter === f} onClick={() => setFilter(f)} className={cn('h-7 px-2.5 rounded', filter === f ? 'bg-accent text-accent-foreground font-medium' : 'text-muted-foreground')} data-testid={`tab-notifications-${f}`}>
            {f === 'unread' ? `Unread (${unread})` : `All (${items.length})`}
          </button>
        ))}
      </div>

      <div className="mt-3">
        {q.isLoading ? <SkeletonRows n={4} /> : q.isError ? <ErrorBox message={`Alerts could not load: ${errMessage(q.error)}`} onRetry={() => q.refetch()} /> : shown.length === 0 ? (
          <div className="empty-state px-6 py-10 text-center text-[13px]">
            <BellOff className="h-5 w-5 mx-auto text-muted-foreground" />
            <p className="mt-2 font-medium">{filter === 'unread' ? 'Nothing unread.' : 'No as-built changes recorded yet.'}</p>
          </div>
        ) : (
          <div className="list-surface border overflow-hidden">
            {shown.map((n) => (
              <div key={n.id} className={cn('flex flex-wrap items-center gap-3 px-4 py-2.5 border-b last:border-b-0', !n.readAt && 'bg-accent/40')} data-testid={`row-notification-${n.id}`}>
                <span className={cn('h-2 w-2 rounded-full', n.readAt ? 'bg-transparent' : 'bg-primary')} aria-hidden />
                <div className="flex-1 min-w-[220px] text-[13px]">
                  <span className="font-medium">{n.actorEmail || n.actorId}</span> saved <Tag tone="warn">v{n.version}</Tag> after approved <Tag tone="ok">v{n.approvedVersion}</Tag>
                  <div className="text-[11.5px] text-muted-foreground">{fmtWhen(n.createdAt)}{n.readAt ? ` · read ${fmtWhen(n.readAt)}` : ''}</div>
                </div>
                <Link href={`/projects/${n.projectId}/racks/${n.rackId}`} className="h-7 px-2 rounded border text-[12px] inline-flex items-center hover:bg-muted" data-testid={`link-notification-rack-${n.id}`}>Open rack</Link>
                {!n.readAt && (
                  <button onClick={() => markRead(n.id)} disabled={busy === n.id} className="h-7 px-2 rounded border text-[12px] inline-flex items-center gap-1 hover:bg-muted disabled:opacity-40" data-testid={`button-read-notification-${n.id}`}>
                    <Check className="h-3 w-3" /> Mark read
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
