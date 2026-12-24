import { justCallHref } from '@/lib/justcall';
import { Mail, MapPin, Phone, Plus, Search, Users } from 'lucide-react';
import { EditIcon } from '@/components/ds/edit-icon';
import { formatPhone, formatPhoneInput } from '@shared/phone';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { joinAddress, splitAddress } from '@shared/proposals/address';
import type { Client } from '@shared/proposals/schemas';
import { Banner, Button, Checkbox, Dialog, EmptyState, Field, Input, IssueList, PageHeader, Select, useToast } from '../../components/ui';
import { errorMessage } from '../../lib/api';
import { useCommand, useWs } from '../../lib/workspace';
import { AlphabetIndex, compareNames } from '@/components/alphabet-index';

type Sort = 'name' | 'recent' | 'projects';

export default function Clients() {
  const ws = useWs();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<Sort>('name');
  const [activeOnly, setActiveOnly] = useState(false);
  const [editing, setEditing] = useState<Client | 'new' | null>(params.get('new') === '1' ? 'new' : null);
  const focus = params.get('focus');

  // A ?focus= link scrolls to and focuses its row once, when the row first shows. The workspace refreshes
  // ws.clients in the background; a refresh must not pull focus back to the row, least of all out of a dialog
  // opened since (the search palette, Ctrl/Cmd+K).
  const focusedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!focus || focusedRef.current === focus) return;
    const row = ws.clients.some((x) => x.id === focus) ? document.getElementById(`client-${focus}`) : null;
    if (!row) return;
    focusedRef.current = focus;
    row.scrollIntoView({ block: 'center' });
    if (!document.querySelector('[aria-modal="true"]')) row.focus();
  }, [focus, ws.clients]);

  const stats = useMemo(() => {
    const m = new Map<string, { opps: number; projects: number; active: number }>();
    for (const c of ws.clients) m.set(c.id, { opps: 0, projects: 0, active: 0 });
    for (const o of ws.opportunities) {
      const s = m.get(o.clientId);
      if (s) s.opps++;
    }
    for (const p of ws.projects) {
      const s = m.get(p.clientId);
      if (s) {
        s.projects++;
        if (p.status !== 'complete') s.active++;
      }
    }
    return m;
  }, [ws]);

  const needle = q.trim().toLowerCase();
  const list = ws.clients
    .filter((c) => !needle || [c.name, c.contact, c.email, c.phone, formatPhone(c.phone)].some((f) => f.toLowerCase().includes(needle)))
    .filter((c) => !activeOnly || (stats.get(c.id)?.active ?? 0) > 0)
    .sort((a, b) => {
      if (sort === 'recent') return b.createdAt.localeCompare(a.createdAt);
      if (sort === 'projects') return (stats.get(b.id)?.projects ?? 0) - (stats.get(a.id)?.projects ?? 0) || a.name.localeCompare(b.name);
      return compareNames(a.name, b.name);
    });

  const closeEditor = () => {
    setEditing(null);
    if (params.get('new')) {
      params.delete('new');
      setParams(params, { replace: true });
    }
  };

  return (
    <div className="stack-l">
      <PageHeader
        title="Clients"
        sub={`${ws.clients.length} client${ws.clients.length === 1 ? '' : 's'}`}
        actions={
          <Button variant="primary" icon={<Plus aria-hidden />} onClick={() => setEditing('new')}>
            Add client
          </Button>
        }
      />
      <div className="row-between">
        <div className="input-affix" style={{ flex: '1 1 260px', maxWidth: 420 }}>
          <Search size={15} className="affix" aria-hidden />
          <Input aria-label="Search clients" placeholder="Search name, contact, email or phone" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="row [&_label]:min-h-11">
          <Checkbox label="With active projects" checked={activeOnly} onChange={(e) => setActiveOnly(e.target.checked)} />
          <Select sizeVariant="s" aria-label="Sort clients" value={sort} onChange={(e) => setSort(e.target.value as Sort)} style={{ width: 'auto' }}>
            <option value="name">Sort: Name</option>
            <option value="recent">Sort: Newest</option>
            <option value="projects">Sort: Most projects</option>
          </Select>
        </div>
      </div>
      {ws.clients.length === 0 ? (
        <div className="card">
          <EmptyState icon={<Users size={22} />} title="No clients yet" action={<Button variant="primary" onClick={() => setEditing('new')}>Add client</Button>}>
            Clients hold contact details used on proposals. Changing a client later never rewrites proposals that were already captured or accepted.
          </EmptyState>
        </div>
      ) : list.length === 0 ? (
        <div className="card">
          <EmptyState title="No clients match" />
        </div>
      ) : (
        <AlphabetIndex names={sort === 'name' ? list.map(c => c.name) : []}>
        <div className="card table-wrap">
          <table className="table" data-phone-cards>
            <thead>
              <tr>
                <th>Client</th>
                <th>Contact</th>
                <th>Address</th>
                <th className="r">Opportunities</th>
                <th className="r">Projects</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.map((c, i) => {
                const s = stats.get(c.id)!;
                return (
                  <tr key={c.id} data-alpha-index={sort === 'name' ? i : undefined} id={`client-${c.id}`} tabIndex={-1} style={focus === c.id ? { outline: '2px solid var(--fl-primary)', outlineOffset: -2 } : undefined}>
                    <td>
                      <div style={{ fontWeight: 650 }}>{c.name}</div>
                      {c.contact && <div className="xs muted">{c.contact}</div>}
                    </td>
                    <td className="small">
                      <div className="stack" style={{ gap: 2 }}>
                        {c.email ? (
                          <a href={`mailto:${c.email}`} className="row" style={{ gap: 4 }}>
                            <Mail size={13} aria-hidden /> {c.email}
                          </a>
                        ) : null}
                        {c.phone ? (
                          <a href={justCallHref(c.phone)} className="row" style={{ gap: 4 }}>
                            <Phone size={13} aria-hidden /> {formatPhone(c.phone)}
                          </a>
                        ) : null}
                        {!c.email && !c.phone && <span className="muted dash">—</span>}
                      </div>
                    </td>
                    <td className="small" style={{ maxWidth: 240 }} data-phone="meta">
                      {c.address ? (
                        <span className="row" style={{ gap: 4, alignItems: 'flex-start', flexWrap: 'nowrap' }}>
                          <MapPin size={13} aria-hidden style={{ marginTop: 3, flex: 'none' }} />
                          <span className="prewrap">{c.address}</span>
                        </span>
                      ) : (
                        <span className="muted dash">—</span>
                      )}
                    </td>
                    <td className="r num" data-phone="hide">
                      <Link to={`/opportunities?stage=all`}>{s.opps}</Link>
                    </td>
                    <td className="r num" data-phone="hide">
                      {s.projects}
                      {s.active > 0 && <span className="xs muted"> ({s.active} active)</span>}
                    </td>
                    <td className="r" data-phone="end">
                      <Button size="s" variant="ghost" icon={<EditIcon />} onClick={() => setEditing(c)} aria-label={`Edit ${c.name}`}>
                        Edit
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        </AlphabetIndex>
      )}
      {editing && <ClientDialog client={editing === 'new' ? null : editing} onClose={closeEditor} />}
    </div>
  );
}

export function ClientDialog({ client, onClose, onSaved }: { client: Client | null; onClose: () => void; onSaved?: (id: string) => void }) {
  const { run, pending } = useCommand();
  const toast = useToast();
  const ws = useWs();
  // Revision the user reviewed when opening the editor: a concurrent change to this client produces a conflict, not an overwrite.
  const [baseRevision] = useState(ws.revision);
  const [form, setForm] = useState({
    name: client?.name ?? '',
    contact: client?.contact ?? '',
    email: client?.email ?? '',
    phone: client?.phone ?? '',
    ...splitAddress(client?.address),
  });
  const [error, setError] = useState<unknown>(null);
  const fieldError = (path: string) => (error && typeof error === 'object' && 'issues' in error ? (error as { issues: { path: string; message: string }[] }).issues.find((i) => i.path.endsWith(path))?.message : undefined);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const save = async () => {
    setError(null);
    try {
      const { street, city, state, zip, ...rest } = form;
      const address = joinAddress({ street, city, state, zip });
      const res = await run({ type: 'client.save', client: { ...(client ? { id: client.id } : {}), ...rest, address } }, client ? { revision: baseRevision } : undefined);
      toast.show({ kind: 'success', message: client ? 'Client updated' : 'Client added' });
      if (res.selectedId) onSaved?.(res.selectedId);
      onClose();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={client ? `Edit ${client.name}` : 'Add client'}
      description={client ? 'Changes apply to future previews and new snapshots; captured or accepted proposals keep the identity they recorded.' : undefined}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" pending={pending} disabled={!form.name.trim()} onClick={save}>
            {client ? 'Save client' : 'Add client'}
          </Button>
        </>
      }
    >
      <div className="stack">
        {!!error && (
          <Banner kind="danger">
            {errorMessage(error)}
            <IssueList error={error} />
          </Banner>
        )}
        <Field label="Name or company" hint="Required" error={fieldError('name')}>
          {(p) => <Input {...p} value={form.name} required maxLength={180} onChange={set('name')} autoFocus />}
        </Field>
        <Field label="Contact person" error={fieldError('contact')}>
          {(p) => <Input {...p} value={form.contact} maxLength={180} onChange={set('contact')} />}
        </Field>
        <div className="grid-2">
          <Field label="Email" error={fieldError('email')}>
            {(p) => <Input {...p} type="email" value={form.email} onChange={set('email')} />}
          </Field>
          <Field label="Phone" error={fieldError('phone')}>
            {(p) => <Input {...p} type="tel" value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: formatPhoneInput(e.target.value) }))} />}
          </Field>
        </div>
        <details open={!!(form.street || form.city || form.state || form.zip || fieldError('address'))}>
          <summary style={{cursor:"pointer",paddingBlock:12}}>Address (optional)</summary>
        <Field label="Street address" error={fieldError('address')}>
          {(p) => <Input {...p} value={form.street} maxLength={300} onChange={set('street')} autoComplete="street-address" data-testid="input-client-street" />}
        </Field>
        <div className="grid-2" style={{gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",marginTop:12}}>
          <Field label="City" className="col-span-2">
            {(p) => <Input {...p} value={form.city} maxLength={100} onChange={set('city')} autoComplete="address-level2" data-testid="input-client-city" />}
          </Field>
          <Field label="State">
            {(p) => <Input {...p} value={form.state} maxLength={30} onChange={set('state')} autoComplete="address-level1" data-testid="input-client-state" />}
          </Field>
          <Field label="ZIP">
            {(p) => <Input {...p} value={form.zip} maxLength={10} inputMode="numeric" onChange={set('zip')} autoComplete="postal-code" data-testid="input-client-zip" />}
          </Field>
        </div>
        </details>
      </div>
    </Dialog>
  );
}
