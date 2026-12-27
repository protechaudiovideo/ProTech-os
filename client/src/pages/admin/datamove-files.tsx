import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
// Admin → Data move → Files (Phase 6, docs/phase-6-plan.md "Files"): per app, a one-time import code and the
// one-line command a person pastes into that Replit app's Shell; what arrived; and the checks.
import { DisclosureSummary } from '@/components/ui/disclosure';
import { Tag } from '../clean-kit';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CircleAlert, CircleX, Copy, KeyRound, ShieldOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { ApiError, post } from '@/lib/api';

type CheckStatus = 'pass' | 'warn' | 'fail';
interface FileCheck { kind: string; status: CheckStatus; message: string; examples?: string[] }
interface Code {
  id: number; hint: string; status: 'open' | 'finished' | 'revoked' | 'expired'; createdBy: string | null; createdAt: string; expiresAt: string;
  scriptFetchedAt: string | null; startedAt: string | null; finishedAt: string | null; listed: { files: number; bytes: number } | null;
  result: { stored: number; skipped: number; failed: number; bytes: number } | null; rejected: number; rejections: Array<{ path: string; reason: string }>;
}
interface FileApp { key: string; label: string; where: string; maxBytes: number; received: { files: number; bytes: number }; codes: Code[] }
interface Overview { blocked: string | null; codeHours: number; apps: FileApp[] }
interface NewCode { id: number; app: string; hint: string; expiresAt: string; scriptUrl: string; command: string }

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
const when = (d: string | null) => (d ? new Date(d).toLocaleString() : '—');
const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong.');
const KEY = ['/api/admin/datamove/files'];

export function DataMoveFiles() {
  const { data } = useQuery<Overview>({ queryKey: KEY });
  const [shown, setShown] = useState<(NewCode & { label: string }) | null>(null);
  if (!data) return null;
  return (
    <section className="mt-8" data-testid="section-datamove-files">
      <h2 className="text-lg font-semibold">Files</h2>
      <p className="mb-3 text-sm text-muted-foreground">
        Photos, PDFs and uploads can only be read from inside each Replit app. Create an import code for an app, then paste the command into that
        app’s Replit <strong>Shell</strong>. The script only reads the app’s files and sends a copy here; it changes nothing on Replit. A code works for one app,
        for {data.codeHours} hours, until the export finishes, or until you revoke it. Running it again skips files already here.
      </p>
      <LayoutStack space="section">
        {data.apps.map((a) => <FileAppCard key={a.key} app={a} blocked={data.blocked} onCode={(c) => setShown({ ...c, label: a.label })} />)}
      </LayoutStack>
      <CommandDialog code={shown} onClose={() => setShown(null)} />
    </section>
  );
}

function FileAppCard({ app, blocked, onCode }: { app: FileApp; blocked: string | null; onCode: (c: NewCode) => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const checks = useQuery<{ checks: FileCheck[] }>({ queryKey: [`/api/admin/datamove/files/apps/${app.key}/checks`] });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: KEY });
    qc.invalidateQueries({ queryKey: [`/api/admin/datamove/files/apps/${app.key}/checks`] });
  };
  const create = useMutation({
    mutationFn: () => post<NewCode>(`/api/admin/datamove/files/apps/${app.key}/codes`),
    onSuccess: (c) => { onCode(c); refresh(); },
    onError: (err) => toast({ title: 'No code created', description: errorText(err), variant: 'destructive' }),
  });
  const revoke = useMutation({
    mutationFn: (id: number) => post(`/api/admin/datamove/files/codes/${id}/revoke`),
    onSuccess: () => { toast({ title: `${app.label}: code revoked` }); refresh(); },
    onError: (err) => toast({ title: 'Not revoked', description: errorText(err), variant: 'destructive' }),
  });
  const open = app.codes.find((c) => c.status === 'open');
  return (
    <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70" data-testid={`card-files-${app.key}`}>
      <div className="px-4 pb-2 pt-3">
        <LayoutRow space="group" className="items-start justify-between">
          <div>
            <h2 className="text-[15px] font-semibold leading-5">{app.label} files</h2>
            <p className="mt-0.5 text-[13px] text-muted-foreground">{app.where}. Up to {mb(app.maxBytes)} per file.</p>
          </div>
          <LayoutRow>
            {open && (
              <Button variant="outline" size="sm" disabled={revoke.isPending} onClick={() => revoke.mutate(open.id)} data-testid={`button-revoke-${app.key}`}>
                <ShieldOff /> Revoke code …{open.hint}
              </Button>
            )}
            <Button size="sm" disabled={!!blocked || create.isPending} onClick={() => create.mutate()} data-testid={`button-code-${app.key}`}>
              <KeyRound /> {open ? 'New import code' : 'Create import code'}
            </Button>
          </LayoutRow>
        </LayoutRow>
      </div>
      <LayoutStack className="px-4 pb-3 text-sm">
        <p data-testid={`text-received-${app.key}`}>
          Received: <strong>{app.received.files}</strong> files ({mb(app.received.bytes)}).
        </p>
        {checks.data && (
          <ul className="space-y-1.5" data-testid={`list-file-checks-${app.key}`}>
            {checks.data.checks.map((c, i) => (
              <li key={i} className="flex gap-2">
                <CheckBadge status={c.status} />
                <span className="min-w-0">
                  {c.message}
                  {!!c.examples?.length && (
                    <details className="text-xs text-muted-foreground">
                      <DisclosureSummary className="py-0">Show {c.examples.length}</DisclosureSummary>
                      <ul className="mt-1 list-disc break-all pl-5">{c.examples.map((e) => <li key={e}>{e}</li>)}</ul>
                    </details>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
        {app.codes.length > 0 && (
          <details>
            <DisclosureSummary className="py-0 text-muted-foreground">Import codes ({app.codes.length})</DisclosureSummary>
            <ul className="mt-2 divide-y divide-line rounded-lg border border-line" data-testid={`list-codes-${app.key}`}>
              {app.codes.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
                  <span>
                    <code className="text-xs">…{c.hint}</code> <CodeBadge status={c.status} /> <span className="text-xs text-muted-foreground">made {when(c.createdAt)}{c.createdBy ? ` by ${c.createdBy}` : ''}; ends {when(c.expiresAt)}</span>
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {c.listed ? `listed ${c.listed.files} (${mb(c.listed.bytes)})` : c.scriptFetchedAt ? 'script fetched' : 'not used yet'}
                    {c.result ? `; ${c.result.stored} sent, ${c.result.skipped} already here, ${c.result.failed} failed` : ''}
                    {c.rejected ? `; ${c.rejected} refused` : ''}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </LayoutStack>
    </section>
  );
}

function CommandDialog({ code, onClose }: { code: (NewCode & { label: string }) | null; onClose: () => void }) {
  const { toast } = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code!.command);
      toast({ title: 'Command copied' });
    } catch {
      toast({ title: 'Copy it by hand', description: 'The browser did not allow copying.' });
    }
  };
  return (
    <Dialog open={!!code} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{code?.label}: import code</DialogTitle>
          <DialogDescription>
            This is shown once. Open the {code?.label} app on Replit, open its <strong>Shell</strong> tab, paste this one line and press Enter. It works until{' '}
            {code ? new Date(code.expiresAt).toLocaleString() : ''} or until the export finishes.
          </DialogDescription>
        </DialogHeader>
        <pre className="max-w-full overflow-x-auto whitespace-pre-wrap break-all rounded-md border bg-muted p-3 text-xs" data-testid="text-export-command">{code?.command}</pre>
        <p className="text-xs text-muted-foreground">Anyone with this line can send files into {code?.label} here until it ends: paste it only into that Replit Shell, and revoke it if it leaks.</p>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} data-testid="button-close-command">Close</Button>
          <Button onClick={copy} data-testid="button-copy-command"><Copy /> Copy</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CodeBadge({ status }: { status: Code['status'] }) {
  const label = { open: 'Open', finished: 'Used', revoked: 'Revoked', expired: 'Expired' }[status];
  return <Tag tone={status === 'open' ? 'info' : 'muted'}>{label}</Tag>;
}

function CheckBadge({ status }: { status: CheckStatus }) {
  if (status === 'pass') return <CheckCircle2 aria-label="pass" className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />;
  if (status === 'warn') return <CircleAlert aria-label="warning" className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />;
  return <CircleX aria-label="fail" className="mt-0.5 size-4 shrink-0 text-destructive" />;
}
