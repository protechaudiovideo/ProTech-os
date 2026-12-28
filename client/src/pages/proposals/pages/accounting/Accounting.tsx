import { formatPhone } from '@shared/phone';
import { SearchField } from '@/components/ui/search-field';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { Table } from '@/components/ui/table';
import { useIsPhone } from '@/components/ds/use-phone';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Calculator, Check, ChevronLeft, ChevronRight, Copy, Link2, RefreshCw, Unplug } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { formatInstant } from '@shared/proposals/dates';
import { apiFetch, ApiError, errorMessage } from '../../lib/api';
import { Badge, Banner, Button, ConfirmDialog, EmptyState, ErrorState, Loading, PageHeader, Tabs, useToast } from '../../components/ui';
import './accounting.css';

type Entity = 'Customer' | 'Item' | 'Invoice';
type Attention = 'reconnect_required' | 'refresh_failed' | 'authorization_failed' | 'token_decrypt_failed' | 'company_lookup_failed' | 'revoke_failed' | 'config_invalid';

interface QboStatus {
  state: 'not_configured' | 'ready' | 'connected' | 'attention';
  environment: 'sandbox';
  productionEnabled: false;
  configured: boolean;
  missing: string[];
  problems: string[];
  callbackUri: string;
  configuredRedirectUri: string | null;
  scope: string;
  scopeDisclosure: string;
  connection: null | { realmId: string; companyName: string; connectedAt: string; lastCheckedAt: string | null; status: 'connected' | 'attention'; attention: Attention | null };
  capabilities: { reads: Entity[]; writes: string[] };
}

interface CustomerRow {
  id: string;
  name: string;
  company: string;
  contact: string;
  email: string;
  phone: string;
  status: string;
  balanceCents: number | null;
  currency: string | null;
}
interface ItemRow {
  id: string;
  name: string;
  detail: string;
  type: string;
  sku: string;
  status: string;
  unitPriceCents: number | null;
}
interface InvoiceRow {
  id: string;
  number: string;
  customer: string;
  status: string;
  txnDate: string;
  dueDate: string;
  totalCents: number | null;
  balanceCents: number | null;
  currency: string | null;
}
interface PreviewPage {
  entity: Entity;
  page: number;
  pageSize: number;
  rows: (CustomerRow | ItemRow | InvoiceRow)[];
  hasMore: boolean;
  fetchedAt: string;
  realmId: string;
  companyName: string;
  note: string;
}

const ATTENTION_TEXT: Record<Attention, string> = {
  reconnect_required: 'QuickBooks no longer accepts the saved authorization. Reconnect to restore previews.',
  refresh_failed: 'QuickBooks did not confirm the last credential refresh. The connection was kept and the next preview will try again.',
  authorization_failed: 'QuickBooks refused the saved authorization for this company. Reconnect to restore previews.',
  token_decrypt_failed:
    'The stored credentials cannot be decrypted with the current QBO_TOKEN_ENCRYPTION_KEY (was the key changed?). Reconnect, or remove the connection from ProTech OS and revoke access in your Intuit account.',
  company_lookup_failed: 'Connected, but the company name could not be read. Previews may still work; reconnect if they fail.',
  revoke_failed: 'The last disconnect was not confirmed by QuickBooks, so the connection is still stored.',
  config_invalid: 'The server’s QuickBooks settings are missing or invalid, so this stored connection cannot be used until they are fixed.',
};

const CALLBACK_ERRORS: Record<string, string> = {
  access_denied: 'The QuickBooks authorization was cancelled. Nothing was connected.',
  missing_parameters: 'QuickBooks returned without the expected details. Nothing was connected; start again.',
  invalid_state: 'This authorization link is not recognized. Start the connection again from this page.',
  state_expired: 'The authorization took longer than 10 minutes and expired. Start the connection again.',
  state_replayed: 'This authorization response was already used. Start the connection again if needed.',
  state_cancelled: 'That authorization was superseded or cancelled (for example by a newer attempt or a disconnect).',
  owner_mismatch: 'This authorization was started by a different ProTech OS account and cannot be completed here.',
  browser_mismatch: 'Finish the authorization in the same browser where you started it.',
  realm_mismatch: 'QuickBooks returned a different company than the one already connected. ProTech OS never switches companies silently — disconnect first to connect another company.',
  invalid_realm: 'QuickBooks returned an invalid company identifier. Nothing was connected.',
  not_configured: 'QuickBooks is not configured on this server.',
  token_exchange_failed: 'QuickBooks did not complete the authorization exchange. Nothing was connected; start again.',
  connection_cancelled: 'The connection was cancelled because QuickBooks was disconnected while the authorization was finishing.',
  session_required: 'Sign in to ProTech OS, then start the QuickBooks connection again.',
  provider_error: 'QuickBooks reported an error during authorization. Nothing was connected.',
};

function fmtAmount(cents: number | null, currency: string | null): string {
  if (cents === null) return '—';
  const value = cents / 100;
  if (currency) {
    try {
      return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(value);
    } catch {
      return `${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
    }
  }
  return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function CopyValue({ value, label }: { value: string; label: string }) {
  const phone = useIsPhone();
  const [copied, setCopied] = useState(false);
  return (
    <div className="qbo-copy">
      <code>{value}</code>
      <Button
        size="s"
        iconOnly={!phone}
        variant="ghost"
        aria-label={copied ? `${label} copied` : `Copy ${label}`}
        icon={copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 1800);
          } catch {
            /* clipboard unavailable: value remains selectable */
          }
        }}
      >
        {phone && (copied ? 'Copied' : 'Copy')}
      </Button>
    </div>
  );
}

function SetupGuide({ status }: { status: QboStatus }) {
  return (
    <div className="stack">
      <p className="small">
        ProTech OS connects to a QuickBooks Online <strong>sandbox</strong> company through its own Intuit developer app. Add these settings to the server environment
        (never in the browser), then restart ProTech OS:
      </p>
      <div className="qbo-env">
        {['QBO_CLIENT_ID', 'QBO_CLIENT_SECRET', 'QBO_REDIRECT_URI', 'QBO_TOKEN_ENCRYPTION_KEY'].map((k) => {
          const missing = status.missing.includes(k);
          const invalid = !missing && status.problems.some((p) => p.startsWith(k));
          return (
            <Badge key={k} tone={missing ? 'signal' : invalid ? 'danger' : 'success'} plain>
              {k} {missing ? '— missing' : invalid ? '— invalid' : '— set'}
            </Badge>
          );
        })}
      </div>
      {status.problems.length > 0 && (
        <Banner kind="warn" title="Settings need attention">
          <ul className="qbo-list">
            {status.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Banner>
      )}
      <ol className="qbo-steps">
        <li>In the Intuit Developer portal, create an app for QuickBooks Online and use its <strong>Development (sandbox)</strong> keys.</li>
        <li>
          Add this exact redirect URI to the app’s development settings and set <code>QBO_REDIRECT_URI</code> to the same value:
          <CopyValue value={status.callbackUri} label="callback URI" />
        </li>
        <li>
          Generate an independent token-encryption key with <code>openssl rand -base64 32</code> and set it as <code>QBO_TOKEN_ENCRYPTION_KEY</code>.
        </li>
        <li>Restart ProTech OS, return here and choose Connect.</li>
      </ol>
    </div>
  );
}

function PreviewTable({ entity, rows }: { entity: Entity; rows: PreviewPage['rows'] }) {
  if (entity === 'Customer') {
    return (
      <Table layout="directory" density="compact" phoneCards className="qbo-preview">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Contact</th>
            <th scope="col">Status</th>
            <th scope="col" className="r">Balance</th>
          </tr>
        </thead>
        <tbody>
          {(rows as CustomerRow[]).map((r) => (
            <tr key={r.id}>
              <td>
                <div style={{ fontWeight: 650 }}>{r.name}</div>
                {r.company && r.company !== r.name && <div className="xs muted">{r.company}</div>}
              </td>
              <td className="small">
                {[r.contact, r.email, formatPhone(r.phone)].filter(Boolean).join(' · ') || <span className="muted">—</span>}
              </td>
              <td data-phone="end2">
                <Badge tone={r.status === 'Active' ? 'success' : 'neutral'}>{r.status}</Badge>
              </td>
              <td className="r num" data-phone="end" data-label="Balance">
                {fmtAmount(r.balanceCents, r.currency)}
                {!r.currency && r.balanceCents !== null && <div className="xs muted">company currency</div>}
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    );
  }
  if (entity === 'Item') {
    return (
      <Table layout="directory" density="compact" phoneCards className="qbo-preview">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Detail</th>
            <th scope="col">Status</th>
            <th scope="col" className="r">Unit price (company currency)</th>
          </tr>
        </thead>
        <tbody>
          {(rows as ItemRow[]).map((r) => (
            <tr key={r.id}>
              <td>
                <div style={{ fontWeight: 650 }}>{r.name}</div>
                <div className="xs muted">{[r.type, r.sku].filter(Boolean).join(' · ')}</div>
              </td>
              <td className="small">{r.detail || <span className="muted">—</span>}</td>
              <td data-phone="end2">
                <Badge tone={r.status === 'Active' ? 'success' : 'neutral'}>{r.status}</Badge>
              </td>
              <td className="r num" data-phone="end" data-label="Unit price">{fmtAmount(r.unitPriceCents, null)}</td>
            </tr>
          ))}
        </tbody>
      </Table>
    );
  }
  return (
    <Table layout="directory" density="compact" phoneCards className="qbo-preview">
      <thead>
        <tr>
          <th scope="col">Invoice</th>
          <th scope="col">Customer</th>
          <th scope="col">Status</th>
          <th scope="col">Due</th>
          <th scope="col" className="r">Total</th>
          <th scope="col" className="r">Balance</th>
        </tr>
      </thead>
      <tbody>
        {(rows as InvoiceRow[]).map((r) => (
          <tr key={r.id}>
            <td className="qbo-id" style={{ fontWeight: 650 }}>{r.number || <span className="muted">(no number)</span>}</td>
            <td className="small">{r.customer || <span className="muted">—</span>}</td>
            <td>
              <Badge tone={r.status === 'Paid' ? 'success' : r.status === 'Overdue' ? 'danger' : r.status === 'Open' ? 'info' : 'neutral'}>{r.status}</Badge>
            </td>
            <td className="small num qbo-due" data-label="Due">{r.dueDate || <span className="muted">—</span>}</td>
            <td className="r num" data-phone="end" data-label="Total">
              {fmtAmount(r.totalCents, r.currency)}
              {!r.currency && r.totalCents !== null && <div className="xs muted">company currency</div>}
            </td>
            <td className="r num" data-phone="end2" data-label="Balance">{fmtAmount(r.balanceCents, r.currency)}</td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

const ENTITY_LABEL: Record<Entity, string> = { Customer: 'Customers', Item: 'Items', Invoice: 'Invoices' };

function Previews({ enabled }: { enabled: boolean }) {
  const [entity, setEntity] = useState<Entity>('Customer');
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState('');
  const qc = useQueryClient();
  const data = useQuery({
    queryKey: ['qbo-data', entity, page],
    queryFn: ({ signal }) => apiFetch<PreviewPage>('/api/quickbooks/data', { method: 'POST', body: { entity, page }, signal }),
    enabled,
    staleTime: 5 * 60_000,
    retry: false,
  });
  useEffect(() => {
    // A failed preview may change the connection state (e.g. reconnect required).
    if (data.isError) void qc.invalidateQueries({ queryKey: ['qbo-status'] });
  }, [data.isError, qc]);

  const rows = useMemo(() => {
    const all = data.data?.rows ?? [];
    const f = filter.trim().toLowerCase();
    if (!f) return all;
    return all.filter((r) => Object.values(r).some((v) => typeof v === 'string' && v.toLowerCase().includes(f)));
  }, [data.data, filter]);

  const fetchedAt = data.data?.fetchedAt;
  const stale = fetchedAt ? Date.now() - new Date(fetchedAt).getTime() > 5 * 60_000 : false;

  return (
    <section className="card" aria-labelledby="qbo-previews">
      <div className="card-head">
        <div>
          <h2 id="qbo-previews">Sandbox previews</h2>
          <div className="xs muted">Read-only. These records are not imported into ProTech OS clients or catalog.</div>
        </div>
        <Badge tone="test">Sandbox</Badge>
      </div>
      <div className="qbo-preview-tabs">
        <Tabs
          label="QuickBooks entity"
          value={entity}
          onChange={(e) => {
            setEntity(e);
            setPage(1);
            setFilter('');
          }}
          tabs={(['Customer', 'Item', 'Invoice'] as Entity[]).map((e) => ({ id: e, label: ENTITY_LABEL[e] }))}
        />
      </div>
      <div className="qbo-toolbar" role="tabpanel" id={`panel-${entity}`} aria-labelledby={`tab-${entity}`}>
        <SearchField className="flex-1" density="compact" placeholder="Search this page" label={`Search loaded ${ENTITY_LABEL[entity].toLowerCase()}`} value={filter} onChange={(e) => setFilter(e.target.value)} />
        <Button size="s" icon={<RefreshCw aria-hidden />} pending={data.isFetching} onClick={() => void data.refetch()}>
          Refresh
        </Button>
        <span className="xs muted">
          {fetchedAt ? `Loaded ${formatInstant(fetchedAt)}` : ''}
          {stale ? ' — may be out of date; refresh to reload' : ''}
        </span>
        <div className="qbo-pager">
          <Button size="s" iconOnly aria-label="Previous page" icon={<ChevronLeft aria-hidden />} disabled={page <= 1 || data.isFetching} onClick={() => setPage((p) => Math.max(1, p - 1))} />
          <span className="small num" aria-live="polite">
            Page {page}
          </span>
          <Button size="s" iconOnly aria-label="Next page" icon={<ChevronRight aria-hidden />} disabled={!data.data?.hasMore || page >= 200 || data.isFetching} onClick={() => setPage((p) => Math.min(200, p + 1))} />
        </div>
      </div>
      {data.isLoading ? (
        <div className="card-body">
          <Loading rows={4} label={`Loading ${ENTITY_LABEL[entity].toLowerCase()} from QuickBooks…`} />
        </div>
      ) : data.isError ? (
        <ErrorState error={data.error} onRetry={() => void data.refetch()} title={`${ENTITY_LABEL[entity]} could not be loaded`} />
      ) : !data.data || data.data.rows.length === 0 ? (
        <EmptyState title={`No ${ENTITY_LABEL[entity].toLowerCase()} on this page`}>
          {page > 1 ? 'There are no more records. Go back to the previous page.' : `The sandbox company has no ${ENTITY_LABEL[entity].toLowerCase()} yet.`}
        </EmptyState>
      ) : rows.length === 0 ? (
        <EmptyState title="No matches on this page">Search only filters the {data.data.rows.length} records already loaded for page {page}.</EmptyState>
      ) : (
        <div className="table-wrap qbo-preview-wrap">
          <PreviewTable entity={entity} rows={rows} />
        </div>
      )}
      <div className="card-foot xs muted">Up to 50 records per page, pages 1–200. Amounts use the currency QuickBooks reports, or the company’s home currency when none is given.</div>
    </section>
  );
}

export default function Accounting() {
  const qc = useQueryClient();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const status = useQuery({ queryKey: ['qbo-status'], queryFn: ({ signal }) => apiFetch<QboStatus>('/api/quickbooks', { signal }) });
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [offerLocalRemoval, setOfferLocalRemoval] = useState(false);
  const [callbackNotice, setCallbackNotice] = useState<{ kind: 'success' | 'danger'; text: string } | null>(null);

  useEffect(() => {
    const ok = params.get('qbo');
    const err = params.get('qbo_error');
    if (!ok && !err) return;
    if (ok === 'connected') setCallbackNotice({ kind: 'success', text: 'QuickBooks sandbox company connected.' });
    else if (err) setCallbackNotice({ kind: 'danger', text: CALLBACK_ERRORS[err] ?? 'The QuickBooks connection did not complete.' });
    const next = new URLSearchParams(params);
    next.delete('qbo');
    next.delete('qbo_error');
    setParams(next, { replace: true });
    void qc.invalidateQueries({ queryKey: ['qbo-status'] });
  }, [params, setParams, qc]);

  const refreshStatus = () => qc.invalidateQueries({ queryKey: ['qbo-status'] });

  const connect = async (reconnect: boolean) => {
    setConnecting(true);
    setConnectError(null);
    try {
      const res = await apiFetch<{ authorizeUrl: string }>('/api/quickbooks/connect', { method: 'POST', body: { reconnect } });
      window.location.assign(res.authorizeUrl);
    } catch (e) {
      setConnectError(errorMessage(e));
      setConnecting(false);
      void refreshStatus();
    }
  };

  const doDisconnect = async (removeLocalOnly: boolean) => {
    try {
      await apiFetch('/api/quickbooks/disconnect', { method: 'POST', body: { removeLocalOnly } });
      toast.show({ kind: 'success', message: removeLocalOnly ? 'Removed from ProTech OS. Revoke access in your Intuit account if it is still listed.' : 'QuickBooks disconnected and access revoked.' });
      qc.removeQueries({ queryKey: ['qbo-data'] });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'qbo_revoke_failed') setOfferLocalRemoval(true);
      throw e;
    } finally {
      void refreshStatus();
    }
  };

  if (status.isLoading) return <Loading rows={4} />;
  if (status.isError) return <ErrorState error={status.error} onRetry={() => void status.refetch()} title="Accounting status could not be loaded" />;
  const s = status.data!;
  const conn = s.connection;
  const stateBadge =
    s.state === 'connected' ? <Badge tone="success">Connected</Badge> : s.state === 'attention' ? <Badge tone="signal">Needs attention</Badge> : s.state === 'ready' ? <Badge tone="info">Ready to connect</Badge> : <Badge>Not configured</Badge>;

  return (
    <div className="stack-l">
      <PageHeader
        title="Accounting"
        sub="QuickBooks Online connection — sandbox company, read-only previews."
        actions={
          <>
            <Badge tone="test">Sandbox only</Badge>
            <Button size="s" variant="ghost" icon={<RefreshCw aria-hidden />} onClick={() => void refreshStatus()} pending={status.isFetching}>
              Check status
            </Button>
          </>
        }
      />
      {callbackNotice && (
        <Banner kind={callbackNotice.kind} action={<Button size="s" variant="ghost" onClick={() => setCallbackNotice(null)}>Dismiss</Button>}>
          {callbackNotice.text}
        </Banner>
      )}
      <div className="qbo-grid">
        <section className="card" aria-labelledby="qbo-conn">
          <div className="card-head">
            <div className="row">
              <Calculator size={18} aria-hidden />
              <h2 id="qbo-conn">QuickBooks Online</h2>
            </div>
            {stateBadge}
          </div>
          <div className="card-body stack">
            {conn && (
              <dl className="qbo-facts">
                <dt>Company</dt>
                <dd>{conn.companyName || <span className="muted">Name not available</span>}</dd>
                <dt>Realm ID</dt>
                <dd className="mono">{conn.realmId}</dd>
                <dt>Environment</dt>
                <dd>Sandbox</dd>
                <dt>Connected</dt>
                <dd>{formatInstant(conn.connectedAt)}</dd>
                <dt>Last checked</dt>
                <dd>{conn.lastCheckedAt ? formatInstant(conn.lastCheckedAt) : <span className="muted">Not yet</span>}</dd>
              </dl>
            )}
            {conn?.attention && <Banner kind="warn" title="Needs attention">{ATTENTION_TEXT[conn.attention]}</Banner>}
            {connectError && <Banner kind="danger">{connectError}</Banner>}
            {!s.configured && <details><DisclosureSummary density="row" className="field-label">Administrator setup</DisclosureSummary><SetupGuide status={s} /></details>}
            {s.configured && !conn && (
              <p className="small">
                Connect one QuickBooks Online sandbox company. You’ll sign in at Intuit and approve access, then return here. The authorization link expires after 10 minutes and works only in this browser.
              </p>
            )}
            <div className="row">
              {s.configured && !conn && (
                <Button variant="primary" icon={<Link2 aria-hidden />} pending={connecting} onClick={() => void connect(false)}>
                  Connect sandbox company
                </Button>
              )}
              {s.configured && conn && (
                <Button icon={<Link2 aria-hidden />} pending={connecting} onClick={() => void connect(true)}>
                  Reconnect same company
                </Button>
              )}
              {conn && (
                <Button variant="danger" icon={<Unplug aria-hidden />} onClick={() => setConfirmDisconnect(true)}>
                  Disconnect
                </Button>
              )}
            </div>
            {conn && <p className="xs muted">To connect a different company, disconnect first. ProTech OS never replaces a connected company automatically.</p>}
          </div>
        </section>

        <aside className="card card-pad stack" aria-labelledby="qbo-scope">
          <h2 id="qbo-scope" style={{ fontSize: 'var(--fl-text-m)' }}>
            What this connection can do
          </h2>
          <p className="small">{s.scopeDisclosure}</p>
          <details><DisclosureSummary>Permissions and connection details</DisclosureSummary>
          <ul className="qbo-list">
            <li>Reads: company name, Customers, Items and Invoices (previews only).</li>
            <li>Does not create, edit or delete QuickBooks records.</li>
            <li>Does not sync estimates, invoices or payments, and does not post Stripe TEST payments.</li>
            <li>Production companies are disabled in this release.</li>
          </ul>
          {s.configured && (
            <div className="stack" style={{ gap: 6 }}>
              <div className="xs muted">Registered callback URI</div>
              <CopyValue value={s.callbackUri} label="callback URI" />
            </div>
          )}
          </details>
        </aside>
      </div>

      {conn && s.configured ? (
        <Previews enabled={!!conn} />
      ) : (
        <section className="card">
          <EmptyState icon={<Calculator size={22} />} title="No previews yet">
            {s.configured ? 'Connect a sandbox company to preview its Customers, Items and Invoices.' : 'Finish the server setup above, then connect a sandbox company to preview its records.'}
          </EmptyState>
        </section>
      )}

      <ConfirmDialog
        open={confirmDisconnect}
        onOpenChange={setConfirmDisconnect}
        title="Disconnect QuickBooks?"
        confirmLabel="Revoke and disconnect"
        danger
        body={
          <p className="small">
            ProTech OS will ask Intuit to revoke its access to <strong>{conn?.companyName || `company ${conn?.realmId ?? ''}`}</strong> and remove the stored connection only after Intuit confirms. Nothing in QuickBooks is changed.
          </p>
        }
        onConfirm={() => doDisconnect(false)}
      />
      <ConfirmDialog
        open={offerLocalRemoval}
        onOpenChange={setOfferLocalRemoval}
        title="Revocation was not confirmed"
        confirmLabel="Remove from ProTech OS anyway"
        danger
        body={
          <div className="stack small">
            <p>QuickBooks did not confirm the revocation, so the connection is still stored and ProTech OS still holds its credentials.</p>
            <p>
              You can try again later, or remove the stored connection from ProTech OS now. If you remove it, open your Intuit account’s connected apps and revoke ProTech OS’s access yourself — ProTech OS will not report it as revoked.
            </p>
          </div>
        }
        onConfirm={() => doDisconnect(true)}
      />
    </div>
  );
}
