import { justCallHref } from '@/lib/justcall';
import { useState } from 'react';
import { Link } from 'wouter';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { ExternalLink, Phone } from 'lucide-react';
import { channelLabel, stateLabel, type InquiryDetail, type InquiryListRow, type ReviewInput } from '@shared/inquiries';
import { formatPhone } from '@shared/phone';
import { BandStack, ListGroup, ListRow, PageHeader, SectionBand, StatusBadge } from '@/components/ds';
import { LoadError } from '@/components/load-error';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { fieldClass } from '@/components/ui/kit-styles';
import { post } from '@/lib/api';
import { useToast } from '@/hooks/use-toast';
import { dateTime, money, useDebounced, type CustomerRow, type Paged } from './common';
import { inquiryApi, inquiryPage, original, useInquiryRefresh } from './intake-status';
import { sourceIcons } from './inquiry-sources';

export function InquiryRows({ rows, selected }: { rows: InquiryListRow[]; selected?: string }) {
  return (
    <ListGroup title={selected ? 'Requests for this work' : undefined}>
      {rows.map((row) => (
        <ListRow
          key={row.id}
          title={row.name ?? channelLabel[row.channel]}
          icon={sourceIcons[row.channel]}
          selected={selected === row.id}
          tone={row.state === 'review' ? 'warn' : 'neutral'}
          href={original(row.id)}
          testId={'inquiry-' + row.id}
          meta={[channelLabel[row.channel], dateTime(row.receivedAt), row.work].filter(Boolean).join(' · ')}
          end={
            <StatusBadge tone={row.state === 'review' ? 'warn' : row.state === 'dismissed' ? 'neutral' : 'ok'}>
              {stateLabel[row.state]}
            </StatusBadge>
          }
        />
      ))}
    </ListGroup>
  );
}

function RouteInquiry({
  item,
  lookup,
  loading,
}: {
  item: InquiryDetail;
  lookup: (id: string) => void;
  loading: boolean;
}) {
  const [decision, setDecision] = useState<ReviewInput['decision'] | ''>('');
  const [reason, setReason] = useState('');
  const [personId, setPersonId] = useState('');
  const [leadId, setLeadId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [propertyId, setPropertyId] = useState('');
  const [search, setSearch] = useState('');
  const query = useDebounced(search.trim());
  const results = useQuery<Paged<CustomerRow>>({
    queryKey: ['/api/crm/customers?active=active&q=' + encodeURIComponent(query)],
    enabled: query.length >= 2,
  });
  const refresh = useInquiryRefresh();
  const { toast } = useToast();
  const save = useMutation({
    mutationFn: () =>
      post<InquiryListRow>(
        inquiryApi + '/' + item.id + '/review',
        decision === 'not_inquiry'
          ? { version: item.version, decision, reason }
          : {
              version: item.version,
              decision,
              customerId: personId === 'new' ? undefined : personId || undefined,
              projectId: decision === 'project' ? projectId : undefined,
              propertyId: decision !== 'attach' && decision !== 'project' && propertyId ? propertyId : undefined,
              leadId: decision === 'attach' ? leadId : undefined,
            },
      ),
    onSuccess: async (result) => {
      await refresh();
      toast({ title: stateLabel[result.state], description: result.reason });
    },
  });
  const person = item.candidates.find((c) => c.id === personId);
  const pick = (id: string) => {
    setPersonId(id);
    lookup(id === 'new' ? '' : id);
    setProjectId('');
    setPropertyId('');
    setLeadId('');
    save.reset();
  };
  const mayCreate = !!(item.facts.phone || item.facts.email || item.facts.name);
  const valid =
    decision === 'not_inquiry'
      ? reason.trim().length > 0
      : decision === 'attach'
        ? !!leadId
        : decision === 'project'
          ? !!projectId
          : decision === 'service'
            ? !!person && (!person.properties.length || !!propertyId)
            : decision === 'new_lead' && (!!person || (personId === 'new' && mayCreate));
  return (
    <SectionBand title="Where does this belong?">
      <div className="space-y-4">
        <p className="text-body text-ink-muted">{item.reason}</p>
        <div className="space-y-1">
          <Label htmlFor="inquiry-decision">Next step</Label>
          <select
            id="inquiry-decision"
            className={fieldClass + ' h-11 w-full px-3'}
            value={decision}
            onChange={(e) => {
              setDecision(e.target.value as typeof decision);
              pick('');
            }}
          >
            <option value="">Choose a next step</option>
            <option value="attach">Add to an existing lead</option>
            <option value="new_lead">Start a separate lead</option>
            <option value="project">File with an active project</option>
            {item.canService && <option value="service">Route to Service</option>}
            <option value="not_inquiry">Not an inquiry</option>
          </select>
          {decision === 'service' && (
            <p className="text-small text-ink-muted">Service reuses a matching open ticket or creates a new one.</p>
          )}
        </div>
        {decision === 'not_inquiry' ? (
          <div className="space-y-1">
            <Label htmlFor="inquiry-reason">Why is it unrelated?</Label>
            <Input id="inquiry-reason" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
            <p className="text-small text-ink-muted">
              The message stays in All inquiries. This does not pass on or close a lead.
            </p>
          </div>
        ) : (
          decision && (
            <>
              <div className="space-y-1">
                <Label htmlFor="inquiry-person">Contact</Label>
                <select
                  id="inquiry-person"
                  className={fieldClass + ' h-11 w-full px-3'}
                  value={personId}
                  onChange={(e) => pick(e.target.value)}
                >
                  <option value="">Choose a contact</option>
                  {decision === 'new_lead' && mayCreate && <option value="new">Create a lead-only contact</option>}
                  {item.candidates.map((c) => (
                    <option key={c.id} value={c.id}>
                      {[c.name, c.email, formatPhone(c.phone)].filter(Boolean).join(' · ')}
                    </option>
                  ))}
                </select>
                {person && (
                  <p className="text-small text-ink-muted">
                    {[person.name, person.email, formatPhone(person.phone)].filter(Boolean).join(' · ')}
                  </p>
                )}
              </div>
              {decision !== 'project' && person && person.projects.length > 0 && (
                <ListGroup title="Active projects">
                  {person.projects.map((job) => (
                    <ListRow
                      key={job.id}
                      title={job.title}
                      href={'/projects/' + job.id}
                      meta={[job.number, person.properties.find((p) => p.id === job.propertyId)?.address]
                        .filter(Boolean)
                        .join(' · ')}
                    />
                  ))}
                </ListGroup>
              )}
              <details className="min-w-0">
                <summary className="min-h-11 cursor-pointer py-3 text-small font-semibold text-brand">
                  Find another contact
                </summary>
                <Label htmlFor="inquiry-search">Search by name, email or phone</Label>
                <Input
                  id="inquiry-search"
                  type="search"
                  maxLength={100}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                {query.length >= 2 &&
                  (results.error ? (
                    <LoadError error={results.error} label="contacts" retry={() => void results.refetch()} />
                  ) : !results.data ? (
                    <p role="status">Searching…</p>
                  ) : results.data.items.length ? (
                    <ListGroup>
                      {results.data.items.slice(0, 8).map((c) => (
                        <ListRow
                          key={c.id}
                          title={c.displayName}
                          meta={c.email ?? formatPhone(c.phone)}
                          onClick={() => pick(c.id)}
                        />
                      ))}
                    </ListGroup>
                  ) : (
                    <p className="text-small text-ink-muted">No contacts found.</p>
                  ))}
              </details>
              {decision === 'attach' && person && (
                <div className="space-y-1">
                  <Label htmlFor="inquiry-lead">Open lead</Label>
                  <select
                    className={fieldClass + ' min-h-11 w-full px-3'}
                    id="inquiry-lead"
                    value={leadId}
                    onChange={(e) => setLeadId(e.target.value)}
                  >
                    <option value="">{person.leads.length ? 'Choose a lead' : 'No open leads'}</option>
                    {person.leads.map((l) => (
                      <option key={l.id} value={l.id}>
                        {[l.title, person.properties.find((p) => p.id === l.propertyId)?.address]
                          .filter(Boolean)
                          .join(' · ')}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {decision === 'project' && person && (
                <div className="space-y-1">
                  <Label htmlFor="inquiry-project">Active project</Label>
                  <select
                    className={fieldClass + ' min-h-11 w-full px-3'}
                    id="inquiry-project"
                    value={projectId}
                    onChange={(e) => setProjectId(e.target.value)}
                  >
                    <option value="">
                      {person.projects.length ? 'Choose an active project' : 'No active projects'}
                    </option>
                    {person.projects.map((job) => (
                      <option key={job.id} value={job.id}>
                        {[job.number, job.title, person.properties.find((p) => p.id === job.propertyId)?.address]
                          .filter(Boolean)
                          .join(' · ')}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {decision !== 'attach' && decision !== 'project' && person && person.properties.length > 0 && (
                <div className="space-y-1">
                  <Label htmlFor="inquiry-site">Property</Label>
                  <select
                    className={fieldClass + ' h-11 w-full px-3'}
                    id="inquiry-site"
                    value={propertyId}
                    onChange={(e) => setPropertyId(e.target.value)}
                  >
                    <option value="">
                      {decision === 'new_lead' && item.facts.address1
                        ? 'Use the submitted address'
                        : 'Choose a property'}
                    </option>
                    {person.properties.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.address}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </>
          )
        )}
        {save.error && (
          <p role="alert" className="text-body text-danger">
            {save.error.message}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button className="h-11" disabled={!valid || save.isPending || loading} onClick={() => save.mutate()}>
            {save.isPending
              ? 'Saving…'
              : decision === 'service'
                ? 'Route to Service'
                : decision === 'new_lead'
                  ? 'Create lead'
                  : 'Save decision'}
          </Button>
          <Button variant="outline" className="h-11" disabled={save.isPending} onClick={() => void refresh()}>
            Refresh
          </Button>
        </div>
      </div>
    </SectionBand>
  );
}

export function InquiryOriginal({ id }: { id: string }) {
  const [extra, setExtra] = useState('');
  const q = useQuery<InquiryDetail>({
    placeholderData: keepPreviousData,
    queryKey: [inquiryApi + '/' + encodeURIComponent(id) + (extra ? '?customerId=' + encodeURIComponent(extra) : '')],
  });
  if (q.error) return <LoadError error={q.error} label="the original request" retry={() => void q.refetch()} />;
  const item = q.data;
  if (!item) return <p role="status">Opening request…</p>;
  const f = item.facts;
  const source = item.origin === 'gmail' ? 'Gmail' : item.origin === 'justcall' ? 'JustCall' : 'Staff entry';
  const pairs = [
    ['Name', f.name],
    ['Phone', formatPhone(f.phone)],
    ['Email', f.email],
    ['Property', [f.address1, f.address2, f.city, f.state, f.postalCode].filter(Boolean).join(', ')],
    ['Project', f.work],
    ['Project reference', f.projectRef],
    ['Referral', f.referral],
    ['Timing', f.timing],
    ['Estimate', f.estimatedValueCents === undefined ? undefined : money(f.estimatedValueCents)],
    ['Plans', f.plansAttached === undefined ? undefined : f.plansAttached ? 'Attached' : 'None attached'],
  ].filter(([, value]) => value);
  return (
    <>
      <PageHeader
        title={item.name ?? channelLabel[item.channel]}
        description={channelLabel[item.channel] + ' · ' + dateTime(item.receivedAt)}
        actions={
          <Button asChild variant="secondary" className="min-h-11">
            <Link href={inquiryPage + (item.state === 'review' ? 'review' : 'all')}>Inquiries</Link>
          </Button>
        }
      />
      <BandStack single>
        <SectionBand
          title="Original request"
          status={
            <StatusBadge tone={item.state === 'review' ? 'warn' : 'neutral'}>{stateLabel[item.state]}</StatusBadge>
          }
        >
          <div className="space-y-3 text-body">
            {item.appointmentCheck && (
              <p role="status" className="text-body font-semibold text-ink">
                {item.appointmentCheck}. Confirm it covers this request before calling.
              </p>
            )}
            {f.message && <p className="whitespace-pre-wrap">{f.message}</p>}
            {!!pairs.length && (
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
                {pairs.map(([label, value]) => (
                  <div className="contents" key={label}>
                    <dt className="text-ink-muted">{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            )}
            <p className="text-small text-ink-muted">
              {source} · {item.sourceId}
            </p>
            {item.state !== 'review' && <p className="text-small text-ink-muted">{item.reason}</p>}
            <div className="flex flex-wrap gap-2">
              {f.phone && (
                <Button asChild variant="secondary" className="min-h-11">
                  <a href={justCallHref(f.phone)}>
                    <Phone /> Call
                  </a>
                </Button>
              )}
              {item.originalUrl && (
                <Button asChild variant="secondary" className="min-h-11">
                  <a href={item.originalUrl} target="_blank" rel="noreferrer">
                    Open Gmail <ExternalLink />
                  </a>
                </Button>
              )}
              {item.customerId && (
                <Button asChild variant="outline" className="min-h-11">
                  <Link href={'/customers/' + item.customerId}>Contact</Link>
                </Button>
              )}
              {item.projectId && (
                <Button asChild variant="outline" className="min-h-11">
                  <Link href={'/projects/' + item.projectId}>Project</Link>
                </Button>
              )}
              {item.ticketId && (
                <Button asChild variant="outline" className="min-h-11">
                  <Link href={'/service/tickets/' + item.ticketId}>Service ticket</Link>
                </Button>
              )}
            </div>
          </div>
        </SectionBand>
        {item.state === 'review' && <RouteInquiry item={item} lookup={setExtra} loading={q.isFetching} />}
      </BandStack>
      {item.related.length > 1 && <InquiryRows rows={item.related} selected={id} />}
    </>
  );
}
