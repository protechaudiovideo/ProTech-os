// Admin → Integrations → Google Calendar: the one admin connection (D-44; docs/features/integrations.md
// INTG-045..INTG-054). "Connect Google Calendar" signs in with Ben's own Google account; then he ticks which calendars
// ProTech OS reads (one is the default, where bookings go), sees who it is connected as, when it was last read and the
// last error, and can disconnect (the token is revoked at Google and deleted). Auto SMS, Time Clock, Projects and the
// calendar check all read this connection. Nothing is written to Google unless the switch above and sending are on.
import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, CheckCircle2, CircleAlert, Link2, RefreshCw, Unplug } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { useToast } from '@/hooks/use-toast';
import { ApiError, del, post, put } from '@/lib/api';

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
  not_configured: 'Google Calendar cannot be connected yet: the Google sign-in settings are missing.',
  google_failed: 'Google did not accept the sign-in. Try Connect again; see “If Google says the app isn’t verified” below.',
  no_refresh_token: 'Google did not give ProTech OS lasting access. Press Connect again and allow access.',
  scope_missing: 'Calendar access was not allowed on Google’s screen. Press Connect again and tick the calendar boxes.',
};

export function GoogleCalendarConnectionSection({ connection }: { connection: CalendarConnection }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const refresh = () => qc.invalidateQueries({ queryKey: [KEY] });

  // Back from Google: say how it went once, then tidy the address bar.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const ok = q.get('calendar');
    const err = q.get('calendar_error');
    if (!ok && !err) return;
    if (ok === 'connected') toast({ title: 'Google Calendar connected' });
    if (err) toast({ title: 'Google Calendar not connected', description: CONNECT_ERRORS[err] ?? 'Something went wrong.', variant: 'destructive' });
    window.history.replaceState(null, '', window.location.pathname);
  }, [toast]);

  if (!connection.connected) {
    return (
      <div className="space-y-2 rounded-md border p-3" data-testid="section-calendar-connection">
        <p className="flex gap-2" data-testid="text-calendar-connection">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <span>Not connected. Connect your Google account once; Auto SMS, Time Clock, Projects and the calendar check then read it.</span>
        </p>
        <Button
          size="sm" className="gap-1" disabled={!connection.ready}
          onClick={() => window.location.assign(`${BASE}/connect`)}
          data-testid="button-calendar-connect"
        >
          <Link2 className="size-3" /> Connect Google Calendar
        </Button>
        {!connection.ready && (
          <p className="text-xs text-muted-foreground" data-testid="text-calendar-missing">Needs {connection.missing.join(' and ')} in the settings first.</p>
        )}
        <VerifiedHelp />
      </div>
    );
  }
  return <Connected connection={connection} onChange={refresh} />;
}

function Connected({ connection, onChange }: { connection: CalendarConnection; onChange: () => void }) {
  const { toast } = useToast();
  const [ticked, setTicked] = useState<string[]>(connection.calendarIds);
  const [defaultId, setDefaultId] = useState<string | null>(connection.defaultCalendarId);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => { setTicked(connection.calendarIds); setDefaultId(connection.defaultCalendarId); }, [connection.calendarIds, connection.defaultCalendarId]);
  const changed = ticked.join('\n') !== connection.calendarIds.join('\n') || defaultId !== connection.defaultCalendarId;

  const save = useMutation({
    mutationFn: () => put<CalendarConnection>(`${BASE}/calendars`, { calendarIds: ticked, defaultCalendarId: defaultId && ticked.includes(defaultId) ? defaultId : ticked[0] ?? null }),
    onSuccess: () => { toast({ title: 'Calendars saved' }); onChange(); },
    onError: (err) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' }),
  });
  const reload = useMutation({
    mutationFn: () => post<CalendarConnection>(`${BASE}/calendars/refresh`),
    onSuccess: () => { toast({ title: 'Calendar list updated' }); onChange(); },
    onError: (err) => { toast({ title: 'Not updated', description: errorText(err), variant: 'destructive' }); onChange(); },
  });
  const disconnect = useMutation({
    mutationFn: () => del<{ revoked: boolean }>(`${BASE}/connection`),
    onSuccess: (r) => {
      setConfirming(false);
      toast({ title: 'Google Calendar disconnected', description: r.revoked ? 'Google was told to forget ProTech OS’s access.' : 'Google could not be told; remove ProTech OS in your Google account’s security settings.' });
      onChange();
    },
    onError: (err) => toast({ title: 'Not disconnected', description: errorText(err), variant: 'destructive' }),
  });

  const toggle = (id: string, on: boolean) => {
    const next = on ? [...ticked, id] : ticked.filter((x) => x !== id);
    setTicked(next);
    if (!on && defaultId === id) setDefaultId(next[0] ?? null);
    if (on && !defaultId) setDefaultId(id);
  };

  return (
    <div className="space-y-3 rounded-md border p-3" data-testid="section-calendar-connection">
      <div className="space-y-0.5">
        <p className="flex gap-2" data-testid="text-calendar-connection">
          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
          <span>Connected as <span className="font-medium break-all">{connection.email}</span>{connection.connectedByName ? ` by ${connection.connectedByName}` : ''}</span>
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
        {!connection.canWrite && <p className="text-xs text-muted-foreground">Read-only access: bookings cannot be written to Google with this connection.</p>}
      </div>

      <div className="space-y-1.5">
        <div className="text-xs font-medium">Calendars ProTech OS reads</div>
        {connection.calendars.length === 0 && <p className="text-xs text-muted-foreground">No calendars listed. Press Refresh list.</p>}
        <ul className="space-y-1" data-testid="list-calendar-picker">
          {connection.calendars.map((c) => {
            const on = ticked.includes(c.id);
            return (
              <li key={c.id} className="flex flex-wrap items-center gap-2" data-testid={`row-calendar-${c.id}`}>
                <Checkbox id={`cal-${c.id}`} checked={on} onCheckedChange={(v) => toggle(c.id, v === true)} aria-label={`Read ${c.summary}`} data-testid={`checkbox-calendar-${c.id}`} />
                <label htmlFor={`cal-${c.id}`} className="min-w-0 flex-1 break-words">{c.summary}</label>
                {c.primary && <Badge variant="outline">Primary</Badge>}
                {on && (defaultId === c.id
                  ? <Badge data-testid={`badge-calendar-default-${c.id}`}>Default</Badge>
                  : <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setDefaultId(c.id)} data-testid={`button-calendar-default-${c.id}`}>Make default</Button>)}
              </li>
            );
          })}
        </ul>
        <p className="text-xs text-muted-foreground">The default calendar is where bookings go when writing is on.</p>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => save.mutate()} disabled={!changed || ticked.length === 0 || save.isPending} data-testid="button-calendar-save">Save calendars</Button>
        <Button size="sm" variant="outline" className="gap-1" onClick={() => reload.mutate()} disabled={reload.isPending} data-testid="button-calendar-refresh">
          <RefreshCw className="size-3" /> Refresh list
        </Button>
        {confirming ? (
          <>
            <Button size="sm" variant="destructive" onClick={() => disconnect.mutate()} disabled={disconnect.isPending} data-testid="button-calendar-disconnect-confirm">Disconnect now</Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)} data-testid="button-calendar-disconnect-cancel">Cancel</Button>
          </>
        ) : (
          <Button size="sm" variant="ghost" className="gap-1" onClick={() => setConfirming(true)} data-testid="button-calendar-disconnect">
            <Unplug className="size-3" /> Disconnect
          </Button>
        )}
      </div>
      {confirming && <p className="text-xs text-muted-foreground">Auto SMS, Time Clock, Projects and the calendar check stop reading the calendar until it is connected again.</p>}
    </div>
  );
}

function VerifiedHelp() {
  return (
    <details className="text-xs text-muted-foreground" data-testid="details-calendar-help">
      <summary className="flex cursor-pointer items-center gap-1 font-medium text-foreground"><CalendarDays className="size-3" /> If Google says the app isn’t verified</summary>
      <ol className="mt-1 list-decimal space-y-0.5 pl-4">
        <li>Open console.cloud.google.com and pick the project that has ProTech OS’s “Sign in with Google”.</li>
        <li>Go to APIs &amp; Services → Library, search “Google Calendar API” and press Enable (if it is not on yet).</li>
        <li>Go to APIs &amp; Services → OAuth consent screen (Google Auth Platform → Data Access) → Add or remove scopes, tick <code>…/auth/calendar.readonly</code> and <code>…/auth/calendar.events</code>, then Update and Save.</li>
        <li>On a Google Workspace account: on the same screen (Audience) set User type to <strong>Internal</strong>. Otherwise, while the app is in Testing, add your Google address under Test users.</li>
        <li>Come back here and press Connect Google Calendar again.</li>
      </ol>
    </details>
  );
}
