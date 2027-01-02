import { LayoutRow } from '@/components/ui/layout-stack';
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { Link } from 'wouter';
import { SITE_NAMES, type VendorCredentialStatus, type VendorCredentialsView } from '@shared/balances/types';
import { LoadError } from '@/components/load-error';
import { PageHeader } from '@/components/page-chrome';
import { StatusBadge } from '@/components/ds/status-badge';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { fieldLabelClass } from '@/components/ui/kit-styles';
import { Input } from '@/components/ui/input';
import { ApiError, del, post, put } from '@/lib/api';
import { AdminNav, useSettingsOrder } from './nav';

const base = '/api/balances/credentials';
type TestResult = { status: 'ok' | 'error' | 'skipped'; detail: string };

function VendorRow({ site, encryptionReady }: { site: VendorCredentialStatus; encryptionReady: boolean }) {
  if (site.source === 'gmail') {
    return (
      <section aria-labelledby={`vendor-${site.id}`} data-testid={`credential-${site.id}`} className="space-y-3 p-4">
        <LayoutRow className="justify-between">
          <h2 id={`vendor-${site.id}`} className="font-semibold text-ink">{SITE_NAMES[site.id]}</h2>
          <StatusBadge tone={site.configured ? 'info' : 'warn'}>{site.configured ? 'Gmail' : 'Connect Gmail'}</StatusBadge>
        </LayoutRow>
        <p className="text-sm text-ink-muted">Daily Gmail scan · {site.configured ? 'Via Package Track' : 'Connect the company mailbox in Package Track'}</p>
        <Button asChild variant="outline" size="sm">
          {site.configured ? <Link href={`/balances/invoices/${site.id}`}>View invoices</Link> : <Link href="/protrack/settings">Gmail settings</Link>}
        </Button>
      </section>
    );
  }
  return <PortalRow site={site} encryptionReady={encryptionReady} />;
}

function PortalRow({ site, encryptionReady }: { site: VendorCredentialStatus; encryptionReady: boolean }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState<'save' | 'remove' | 'test' | null>(null);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const url = `${base}/${site.id}`;
  const name = SITE_NAMES[site.id];
  const hasSaved = site.source === 'saved' || site.source === 'unreadable';
  const source = {
    gmail: 'Gmail',
    environment: 'Configured in Vercel',
    saved: 'Saved in ProTech OS',
    missing: 'No login configured',
    unreadable: 'Unable to decrypt the saved login',
  }[site.source];

  // Only status metadata enters the query cache. Never store form values in React state or mutation variables.
  async function run(action: 'save' | 'remove' | 'test', form?: HTMLFormElement) {
    if (pending) return;
    setPending(action);
    setNotice(null);
    try {
      if (action === 'test') {
        const result = await post<TestResult>(`${url}/test`);
        setNotice({ text: result.detail, error: result.status !== 'ok' });
      } else {
        let data: VendorCredentialsView;
        if (action === 'save') {
          const fields = new FormData(form);
          data = await put<VendorCredentialsView>(url, { username: fields.get('username'), password: fields.get('password') });
          form?.reset();
          setEditing(false);
        } else {
          data = await del<VendorCredentialsView>(url);
        }
        qc.setQueryData([base], data);
        setNotice({ error: false, text: action === 'save' ? 'Credentials saved. Test the connection to refresh the balance.'
          : site.hasEnvironment ? 'Saved credentials removed. The Vercel login is active.' : 'Credentials removed.' });
      }
    } catch (error) {
      setNotice({ error: true, text: error instanceof ApiError ? error.message : 'Couldn’t confirm the result. Check the connection and reload this page.' });
    } finally {
      setPending(null);
      void qc.invalidateQueries({ queryKey: ['/api/balances'] });
      void qc.invalidateQueries({ queryKey: ['/api/admin/health'] });
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run('save', event.currentTarget);
  }

  return (
    <section aria-labelledby={`vendor-${site.id}`} data-testid={`credential-${site.id}`} className="space-y-3 p-4">
      <LayoutRow className="justify-between">
        <div>
          <h2 id={`vendor-${site.id}`} className="font-semibold text-ink">{name}</h2>
          <p className="mt-0.5 text-xs text-ink-muted">
            {source}{hasSaved && site.updatedAt && <> · Updated {new Date(site.updatedAt).toLocaleDateString()}</>}
          </p>
        </div>
        <StatusBadge tone={site.configured ? 'ok' : hasSaved ? 'danger' : 'warn'}>
          {site.configured ? 'Configured' : hasSaved ? 'Check encryption' : 'Setup needed'}
        </StatusBadge>
      </LayoutRow>
      <LayoutRow>
        <Dialog open={editing} onOpenChange={open => {
          if (!pending) {
            setNotice(null);
            setEditing(open);
          }
        }}>
          <DialogTrigger asChild>
            <Button size="sm" variant={site.configured ? 'outline' : 'secondary'} disabled={!encryptionReady || !!pending} data-testid={`edit-credentials-${site.id}`}>
              {site.source === 'missing' ? 'Add credentials' : 'Update credentials'}
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{name}</DialogTitle>
              <DialogDescription>
                Saving replaces the shared login and clears the last balance until the next refresh. {site.hasEnvironment && 'This login takes priority over the one in Vercel.'}
              </DialogDescription>
            </DialogHeader>
            <form method="post" autoComplete="off" className="space-y-4" onSubmit={save}>
              <label className={fieldLabelClass}>
                <span>Username</span>
                <Input name="username" autoComplete="off" autoCapitalize="none" spellCheck={false} required maxLength={320} disabled={!!pending} />
              </label>
              <label className={fieldLabelClass}>
                <span>Password</span>
                <Input name="password" type="password" autoComplete="new-password" required maxLength={1024} disabled={!!pending} />
              </label>
              {notice && <p role="alert" className="text-sm text-danger">{notice.text}</p>}
              <DialogFooter>
                <DialogClose asChild><Button type="button" variant="outline" disabled={!!pending}>Cancel</Button></DialogClose>
                <Button type="submit" disabled={!!pending}>{pending ? 'Saving…' : 'Save credentials'}</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
        {site.configured && (
          <Button size="sm" variant="secondary" onClick={() => void run('test')} disabled={!!pending} data-testid={`test-credentials-${site.id}`}>
            {pending === 'test' ? <><Loader2 className="animate-spin" /> Testing…</> : 'Test connection'}
          </Button>
        )}
        {hasSaved && (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button size="sm" variant="ghost" tone="destructive" disabled={!!pending} data-testid={`remove-credentials-${site.id}`}>
                {pending === 'remove' ? 'Removing…' : 'Remove credentials'}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Remove the saved {name} login?</AlertDialogTitle>
                <AlertDialogDescription>
                  This clears the last balance. {site.hasEnvironment ? 'ProTech OS will use the login configured in Vercel.' : 'Account Balances won’t be able to sign in until you add credentials again.'}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={() => void run('remove')}>Remove credentials</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </LayoutRow>
      {!editing && notice && <p role={notice.error ? 'alert' : 'status'} className={notice.error ? 'text-sm text-danger' : 'text-sm text-ok'}>{notice.text}</p>}
    </section>
  );
}

export function VendorCredentialsPage() {
  const order = useSettingsOrder();
  const { data, error, refetch } = useQuery<VendorCredentialsView>({ queryKey: [base], staleTime: 0, gcTime: 0 });
  const emailOnly = data?.sites.every(site => site.source === 'gmail');
  return (
    <>
      <AdminNav />
      <div className="mx-auto max-w-3xl">
        <PageHeader title="Vendor Credentials" description={emailOnly ? 'ProTech OS checks Gmail daily for distributor invoices, returns, credits and payments.' : data ? 'Only admins can change these shared logins. ProTech OS encrypts them and hides saved values.' : undefined}
          actions={<Button size="sm" variant="outline" asChild><Link href="/balances" aria-label="Account Balances"><span><span className="hidden sm:inline">Account </span>Balances</span></Link></Button>} />
        {error ? <LoadError label="vendor credentials" error={error} retry={() => void refetch()} /> : !data ? <p role="status">Loading…</p> : (
          <>
            {!emailOnly && !data.encryptionReady && <p role="alert" className="mb-3 rounded-xl bg-warn-soft p-3 text-sm text-warn">
              Encryption is unavailable. Configure the server’s data encryption key before saving logins.
            </p>}
            {!emailOnly && <p className="mb-3 text-sm text-ink-muted">Each portal test signs in again and refreshes the balance. It counts toward the daily login limit and never submits a payment.</p>}
            <div className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface shadow-sm">
              {[...data.sites].sort((a, b) => order(a.id, b.id)).map(site => <VendorRow key={site.id} site={site} encryptionReady={data.encryptionReady} />)}
            </div>
          </>
        )}
      </div>
    </>
  );
}
