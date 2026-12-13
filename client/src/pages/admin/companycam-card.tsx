// Admin → Integrations → CompanyCam (docs/features/companycam-move.md CCM-001..CCM-004): paste a CompanyCam access token
// (tested with one read call, sealed with DATA_ENCRYPTION_KEY, never shown again), see "Connected as <company>",
// disconnect, and open the move. CompanyCam is only read.
import { useState } from 'react';
import { Link } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CheckCircle2, CirclePause, Unplug } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { ApiError, del, put } from '@/lib/api';

export interface CompanyCamConnection {
  connected: boolean; source: 'settings' | 'pasted' | null; companyName: string | null; userName: string | null; hint: string | null;
  checkedAt: string | null; connectedByName: string | null; pastingEnabled: boolean;
}
export const CONNECTION_KEY = '/api/admin/datamove/companycam/connection';
const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong.');

export function CompanyCamCard() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data } = useQuery<CompanyCamConnection>({ queryKey: [CONNECTION_KEY] });
  const [token, setToken] = useState('');
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: [CONNECTION_KEY] });
    void qc.invalidateQueries({ queryKey: ['/api/admin/datamove/companycam'] });
  };
  const save = useMutation({
    mutationFn: () => put<CompanyCamConnection>(CONNECTION_KEY, { token }),
    onSuccess: (r) => { setToken(''); qc.setQueryData([CONNECTION_KEY], r); refresh(); toast({ title: `Connected as ${r.companyName}` }); },
    onError: (err) => toast({ title: 'Not connected', description: errorText(err), variant: 'destructive' }),
  });
  const remove = useMutation({
    mutationFn: () => del<CompanyCamConnection>(CONNECTION_KEY),
    onSuccess: (r) => { qc.setQueryData([CONNECTION_KEY], r); refresh(); toast({ title: 'CompanyCam disconnected' }); },
  });
  if (!data) return null;
  return (
    <Card data-testid="card-integration-companycam">
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          CompanyCam
          {data.connected
            ? <Badge className="gap-1" data-testid="badge-companycam-status"><CheckCircle2 className="size-3" /> Connected</Badge>
            : <Badge variant="outline" className="gap-1" data-testid="badge-companycam-status"><CirclePause className="size-3" /> Off</Badge>}
        </CardTitle>
        <CardDescription className="mt-1">
          Moves every CompanyCam photo into ProTech OS, on the right customer and job, so the CompanyCam subscription can be cancelled. CompanyCam is only read; nothing is changed or deleted there.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="flex gap-2" data-testid="text-companycam-connection">
          {data.connected ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" /> : <CirclePause className="mt-0.5 size-4 shrink-0" />}
          <div className="min-w-0">
            <p>{data.connected ? <>Connected as <span className="font-medium">{data.companyName ?? 'your CompanyCam company'}</span></> : 'Not connected. Paste a CompanyCam access token below.'}</p>
            {data.connected && (
              <p className="text-xs text-muted-foreground">
                {data.source === 'settings'
                  ? 'The token is in the settings (COMPANYCAM_ACCESS_TOKEN).'
                  : `Token${data.userName ? ` of ${data.userName}` : ''}${data.hint ? `, ends in …${data.hint}` : ''}. It is stored encrypted and never shown.`}
              </p>
            )}
          </div>
        </div>
        {data.source !== 'settings' && (data.pastingEnabled ? (
          <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
            <Input
              type="password" autoComplete="off" className="min-w-0 flex-1" value={token} onChange={(e) => setToken(e.target.value)}
              placeholder={data.connected ? 'Paste a new token to replace it' : 'Paste the access token'} aria-label="CompanyCam access token" data-testid="input-companycam-token"
            />
            <Button size="sm" type="submit" disabled={!token.trim() || save.isPending} data-testid="button-companycam-connect">{save.isPending ? 'Checking…' : 'Connect'}</Button>
          </form>
        ) : (
          <p className="text-xs text-muted-foreground">Pasting the token needs DATA_ENCRYPTION_KEY in the settings; until then add COMPANYCAM_ACCESS_TOKEN there.</p>
        ))}
        <details className="rounded-md border px-3 py-2 text-muted-foreground" data-testid="details-companycam-howto">
          <summary className="cursor-pointer font-medium text-foreground">Where do I get a token?</summary>
          <ol className="mt-2 list-decimal space-y-1 pl-5">
            <li>Sign in to CompanyCam on the web as an admin or manager.</li>
            <li>Open <span className="break-all font-mono text-xs">app.companycam.com/access_tokens</span> (CompanyCam’s newer screen for this is <span className="break-all font-mono text-xs">app.companycam.com/access-keys</span>, “New Personal Access Token”).</li>
            <li>Make a token, name it “ProTech OS”, and pick <span className="font-medium text-foreground">Read Only</span> if CompanyCam asks.</li>
            <li>Copy it and paste it here. CompanyCam’s API needs the Pro, Premium or Elite plan.</li>
          </ol>
        </details>
        <div className="flex flex-wrap items-center gap-2 border-t pt-3">
          <Button asChild size="sm" variant={data.connected ? 'default' : 'outline'} className="gap-1">
            <Link href="/admin/data-move/companycam" data-testid="link-companycam-move">Open the photo move <ArrowRight className="size-3" /></Link>
          </Button>
          {data.source === 'pasted' && (
            <Button size="sm" variant="ghost" className="gap-1" onClick={() => remove.mutate()} disabled={remove.isPending} data-testid="button-companycam-disconnect">
              <Unplug className="size-3" /> Disconnect
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
