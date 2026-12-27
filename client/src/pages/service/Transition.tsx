import { DisclosureSummary } from '@/components/ui/disclosure';
import { FieldStack } from '@/components/ui/field-stack';
import { Label } from '@/components/ui/label';
import { SearchField } from '@/components/ui/search-field';
import { EmptyState } from '@/components/ds/empty-state';
import { LayoutStack, LayoutRow } from '@/components/ui/layout-stack';
import { Checkbox } from '@/components/ui/checkbox';
import { ChoiceField } from '@/components/ui/choice-field';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'wouter';
import { z } from 'zod';
import { useAuth } from '@/hooks/use-auth';
import { get, post } from '@/lib/api';
import { NoGlass } from '@/components/ui/glass';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { fieldLabelClass } from '@/components/ui/kit-styles';
import { Dialog, DialogContent, DialogTitle, DialogHeader, DialogDescription } from '@/components/ui/dialog';
import { Pad, Section, Tag, rows } from '../clean-kit';
import { errorText, longDay, usd } from '../money/common';

const root = '/api/service/contracts';
const short = z.string().trim().max(300);
const date = z.union([z.literal(''), z.iso.date()]);
const entry = z.object({
  source: z.enum(['dtools', 'onevision', 'quickbooks', 'proposal']),
  sourceRef: z.string().regex(/^[a-zA-Z0-9._-]{1,100}$/),
  customer: short.min(1),
  crmNumber: short,
  site: z.string().max(1000),
  project: short,
  proposal: short,
  family: z.enum(['support', 'monitoring']),
  plan: short.min(1),
  amountCents: z.number().int().min(0).max(1_000_000_000).nullable(),
  cadence: z.enum(['annual', 'monthly', 'quarterly']).nullable(),
  status: short,
  starts: date,
  ends: date,
  paidThrough: date,
  billingOwner: short,
  disposition: short.min(1),
  evidence: z.string().max(2000),
  nextAction: z.string().max(1000),
});
type Entry = z.infer<typeof entry>;
type Site = {
  id: string;
  name: string;
  address: string | null;
  customerId: string;
  customerName: string;
  customerNumber: string | null;
};
type Review = { item: string; evidence: string; updated_at: string };
type Preview = {
  existing: boolean;
  id?: string;
  warnings: string[];
  customer: string;
  site: string;
  chargeToday: number;
};
const sourceNames = { dtools: 'D-Tools', onevision: 'OneVision', quickbooks: 'QuickBooks', proposal: 'Proposal' };
const sourceKey = (x: Entry) => x.source + ':' + x.sourceRef;
const checklist = [
  ['Staffing', 'Name a primary owner, a backup and the hours they can cover for each signed response window.'],
  ['After hours', 'Test overflow, voicemail and the on-call rotation outside staffed hours.'],
  ['Phone and SMS', 'Verify inbound calls and texts route to the assigned desk and preserve the conversation.'],
  ['Remote access', 'Verify authorized access, tools, equipment and documentation for each property.'],
  ['Escalation', 'Test escalation to a person, the acknowledgement deadline and the fallback route.'],
  [
    'Monitoring alerts',
    'Verify station, account, commissioning, signal tests and fire scope with the provider for each site.',
  ],
  [
    'Support handoff',
    'Reconcile active and complimentary entitlements, remaining visits, reviews and provider end dates.',
  ],
  ['Open cases', 'Assign all open, new and held cases and verify notes, attachments and promised follow-ups.'],
  [
    'Billing and credits',
    'Confirm prior collection cutoff, remaining credits, tax, payment authority and renewal dates.',
  ],
  ['Customer notices', 'Verify approved recipients, wording and timing. Record approval separately from delivery.'],
] as const;

export function Transition() {
  const { user } = useAuth();
  if (!user?.isAdmin) return <p className="text-sm">Administrator access required.</p>;
  return <TransitionDesk />;
}

function TransitionDesk() {
  const [data, setData] = useState<Entry[]>([]);
  const [selected, setSelected] = useState<Entry>();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const contracts = useQuery<{ contracts: { id: string; source_ref: string | null }[] }>({ queryKey: [root] });
  const links = new Map(contracts.data?.contracts.map((c) => [c.source_ref, c.id]));
  const shown = data.filter(
    (x) =>
      (!filter || x.disposition === filter) &&
      [x.customer, x.site, x.plan, x.sourceRef, x.project, x.proposal, x.crmNumber, sourceNames[x.source], x.family]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  async function openFile(file: File) {
    setError('');
    setData([]);
    setSelected(undefined);
    setFilter('');
    setQuery('');
    setReading(true);
    try {
      if (file.size > 2_000_000) throw new Error();
      const parsed = z
        .array(entry)
        .min(1)
        .max(2000)
        .parse(JSON.parse(await file.text()));
      if (new Set(parsed.map(sourceKey)).size !== parsed.length) throw new Error();
      setData(parsed);
    } catch {
      setError('Choose a transition.json file under 2 MB with one complete record per source and reference.');
    } finally {
      setReading(false);
    }
  }
  return (
    <div className="min-w-0 space-y-5 text-sm [overflow-wrap:anywhere]">
      <Section title="Private transition review">
        <Pad>
          <p>
            Open the private transition.json file to compare sites. The file stays in this browser. Previewing one match
            checks it with ProTech OS. Only a confirmed match saves a pending record.
          </p>
          <LayoutRow>
            <Input
              density="prominent"
              className="min-w-0 max-w-sm"
              type="file"
              accept=".json,application/json"
              aria-label="Open transition evidence"
              disabled={reading}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void openFile(file);
              }}
            />
            {!!data.length && (
              <Button variant="ghost" onClick={() => setData([])}>
                Clear preview
              </Button>
            )}
          </LayoutRow>
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          {contracts.error && (
            <p role="alert">
              Unable to verify existing links.{' '}
              <Button type="button" variant="link" size="inline" className="underline" onClick={() => void contracts.refetch()}>
                Retry
              </Button>
            </p>
          )}
          {!!data.length && (
            <p role="status" className="text-ink-muted">
              {data.length} evidence {data.length === 1 ? 'record' : 'records'} ·{' '}
              {Object.entries(sourceNames)
                .map(([key, name]) => name + ' ' + data.filter((x) => x.source === key).length)
                .join(' · ')}
            </p>
          )}
        </Pad>
      </Section>
      {!!data.length && (
        <>
          <div className="grid min-w-0 gap-2 sm:grid-cols-[1fr_auto]">
            <SearchField
              label="Search transition evidence"
              placeholder="Client, site, source or reference"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <ChoiceField
              className="w-full"
              aria-label="Disposition"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="">All dispositions</option>
              {[...new Set(data.map((x) => x.disposition))].sort().map((d) => (
                <option key={d} value={d}>
                  {d} ({data.filter((x) => x.disposition === d).length})
                </option>
              ))}
            </ChoiceField>
          </div>
          <Section title={shown.length + (shown.length === 1 ? ' record' : ' records')} bodyClassName={rows}>
            {!shown.length && <EmptyState density="compact" title="No matching evidence."
              onClearFilter={() => { setQuery(''); setFilter(''); }} />}
            {shown.map((x) => (
              <Button surface="detail-row"
                type="button"
                className="flex-wrap justify-between"
                key={sourceKey(x)}
                onClick={() => setSelected(x)}
              >
                <span className="min-w-0 flex-1 basis-48">
                  <span className="block font-semibold">{x.customer}</span>
                  <span className="block text-xs text-ink-muted">{x.site || 'Site unknown'}</span>
                  <span className="text-xs">
                    {sourceNames[x.source]} · {x.sourceRef} · {x.plan}
                    {x.amountCents != null && ' · ' + usd(x.amountCents)} {x.cadence}
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-2">
                  {links.has(sourceKey(x)) && <Tag tone="info">Linked</Tag>}
                  <Tag tone={x.disposition === 'conflict' ? 'bad' : 'muted'}>{x.disposition}</Tag>
                  <span className="font-medium text-brand">Review</span>
                </span>
              </Button>
            ))}
          </Section>
        </>
      )}
      {selected && (
        <Match
          key={sourceKey(selected)}
          x={selected}
          linked={links.get(sourceKey(selected))}
          ready={!!contracts.data && !contracts.error}
          close={() => setSelected(undefined)}
        />
      )}
      <Readiness />
    </div>
  );
}

function Match({ x, linked, close, ready }: { x: Entry; linked?: string; close: () => void; ready: boolean }) {
  const cache = useQueryClient();
  const [siteId, setSiteId] = useState('');
  const [search, setSearch] = useState('');
  const [system, setSystem] = useState('');
  const [fire, setFire] = useState(false);
  const [proof, setProof] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<Preview>();
  const eligible =
    !!x.crmNumber && !!x.cadence && x.amountCents !== null && x.source !== 'proposal' && x.disposition !== 'ended';
  const path = '/api/service/sites' + (search ? '?q=' + encodeURIComponent(search) : '');
  const sites = useQuery<{ sites: Site[] }>({ queryKey: [path], enabled: eligible && !linked });
  const matches = sites.data?.sites.filter((s) => s.customerNumber === x.crmNumber) ?? [];
  const site = matches.find((s) => s.id === siteId);
  const monitoring = x.family === 'monitoring';
  const fireAgreement = monitoring && /\bfire\b/i.test(x.plan);
  const existing = linked ?? preview?.id;
  const valid =
    ready &&
    eligible &&
    site &&
    !sites.error &&
    !!site.address &&
    proof.trim().length >= 10 &&
    (!monitoring || !!system.trim()) &&
    (!fireAgreement || fire);
  const body = {
    sourceRef: sourceKey(x),
    crmNumber: x.crmNumber,
    siteId,
    family: x.family,
    tier: x.plan,
    amountCents: x.amountCents,
    cadence: x.cadence,
    starts: x.starts || undefined,
    ends: x.ends || undefined,
    paidThrough: x.paidThrough || undefined,
    transition: true,
    covered: false,
    accepted: false,
    billingOwner: 'external',
    disposition: x.disposition,
    proposalRef: x.proposal || undefined,
    fire,
    systemRef: system.trim() || undefined,
    terms: {
      document: [sourceKey(x), x.project, x.proposal].filter(Boolean).join(' · '),
      renewal: 'review',
      cancellation: 'Verify signed agreement before any change',
      benefits: [],
    },
    reason: proof.trim(),
  };
  async function check(save: boolean) {
    if (!valid || busy || existing || (save && (!preview || preview.warnings.length || preview.existing))) return;
    setBusy(true);
    setError('');
    try {
      const result = await post<Preview>(save ? root : root + '/preview', body);
      setPreview(result);
      if (save) await cache.invalidateQueries({ queryKey: [root] });
    } catch (e) {
      setPreview(undefined);
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <NoGlass>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !busy) close();
        }}
      >
        <DialogContent viewport="dynamic" className="min-w-0 overflow-y-auto text-sm [overflow-wrap:anywhere]">
          <DialogHeader>
            <DialogTitle>{x.customer}</DialogTitle>
            <DialogDescription>
              {sourceNames[x.source]} · {[x.sourceRef, x.crmNumber, x.project, x.proposal].filter(Boolean).join(' · ')}
            </DialogDescription>
          </DialogHeader>
          <LayoutStack space="tight">
            <p>{x.site || 'Verify site'}</p>
            <p className="font-medium">
              {x.plan} · {usd(x.amountCents)} {x.cadence}
            </p>
            <p>
              {x.status} · {x.billingOwner || 'Billing owner unknown'} · {x.disposition}
            </p>
            <p>
              {x.starts && x.ends
                ? longDay(x.starts) + ' – ' + longDay(x.ends)
                : x.ends
                  ? 'Ends ' + longDay(x.ends)
                  : x.starts
                    ? 'Starts ' + longDay(x.starts)
                    : 'Term unverified'}{' '}
              · {x.paidThrough ? 'Paid through ' + longDay(x.paidThrough) : 'Payment unverified'}
            </p>
          </LayoutStack>
          <div>
            <p className="font-semibold">Evidence</p>
            <p>{x.evidence}</p>
          </div>
          <div>
            <p className="font-semibold">Next action</p>
            <p>{x.nextAction}</p>
          </div>
          {existing ? (
            <Link className="py-3 text-brand underline" href={'/service/contracts/' + existing}>
              View linked contract
            </Link>
          ) : !eligible ? (
            <p>
              Read only.{' '}
              {x.disposition === 'ended'
                ? 'Keep the ended agreement in its original history.'
                : x.source === 'proposal'
                  ? 'A proposal selection cannot establish a service agreement.'
                  : 'Resolve missing identifiers or pricing before linking.'}
            </p>
          ) : (
            <fieldset
              disabled={busy}
              className="min-w-0 space-y-3"
              onChange={() => {
                setPreview(undefined);
                setError('');
              }}
            >
              <FieldStack>
                <Label htmlFor="transition-address">Find a service site for {x.crmNumber}</Label>
                <SearchField
                  id="transition-address"
                  label={`Find a service site for ${x.crmNumber}`}
                  placeholder="Search by address"
                  maxLength={100}
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setSiteId('');
                  }}
                />
              </FieldStack>
              {sites.error ? (
                <p role="alert">Unable to load service sites.</p>
              ) : sites.isLoading ? (
                <p>Loading sites…</p>
              ) : !matches.length && search ? (
                <EmptyState density="compact" title="No matching addresses." testId="text-no-transition-sites"
                  onClearFilter={() => setSearch('')} />
              ) : !matches.length ? (
                <p>
                  No property found under this CRM number.{' '}
                  <a className="text-brand underline" href="/service/sites" target="_blank" rel="noopener noreferrer">
                    Review sites
                  </a>
                </p>
              ) : (
                <label className={fieldLabelClass}>
                  Verified property
                  <ChoiceField
                    className="w-full"
                    value={siteId}
                    onChange={(e) => setSiteId(e.target.value)}
                  >
                    <option value="">Choose a site</option>
                    {matches.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} · {s.address || 'Address required'}
                      </option>
                    ))}
                  </ChoiceField>
                </label>
              )}
              {!search && !site && !sites.error && sites.data && (
                <LocateProperty
                  x={x}
                  known={matches}
                  done={() => {
                    setSearch('');
                    setSiteId('');
                    void sites.refetch();
                  }}
                />
              )}
              {site && (
                <>
                  <p>
                    {site.customerName} · {site.address || 'Verify the physical address in Sites first.'}
                  </p>
                  {monitoring && (
                    <label className={fieldLabelClass}>
                      Covered system reference
                      <Input
                        maxLength={200}
                        value={system}
                        onChange={(e) => setSystem(e.target.value)}
                      />
                    </label>
                  )}
                  {fireAgreement && (
                    <label className="flex min-h-11 items-center gap-2">
                      <Checkbox checked={fire} onChange={(e) => setFire(e.target.checked)} />
                      The source agreement explicitly includes fire monitoring.
                    </label>
                  )}
                  <label className={fieldLabelClass}>
                    Document the property match and source evidence
                    <Input
                      value={proof}
                      maxLength={300}
                      placeholder="Agreement or invoice ID and site evidence"
                      onChange={(e) => setProof(e.target.value)}
                    />
                  </label>
                  <p className="text-ink-muted">
                    Records a pending agreement only. No charge, coverage activation, provider change or customer
                    contact.
                  </p>
                  {preview ? (
                    <LayoutStack space="related" role="status">
                      <p>
                        {preview.customer}
                        {preview.customer !== preview.site && ' · ' + preview.site} · {usd(preview.chargeToday)} charged
                        by this action
                      </p>
                      {preview.warnings.map((w) => (
                        <p key={w} className="text-destructive">
                          {w}
                        </p>
                      ))}
                      {!preview.warnings.length && !preview.existing && (
                        <Button disabled={!valid || busy} onClick={() => void check(true)}>
                          Confirm pending record
                        </Button>
                      )}
                    </LayoutStack>
                  ) : (
                    <Button disabled={!valid || busy} onClick={() => void check(false)}>
                      Preview match
                    </Button>
                  )}
                </>
              )}
            </fieldset>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
        </DialogContent>
      </Dialog>
    </NoGlass>
  );
}

function Readiness() {
  const path = root + '/readiness';
  const state = useQuery<{ items: Review[] }>({ queryKey: [path], queryFn: () => get(path) });
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const saved = new Map(state.data?.items.map((r) => [r.item, r]));
  const count = checklist.filter(([item]) => saved.has(item)).length;
  async function record(item: string, evidence: string) {
    if (busy || !evidence.trim()) return;
    setBusy(item);
    setError('');
    try {
      await post(path, { item, evidence: evidence.trim() });
      await state.refetch();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy('');
    }
  }
  return (
    <Section title={'OneVision handoff · ' + count + ' of ' + checklist.length + ' documented'} bodyClassName={rows}>
      <Pad>
        Document verification, owner and date for each dependency. Completing the checklist leaves all providers and
        billing unchanged.
      </Pad>
      {state.error && (
        <Pad>
          Unable to load readiness evidence.{' '}
          <Button type="button" variant="link" size="inline" className="underline" onClick={() => void state.refetch()}>
            Retry
          </Button>
        </Pad>
      )}
      {error && (
        <p className="p-4 text-destructive" role="alert">
          {error}
        </p>
      )}
      {state.data &&
        checklist.map(([item, task]) => {
          const review = saved.get(item);
          return (
            <details className="px-4" key={item}>
              <DisclosureSummary density="row">
                <span className="inline-flex max-w-full flex-wrap items-center gap-2">
                  {item}
                  <Tag tone={review ? 'info' : 'muted'}>
                    {review ? 'Recorded ' + longDay(review.updated_at) : 'Needs evidence'}
                  </Tag>
                </span>
              </DisclosureSummary>
              <p>{task}</p>
              {review && <p className="mt-2 text-ink-muted">{review.evidence}</p>}
              <form
                key={review?.updated_at}
                className="my-3 flex min-w-0 flex-wrap gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void record(item, String(new FormData(e.currentTarget).get('evidence') ?? ''));
                }}
              >
                <Input
                  className="flex-1 basis-56"
                  required
                  minLength={5}
                  maxLength={300}
                  name="evidence"
                  aria-label={item + ' evidence'}
                  placeholder="Owner, date and evidence reference"
                />
                <Button variant="outline" disabled={!!busy} type="submit">
                  Record evidence
                </Button>
              </form>
            </details>
          );
        })}
    </Section>
  );
}

type Property = {
  id: string;
  customerId: string;
  label: string | null;
  address1: string;
  address2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  isBilling: boolean;
};
function address(p: Property) {
  return [p.address1, p.address2, p.city, [p.state, p.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ');
}

// A CRM lookup only runs after a deliberate click. Use the durable property UUID for retries.
function LocateProperty({ x, known, done }: { x: Entry; known: Site[]; done: () => void }) {
  const [enabled, setEnabled] = useState(false);
  const [propertyId, setPropertyId] = useState('');
  const [verified, setVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const customers = useQuery<{ items: { id: string; number: string; displayName: string }[] }>({
    queryKey: ['/api/crm/customers?q=' + encodeURIComponent(x.crmNumber)],
    enabled,
  });
  const exact = customers.data?.items.filter((c) => c.number === x.crmNumber) ?? [];
  const customer = exact.length === 1 ? exact[0] : undefined;
  const detail = useQuery<{ customer: { id: string; number: string }; properties: Property[] }>({
    queryKey: ['/api/crm/customers/' + customer?.id],
    enabled: enabled && !!customer,
  });
  const properties =
    detail.data?.properties.filter(
      (p) =>
        p.address1.trim() &&
        p.customerId === customer?.id &&
        !known.some((s) => s.id === p.id || s.address?.toLowerCase().trim() === address(p).toLowerCase().trim()),
    ) ?? [];
  const property = properties.find((p) => p.id === propertyId);
  const cache = useQueryClient();
  async function create() {
    if (
      !customer ||
      !property ||
      !verified ||
      busy ||
      detail.data?.customer.number !== x.crmNumber ||
      detail.data?.customer.id !== customer.id
    )
      return;
    setBusy(true);
    setError('');
    try {
      const site = await post<{ id: string; customerId: string; propertyId: string }>('/api/service/sites', {
        requestId: property.id,
        propertyId: property.id,
        customerId: customer.id,
        name: property.label || property.address1,
        address: address(property),
      });
      if (site.customerId !== customer.id || site.propertyId !== property.id)
        throw new Error('Review the new site before proceeding.');
      await cache.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('/api/service/sites') });
      done();
    } catch (e) {
      setError(errorText(e));
      await cache.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('/api/service/sites') });
    } finally {
      setBusy(false);
    }
  }
  if (!enabled)
    return (
      <Button variant="outline" onClick={() => setEnabled(true)}>
        Find CRM properties
      </Button>
    );
  if (customers.error || detail.error) return <p role="alert">Unable to verify the CRM account.</p>;
  if (customers.isLoading || detail.isLoading) return <p>Checking CRM records…</p>;
  if (!customer || !properties.length)
    return (
      <p>
        No additional property verified for this account. Check existing sites and the CRM address before proceeding.
      </p>
    );
  return (
    <fieldset className="min-w-0 space-y-2" disabled={busy}>
      <label className={fieldLabelClass}>
        CRM property for {customer.displayName} · {customer.number}
        <ChoiceField
          className="w-full"
          value={propertyId}
          onChange={(e) => {
            setPropertyId(e.target.value);
            setVerified(false);
          }}
        >
          <option value="">Select property</option>
          {properties.map((p) => (
            <option key={p.id} value={p.id}>
              {address(p)}
            </option>
          ))}
        </ChoiceField>
      </label>
      {property && (
        <>
          <p>
            {address(property)} {property.isBilling && <Tag tone="warn">Billing address</Tag>}
          </p>
          <label className="flex min-h-11 items-center gap-2">
            <Checkbox checked={verified} onChange={(e) => setVerified(e.target.checked)} />I verified the
            service address against the agreement and checked for existing sites.
          </label>
          <Button variant="outline" disabled={!verified || busy} onClick={() => void create()}>
            Create site only
          </Button>
        </>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </fieldset>
  );
}
