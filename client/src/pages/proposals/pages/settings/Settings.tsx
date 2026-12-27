import { DisclosureSummary } from '@/components/ui/disclosure';
import { peerRow } from '@/components/ui/peer-row';
import { cn } from '@/lib/utils';
import { Input as KitInput } from '@/components/ui/input';
import { Download, Lock, Upload } from 'lucide-react';
import { formatPhoneInput } from '@shared/phone';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { queryClient } from '@/lib/queryClient';
import type { AuthState } from '@/lib/types';
import { useSearchParams } from 'react-router';
import type { Company } from '@shared/proposals/schemas';
import { formatInstant } from '@shared/proposals/dates';
import { useAuthState } from '../../components/AppShell';
import { Banner, Button, Field, Input, IssueList, PageHeader, Textarea, TestBadge, useToast } from '../../components/ui';
import { apiFetch, downloadFromApi, errorMessage } from '../../lib/api';
import { useCommand, useWs } from '../../lib/workspace';

export default function Settings() {
  const ws = useWs();
  const { data: session } = useQuery<AuthState>({ queryKey: ['/api/auth/state'], staleTime: 60_000 }, queryClient);
  const canManage = session?.user?.access.proposals === 'manage';
  const auth = useAuthState();
  const [params] = useSearchParams();
  const toast = useToast();
  const { run, pending } = useCommand();
  const [form, setForm] = useState<Company>(ws.company);
  const [baseRevision, setBaseRevision] = useState(ws.revision);
  const [error, setError] = useState<unknown>(null);
  const [uploading, setUploading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const dirty = JSON.stringify(form) !== JSON.stringify(ws.company);
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  const issue = (path: string) => (error && typeof error === 'object' && 'issues' in error ? (error as { issues: { path: string; message: string }[] }).issues.find((i) => i.path.endsWith(path))?.message : undefined);
  const set = (k: keyof Company) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const save = async () => {
    setError(null);
    try {
      const res = await run({ type: 'company.save', company: form }, { revision: baseRevision });
      setBaseRevision(res.revision);
      setForm(res.workspace.company);
      toast.show({ kind: 'success', message: 'Company settings saved. Existing snapshots and accepted proposals are unchanged.' });
    } catch (e) {
      setError(e);
    }
  };

  const uploadLogo = async (file: File) => {
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await apiFetch<{ id: string; url: string }>('/api/assets', { method: 'POST', body: fd });
      setForm((f) => ({ ...f, logoUrl: res.url }));
      toast.show({ kind: 'success', message: 'Logo uploaded — save to apply it.' });
    } catch (e) {
      toast.show({ kind: 'error', message: errorMessage(e) });
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <div className="stack-l" style={{ maxWidth: 980 }}>
      <PageHeader title="Settings" sub="Company identity for proposals, workspace access and data export." />
      {params.get('welcome') && (
        <Banner kind="success" title="Your workspace is ready">
          Add your company contact details and logo; they appear on proposal previews and new snapshots.
        </Banner>
      )}

      <nav aria-label="Proposal settings" className={cn(peerRow('fit'), 'max-w-full gap-2')}>
        {([['co-h','Company'],['access-h','Access'],['export-h','Export']] as const).map(([id,name]) =>
          <Button key={id} size="s" variant="ghost" onClick={() => {
            const heading = document.getElementById(id);
            heading?.setAttribute('tabindex','-1');
            heading?.focus();
            heading?.scrollIntoView({block: 'center'});
          }}>{name}</Button>)}
      </nav>
      <section className="card" aria-labelledby="co-h">
        <div className="card-head">
          <h2 id="co-h">Company</h2>
          <span className="xs muted">Used for future previews and new snapshots only</span>
        </div>
        <fieldset disabled={!canManage} className="card-body stack" style={{ minWidth: 0, border: 0, margin: 0 }}>
          {!canManage && <p className="small muted">Only people with Proposals manage access can edit company details.</p>}
          {!!error && (
            <Banner kind="danger">
              {errorMessage(error)}
              <IssueList error={error} />
            </Banner>
          )}
          <div className="grid-2">
            <Field label="Company name" error={issue('name')}>
              {(p) => <Input {...p} value={form.name} maxLength={180} onChange={set('name')} />}
            </Field>
            <Field label="Tagline" error={issue('tagline')}>
              {(p) => <Input {...p} value={form.tagline} maxLength={180} onChange={set('tagline')} placeholder="e.g. Audio · Video · Lighting" />}
            </Field>
            <Field label="Email" error={issue('email')}>
              {(p) => <Input {...p} type="email" value={form.email} onChange={set('email')} />}
            </Field>
            <Field label="Phone" error={issue('phone')}>
              {(p) => <Input {...p} type="tel" value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: formatPhoneInput(e.target.value) }))} />}
            </Field>
            <Field label="Website" hint="HTTPS address" error={issue('website')}>
              {(p) => <Input {...p} type="url" value={form.website} onChange={set('website')} placeholder="https://" />}
            </Field>
            <Field label="Proposal accent color" hint="Hex color used only inside proposal documents" error={issue('accentColor')}>
              {(p) => (
                <div className="row" style={{ flexWrap: 'nowrap' }}>
                  <KitInput
                    type="color"
                    aria-label="Pick accent color"
                    value={/^#[0-9a-fA-F]{6}$/.test(form.accentColor) ? form.accentColor : '#11604f'}
                    onChange={(e) => setForm((f) => ({ ...f, accentColor: e.target.value }))}
                  />
                  <Input {...p} value={form.accentColor} onChange={set('accentColor')} placeholder="#11604F" />
                </div>
              )}
            </Field>
          </div>
          <Field label="Address" error={issue('address')}>
            {(p) => <Textarea {...p} rows={3} value={form.address} maxLength={500} onChange={set('address')} />}
          </Field>
          <div className="field">
            <span className="field-label">Logo</span>
            <div className="row" style={{ gap: 14 }}>
              <div className="thumb thumb-l" style={{ width: 120 }}>
                {form.logoUrl ? <img src={form.logoUrl} alt="Company logo preview" /> : <span className="xs muted">No logo</span>}
              </div>
              <div className="stack" style={{ gap: 6 }}>
                <KitInput ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" variant="file-trigger" id="logo-file" onChange={(e) => e.target.files?.[0] && uploadLogo(e.target.files[0])} />
                <div className="row">
                  <Button size="s" icon={<Upload aria-hidden />} pending={uploading} onClick={() => fileRef.current?.click()}>
                    Upload PNG, JPEG or WebP
                  </Button>
                  {form.logoUrl && (
                    <Button size="s" variant="ghost" onClick={() => setForm((f) => ({ ...f, logoUrl: '' }))}>
                      Remove
                    </Button>
                  )}
                </div>
                <Input sizeVariant="s" aria-label="Logo URL" value={form.logoUrl} onChange={set('logoUrl')} placeholder="or paste an HTTPS image URL" />
                {issue('logoUrl') && <span className="field-error">{issue('logoUrl')}</span>}
                <span className="field-hint">Max 5 MB. Uploaded images are private to your workspace.</span>
              </div>
            </div>
          </div>
        </fieldset>
        {canManage && <div className="card-foot row-between">
          <span className="small muted">{dirty ? 'Unsaved changes' : 'All changes saved'}</span>
          <div className="row">
            <Button disabled={!dirty || pending} onClick={() => setForm(ws.company)}>
              Discard
            </Button>
            <Button variant="primary" pending={pending} disabled={!dirty || !form.name.trim()} onClick={save}>
              Save company
            </Button>
          </div>
        </div>}
      </section>

      <section className="card" aria-labelledby="access-h">
        <div className="card-head">
          <h2 id="access-h">Access & privacy</h2>
        </div>
        <div className="card-body stack small">
          <div className="row" style={{ gap: 8 }}>
            <Lock size={16} aria-hidden /> <strong>ProTech OS roles.</strong> Only people whose role gives them Proposals access can see these records; editing needs edit access, and company settings and labor rates need manage.
          </div>
          <ul style={{ margin: 0, paddingLeft: 18 }} className="stack">
            <li>
              Signed in as <strong>{auth.data?.user?.name}</strong> ({auth.data?.user?.email}).
            </li>
            <li>Internal previews stay in ProTech OS. Clients can review and sign proposals shared with them through the client portal.</li>
            <li>Agents connect with ProTech OS bot tokens, limited to the proposals_* tools their scopes allow (see Agent connections).</li>
            <li>Environment: {auth.data?.environment}.</li>
          </ul>
          {ws.sampleData && (
            <div className="row" style={{ gap: 8 }}>
              <TestBadge>Fictional sample data</TestBadge>
              <span className="muted">This workspace was seeded with clearly labeled TEST records.</span>
            </div>
          )}
        </div>
      </section>

      <section className="card" aria-labelledby="theme-h">
        <div className="card-head">
          <h2 id="theme-h">Appearance</h2>
        </div>
        <div className="card-body">
          <p className="small muted">Proposals follows <a href="/settings/personal">your ProTech OS appearance preferences</a>.</p>
        </div>
      </section>

      <section className="card" aria-labelledby="export-h">
        <div className="card-head">
          <h2 id="export-h">Data export</h2>
        </div>
        <div className="card-body stack small">
          <p>
            Download a JSON export with company settings, clients, opportunities, proposals, templates, change orders, projects and the <strong>entire</strong> catalog ({ws.catalogCount.toLocaleString()} products),
            with record counts and the workspace revision ({ws.revision}).
          </p>
          <Banner kind="info">
            This export cannot be imported back to restore the workspace.
          </Banner>
          <details><DisclosureSummary>Excluded from this export</DisclosureSummary>Transcripts, proposal snapshots and audit events, payment records, QuickBooks connections, API tokens and secrets.</details>
          <div>
            <Button
              icon={<Download aria-hidden />}
              pending={exporting}
              onClick={async () => {
                setExporting(true);
                try {
                  await downloadFromApi('/api/export/workspace', `fieldline-export-${new Date().toISOString().slice(0, 10)}.json`);
                } catch (e) {
                  toast.show({ kind: 'error', message: errorMessage(e) });
                } finally {
                  setExporting(false);
                }
              }}
            >
              Download workspace export
            </Button>
          </div>
          <p className="xs muted">Last workspace change: revision {ws.revision}{ws.activity[0] ? ` · ${formatInstant(ws.activity[0].at)}` : ''}.</p>
        </div>
      </section>
    </div>
  );
}
