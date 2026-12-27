import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
// One shared, read-only calendar connection per ProTech OS environment.
import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CircleAlert, Link2, RefreshCw, Unplug } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { useToast } from '@/hooks/use-toast';
import { ApiError, del, post, put } from '@/lib/api';
import { Tag } from '../clean-kit';

export interface CalendarConnection {
  ready: boolean;
  missing: string[];
  connected: boolean;
  email: string | null;
  connectedAt: string | null;
  connectedByName: string | null;
  calendars: Array<{ id: string; summary: string; primary: boolean; accessRole: string | null; selected: boolean }>;
  calendarIds: string[];
  defaultCalendarId: string | null;
  canWrite: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
}

const KEY = '/api/admin/integrations';
const BASE = `${KEY}/google-calendar`;
const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong.');
const when = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

/** What each ?calendar_error=… from the callback means. */
const CONNECT_ERRORS: Record<string, string> = {
  cancelled: 'Google sign-in was cancelled. Nothing was connected.',
  expired: 'The Google sign-in took too long. Press Connect Google Calendar again.',
  signed_out: 'You were signed out of ProTech OS during the Google sign-in. Sign in and press Connect again.',
  not_admin: 'Only the admin who pressed Connect can finish it. Sign in as that admin and try again.',
  not_configured: 'Google sign-in settings are missing.',
  google_failed: 'Google did not accept the sign-in. Check Calendar API access and try again.',
  no_refresh_token: 'Google did not give ProTech OS lasting access. Press Connect again and allow access.',
  scope_missing: 'Calendar access was not allowed on Google’s screen. Press Connect again and tick the calendar boxes.',
};

export function GoogleCalendarConnectionSection({ connection }: { connection: CalendarConnection }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const refresh = async () => {
    await Promise.all([KEY, '/api/admin/health'].map((key) => qc.invalidateQueries({ queryKey: [key] })));
  };

  // Back from Google: say how it went once, then tidy the address bar.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const ok = q.get('calendar');
    const err = q.get('calendar_error');
    if (!ok && !err) return;
    if (ok === 'connected') toast({ title: 'Google Calendar connected' });
    if (err) toast({ title: 'Google Calendar not connected', description: CONNECT_ERRORS[err] ?? 'Something went wrong.', variant: 'destructive' });
    q.set('section', 'google_calendar');
    q.delete('calendar');
    q.delete('calendar_error');
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${q.size ? `?${q}` : ''}${window.location.hash}`);
  }, [toast]);

  if (!connection.connected) {
    return (
      <LayoutStack space="related" className="rounded-md border p-3" data-testid="section-calendar-connection">
        <p className="flex gap-2" data-testid="text-calendar-connection">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <span>
            <span className="block font-medium" data-testid="text-status-google_calendar">Not connected — press Connect Google Calendar below</span>
            <span className="text-xs text-muted-foreground">Choose a work account, then select which calendars to share. None are selected automatically.</span>
          </span>
        </p>
        <Button
          size="sm" className="self-start gap-1" disabled={!connection.ready}
          onClick={() => window.location.assign(`${BASE}/connect`)}
          data-testid="button-calendar-connect"
        >
          <Link2 className="size-3" /> Connect Google Calendar
        </Button>
        {!connection.ready && (
          <p className="text-xs text-muted-foreground" data-testid="text-calendar-missing">Needs {connection.missing.join(' and ')} in the settings first.</p>
        )}
      </LayoutStack>
    );
  }
  return <Connected key={connection.connectedAt} connection={connection} onChange={refresh} />;
}

function Connected({ connection, onChange }: { connection: CalendarConnection; onChange: () => Promise<void> }) {
  const { toast } = useToast();
  const [draft, setDraft] = useState<string[] | null>(null);
  const [confirming, setConfirming] = useState(false);
  const ticked = draft ?? connection.calendarIds;
  const changed = ticked.length !== connection.calendarIds.length || ticked.some(id => !connection.calendarIds.includes(id));
  const check = useMutation({
    mutationFn: () => post<{ ok: true; calendarsChecked: number }>(`${BASE}/check`),
    onSettled: onChange,
  });

  const save = useMutation({
    mutationFn: () => put<CalendarConnection>(`${BASE}/calendars`, { calendarIds: ticked }),
    onSuccess: async () => {
      check.reset();
      toast({ title: 'Calendars saved' });
      await onChange();
      setDraft(null);
    },
    onError: (err) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' }),
  });
  const reload = useMutation({
    mutationFn: () => post<CalendarConnection>(`${BASE}/calendars/refresh`),
    onSuccess: () => { check.reset(); setDraft(null); toast({ title: 'Calendar list updated' }); return onChange(); },
    onError: (err) => { toast({ title: 'Not updated', description: errorText(err), variant: 'destructive' }); onChange(); },
  });
  const disconnect = useMutation({
    mutationFn: () => del<{ revoked: boolean }>(`${BASE}/connection`),
    onSuccess: () => {
      setConfirming(false);
      toast({ title: 'Google Calendar disconnected', description: 'Other Google connections are unchanged.' });
      return onChange();
    },
    onError: (err) => toast({ title: 'Not disconnected', description: errorText(err), variant: 'destructive' }),
  });

  const busy = check.isPending || save.isPending || reload.isPending || disconnect.isPending;

  return (
    <LayoutStack className="rounded-md border p-3" data-testid="section-calendar-connection">
      <div className="space-y-0.5">
        <p className="flex gap-2" data-testid="text-calendar-connection">
          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
          <span className="min-w-0" data-testid="text-status-google_calendar">Connected as <span className="font-medium break-all">{connection.email}</span>{connection.connectedByName ? ` by ${connection.connectedByName}` : ''}</span>
        </p>
        <p className="text-xs text-muted-foreground" data-testid="text-calendar-last-read">
          {connection.lastSyncAt ? `Last read ${when(connection.lastSyncAt)}` : 'Not read yet'}
          {connection.connectedAt ? ` · connected ${when(connection.connectedAt)}` : ''}
        </p>
        {connection.lastError && (
          <p className="text-xs text-destructive" data-testid="text-calendar-last-error">
            Last error{connection.lastErrorAt ? ` (${when(connection.lastErrorAt)})` : ''}: {connection.lastError}
          </p>
        )}
      </div>

      <div className="space-y-1.5">
        <div className="text-xs font-medium">Shared work calendars</div>
        {connection.calendars.length === 0 && <p className="text-xs text-muted-foreground">No calendars listed. Press Refresh list.</p>}
        <ul className="max-h-60 divide-y divide-line/60 overflow-y-auto" data-testid="list-calendar-picker">
          {connection.calendars.map((c) => {
            const on = ticked.includes(c.id);
            return (
              <li key={c.id} className="flex min-h-10 items-center gap-2" data-testid={`row-calendar-${c.id}`}>
                <Checkbox id={`cal-${c.id}`} checked={on} disabled={busy} onCheckedChange={(v) => setDraft(v === true ? [...ticked, c.id] : ticked.filter(id => id !== c.id))} aria-label={`Read ${c.summary}`} data-testid={`checkbox-calendar-${c.id}`} />
                <label htmlFor={`cal-${c.id}`} className="min-w-0 flex-1 cursor-pointer py-2 [overflow-wrap:anywhere]">{c.summary}</label>
                {c.primary && <Tag>Primary</Tag>}
              </li>
            );
          })}
        </ul>
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {changed ? 'Save your selection to use it across the apps.' : !ticked.length ? 'Select at least one calendar to start.' : 'Test access checks the saved calendars without importing events or sending messages.'}
        </p>
        {!changed && check.isSuccess && (
          <p className="text-xs text-brand-ink" role="status" data-testid="text-calendar-check-result">
            Read access verified for {check.data.calendarsChecked} {check.data.calendarsChecked === 1 ? 'calendar' : 'calendars'}.
          </p>
        )}
        {!changed && check.isError && <p className="text-xs text-destructive" role="alert">{errorText(check.error)}</p>}
      </div>

      <LayoutRow>
        <Button size="sm" onClick={() => save.mutate()} disabled={!changed || ticked.length === 0 || busy} data-testid="button-calendar-save">Save calendars</Button>
        <Button size="sm" variant="outline" onClick={() => check.mutate()} disabled={changed || !ticked.length || busy} data-testid="button-calendar-check">
          {check.isPending ? 'Checking…' : 'Test access'}
        </Button>
        <Button size="sm" variant="outline" className="gap-1" onClick={() => reload.mutate()} disabled={busy || changed} data-testid="button-calendar-refresh">
          <RefreshCw className="size-3" /> Refresh list
        </Button>
        {confirming ? (
          <>
            <Button size="sm" variant="destructive" onClick={() => disconnect.mutate()} disabled={busy} data-testid="button-calendar-disconnect-confirm">Disconnect now</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(false)} data-testid="button-calendar-disconnect-cancel">Cancel</Button>
          </>
        ) : (
          <Button size="sm" variant="ghost" className="gap-1" disabled={busy} onClick={() => setConfirming(true)} data-testid="button-calendar-disconnect">
            <Unplug className="size-3" /> Disconnect
          </Button>
        )}
      </LayoutRow>
      {confirming && <p className="text-xs text-muted-foreground">Disconnecting stops all apps here from reading Google Calendar. It leaves Google sign-in unchanged.</p>}
    </LayoutStack>
  );
}
