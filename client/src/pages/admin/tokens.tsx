import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { useAuth } from '@/hooks/use-auth';
import { FieldStack } from '@/components/ui/field-stack';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { EmptyState } from '@/components/ds/empty-state';
import { LoadError } from '@/components/load-error';
import { useState } from 'react';
import { Tag } from '../clean-kit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { ApiError, post } from '@/lib/api';
import { getModule } from '@shared/modules';
import { PageHeader } from '../main';
import { AdminNav } from './nav';

interface TokenRow { id: string; userId: string; name: string; tokenPrefix: string; scopes: string[]; userName: string; expiresAt: string | null; lastUsedAt: string | null; revokedAt: string | null }

function ScheduleAccess({ token }: { token: TokenRow }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [saving, setSaving] = useState(false);
  if (token.userId !== user?.id || !token.scopes.includes('bridge:read') || token.revokedAt ||
    (token.expiresAt && Date.parse(token.expiresAt) <= Date.now())) return null;
  const enabled = token.scopes.includes('dispatch:write');
  async function change() {
    const prompt = enabled ? 'Remove scheduling access and keep the release connection?' :
      'Allow this connection to look up workers and projects and update Timeclock stops? It cannot change punches or payroll.';
    if (!confirm(token.name + ' — ' + prompt)) return;
    setSaving(true);
    try {
      await post('/api/admin/tokens/' + token.id + '/scheduling', { enabled: !enabled });
      await qc.invalidateQueries({ queryKey: ['/api/admin/tokens'] });
      toast({ title: enabled ? 'Scheduling access removed' : 'Scheduling access enabled' });
    } catch (error) {
      toast({ title: 'Could not change scheduling access', description: error instanceof ApiError ? error.message : 'Please try again.', variant: 'destructive' });
    } finally { setSaving(false); }
  }
  return <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => void change()}>
    {enabled ? 'Remove scheduling' : 'Allow scheduling'}
  </Button>;
}

export function TokensPage() {
  const qc = useQueryClient();
  const { data, error, refetch } = useQuery<{ tokens: TokenRow[]; availableScopes: string[] }>({ queryKey: ['/api/admin/tokens'] });
  const [creating, setCreating] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['/api/admin/tokens'] });
  const revoke = (t: TokenRow) => confirm(`Revoke ${t.name}? Bots using it stop working at once.`) && post(`/api/admin/tokens/${t.id}/revoke`).then(refresh);
  if (error && !data) return <><AdminNav /><LoadError label="bot tokens" error={error} retry={() => void refetch()} /></>;
  return (
    <>
    <AdminNav />
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="Bot tokens"
        description="Tokens let GrokBot use ProTech OS through /mcp. Each token acts as a user and only gets the scopes you tick."
        actions={<Button onClick={() => setCreating(true)} data-testid="button-new-token"><Plus /> New token</Button>}
      />
      {!data ? <p role="status" className="text-small text-ink-muted">Loading bot tokens…</p>
        : !data.tokens.length ? <EmptyState density="compact" icon={null} title="No bot tokens yet" />
        : <section className="@container min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
        <ul className="divide-y divide-line @2xl:hidden">
          {data.tokens.map(t => (
            <li key={t.id} className="space-y-2 p-3 text-sm [overflow-wrap:anywhere]">
              <LayoutRow wrap={false} className="items-start justify-between">
                <div className="min-w-0">
                  <p className="font-medium">{t.name}</p>
                  <p className="text-xs text-muted-foreground">{t.tokenPrefix}… · Acts as {t.userName}</p>
                </div>
                {t.revokedAt ? <Tag>Revoked</Tag> : (
                  <details className="shrink-0"><DisclosureSummary className="rounded-full bg-muted px-3" aria-label={'Actions for ' + t.name}>Actions</DisclosureSummary>
                  <Button variant="outline" tone="destructive" className="mt-1" aria-label={`Revoke ${t.name}`} onClick={() => revoke(t)}>Revoke</Button></details>
                )}
              </LayoutRow>
              <LayoutRow space="tight">{t.scopes.map(s => <Tag key={s}>{s}</Tag>)}<ScheduleAccess token={t} /></LayoutRow>
              <p className="text-xs text-muted-foreground">Last used · {t.lastUsedAt ? new Date(t.lastUsedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Never'}</p>
            </li>
          ))}
        </ul>
        <div className="hidden @2xl:block">
          <Table>
            <TableHeader>
              <TableRow><TableHead>Name</TableHead><TableHead>Acts as</TableHead><TableHead>Scopes</TableHead><TableHead>Last used</TableHead><TableHead /></TableRow>
            </TableHeader>
            <TableBody>
              {data.tokens.map((t) => (
                <TableRow key={t.id}>
                  <TableCell className="max-w-xs [overflow-wrap:anywhere]"><div className="font-medium">{t.name}</div><div className="font-mono text-xs text-muted-foreground">{t.tokenPrefix}…</div></TableCell>
                  <TableCell className="[overflow-wrap:anywhere]">{t.userName}</TableCell>
                  <TableCell className="max-w-xs"><LayoutRow space="tight">{t.scopes.map((s) => <Tag key={s}>{s}</Tag>)}</LayoutRow></TableCell>
                  <TableCell className="text-sm text-muted-foreground">{t.lastUsedAt ? new Date(t.lastUsedAt).toLocaleString() : 'Never'}</TableCell>
                  <TableCell>
                    {t.revokedAt ? <Tag>Revoked</Tag> : (
                      <LayoutRow className="justify-end">
                        <ScheduleAccess token={t} />
                        <Button variant="outline" size="sm" onClick={() => revoke(t)}>Revoke</Button>
                      </LayoutRow>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>}
      {creating && <NewTokenDialog scopes={data?.availableScopes ?? []} onClose={() => setCreating(false)} onCreated={(t) => { setShown(t); refresh(); }} />}
      <ShowTokenDialog token={shown} onClose={() => setShown(null)} />
    </div>
    </>
  );
}

function NewTokenDialog({ scopes, onClose, onCreated }: { scopes: string[]; onClose: () => void; onCreated: (token: string) => void }) {
  const { user } = useAuth();
  const { data: users = [] } = useQuery<Array<{ id: string; name: string; isActive: boolean }>>({ queryKey: ['/api/admin/users'] });
  const [name, setName] = useState('GrokBot');
  const [userId, setUserId] = useState('');
  const [picked, setPicked] = useState<string[]>(['core:read']);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await post<{ token: string }>('/api/admin/tokens', { name, userId, scopes: picked, expiresInDays: 365 });
      onClose();
      onCreated(res.token);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create the token.');
    }
  }
  // Show the separate reporting permission after the regular Proposals choices, without granting either.
  const groups = new Map<string, string[]>();
  for (const scope of scopes) {
    if (scope === 'estimating:read') continue;
    const group = scope.split(':')[0]!;
    groups.set(group, [...(groups.get(group) ?? []), scope]);
  }
  if (scopes.includes('estimating:read')) {
    groups.set('proposals', [...(groups.get('proposals') ?? []), 'estimating:read']);
  }
  const forMessages = (s: string) => s.startsWith('messages:');
  const wrongAccount = picked.some(forMessages) && !!userId && userId !== user?.id;
  const exclusive = (s: string) => forMessages(s) || s === 'bridge:read' || s === 'operations:read' || s === 'dispatch:write' || s === 'estimating:read';
  const help = (s: string) => {
    if (s === 'messages:read') return 'Read public channel text';
    if (s === 'messages:write') return 'Read and send public channel text';
    if (s === 'estimating:read') return 'Counts only. No client details or edits.';
    if (s === 'dispatch:write') return 'Look up crew and jobs, update stops only';
    if (s === 'operations:read') return 'Package, stock and project status only';
    if (s === 'bridge:read') return 'Connection and release notes only';
    return s.endsWith(':read') ? 'Read only' : 'Read and change';
  };
  const label = (s: string) => {
    if (forMessages(s)) return help(s);
    if (s === 'estimating:read') return `Estimator reports only. ${help(s)}`;
    if (s === 'dispatch:write') return 'Timeclock crew schedules only';
    if (s === 'operations:read') return 'GrokBot package, stock and project status only';
    if(s==='bridge:read') return 'GrokBot connection and release notes only';
    const [mod, access] = s.split(':');
    return `${mod === 'core' ? 'ProTech OS basics' : getModule(mod!)?.name ?? mod} · ${access === 'read' ? 'read' : 'read and change'}`;
  };
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent viewport="small" className="overflow-y-auto">
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>New bot token</DialogTitle>
            <DialogDescription>The token can never do more than the user it acts as. It expires in a year.</DialogDescription>
          </DialogHeader>
          <LayoutStack className="my-4">
            {error && <p className="text-sm text-destructive">{error}</p>}
            <FieldStack><Label htmlFor="tok-name">Name</Label><Input id="tok-name" required value={name} onChange={(e) => setName(e.target.value)} /></FieldStack>
            <FieldStack>
              <Label htmlFor="token-user">Acts as</Label>
              <Select value={userId} onValueChange={setUserId}>
                <SelectTrigger id="token-user"><SelectValue placeholder="Pick a user" /></SelectTrigger>
                <SelectContent>{users.filter((u) => u.isActive).map((u) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}</SelectContent>
              </Select>
            </FieldStack>
            <FieldStack>
              <Label>Scopes</Label>
              <div className="grid gap-1.5">
                {Array.from(groups, ([key, choices]) => (
                  <fieldset key={key} className="rounded-xl border p-2">
                  <legend className="px-2 text-sm font-semibold">{key === 'messages' ? 'Messages' : key === 'core' ? 'ProTech OS basics' : key==='operations' ? 'GrokBot lookups' : key==='dispatch' ? 'Timeclock schedules' : key==='bridge' ? 'GrokBot bridge' : getModule(key)?.name ?? key}</legend>
                  {key === 'messages' && <p className="px-2 text-xs text-muted-foreground">Choose one scope on your own account. Private chats, projects and files stay hidden.</p>}
                  {choices.map((s) => (
                  <label key={s} className="flex min-h-10 cursor-pointer items-center gap-3 rounded-lg px-2 text-sm hover:bg-muted">
                    <Checkbox checked={picked.includes(s)} onCheckedChange={(v) => setPicked(v ? (exclusive(s) ? [s] : [...picked.filter(x=>!exclusive(x)), s]) : picked.filter((x) => x !== s))} />
                    <span className="sr-only">{label(s)}</span>
                    <span aria-hidden>{s === 'estimating:read' ? (
                      <>Estimator reports only<span className="block text-xs text-muted-foreground">{help(s)}</span></>
                    ) : help(s)}</span>
                  </label>
                  ))}
                  {key === 'messages' && wrongAccount &&
                    <p role="alert" className="px-2 text-small text-danger">Select your own account under Acts as to use Messages.</p>}
                  </fieldset>
                ))}
              </div>
            </FieldStack>
          </LayoutStack>
          <DialogFooter><Button type="submit" disabled={!userId || !picked.length || wrongAccount}>Create token</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ShowTokenDialog({ token, onClose }: { token: string | null; onClose: () => void }) {
  const { toast } = useToast();
  return (
    <Dialog open={!!token} onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Copy the token now</DialogTitle>
          <DialogDescription>It is shown only once. Put it in GrokBot’s settings as a Bearer token for {typeof window !== 'undefined' ? `${window.location.origin}/mcp` : '/mcp'}.</DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Input readOnly aria-label="API token" value={token ?? ''} onFocus={(e) => e.target.select()} />
          <Button variant="outline" size="icon" className="shrink-0" aria-label="Copy" onClick={() => token && navigator.clipboard.writeText(token).then(() => toast({ title: 'Copied' }))}><Copy /></Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
