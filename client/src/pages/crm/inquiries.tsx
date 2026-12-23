import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ChevronLeft, Plus } from 'lucide-react';
import { channels, channelLabel, type InquiryList, type InquiryListRow } from '@shared/inquiries';
import { formatPhoneInput } from '@shared/phone';
import { PageHeader, EmptyState, Segmented } from '@/components/ds';
import { LoadError } from '@/components/load-error';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { fieldClass } from '@/components/ui/kit-styles';
import { post } from '@/lib/api';
import { CrmNav, Pager } from './common';
import { inquiryApi, inquiryPage, original, useCanReadInquiries, useInquiryRefresh } from './intake-status';
import { InquiryOriginal, InquiryRows } from './inquiry-detail';
import { InquirySources } from './inquiry-sources';

function Capture({ close }: { close: () => void }) {
  const [, navigate] = useLocation();
  const refresh = useInquiryRefresh();
  const [phone, setPhone] = useState('');
  const [local] = useState(() =>
    new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16),
  );
  const save = useMutation({
    mutationFn: (data: FormData) => {
      const read = (field: string) => String(data.get(field) ?? '').trim() || undefined;
      const facts = {
        name: read('name'),
        email: read('email'),
        phone: read('phone'),
        work: read('work'),
        address1: read('address'),
        address2: read('unit'),
        city: read('city'),
        state: read('state'),
        postalCode: read('postal'),
        projectRef: read('projectRef'),
        referral: read('referral'),
        timing: read('timing'),
        plansAttached: read('plans') === 'on' || undefined,
        intent: read('intent'),
        message: read('message'),
      };
      return post<InquiryListRow>(inquiryApi, {
        channel: read('channel'),
        sourceId: read('sourceId'),
        receivedAt: new Date(read('receivedAt')!).toISOString(),
        facts,
      });
    },
    onSuccess: async (result) => {
      await refresh();
      close();
      navigate(original(result.id));
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) close();
      }}
    >
      <DialogContent className="max-md:[&_input:not([type=checkbox])]:h-11 max-md:[&_select]:h-11 max-md:[&_form_button]:min-h-11!">
        <DialogHeader>
          <DialogTitle>Log an inquiry</DialogTitle>
          <DialogDescription>
            Use the original message ID to prevent duplicates. No reply will be sent.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(new FormData(e.currentTarget));
          }}
        >
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="manual-channel">Source</Label>
              <select id="manual-channel" name="channel" className={fieldClass + ' min-h-11 w-full px-3'}>
                {channels.map((k) => (
                  <option value={k} key={k}>
                    {channelLabel[k]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="manual-id">Original message ID</Label>
              <Input id="manual-id" name="sourceId" maxLength={180} required />
            </div>
            <div className="min-w-0">
              <Label htmlFor="manual-time">Received</Label>
              <Input id="manual-time" name="receivedAt" type="datetime-local" defaultValue={local} required />
            </div>
            <div>
              <Label htmlFor="manual-intent">Request type</Label>
              <select id="manual-intent" name="intent" className={fieldClass + ' min-h-11 w-full px-3'}>
                <option value="unknown">Check first</option>
                <option value="sales">New work</option>
                <option value="service">Service</option>
              </select>
            </div>
            <div>
              <Label htmlFor="manual-name">Name</Label>
              <Input id="manual-name" name="name" maxLength={180} />
            </div>
            <div>
              <Label htmlFor="manual-phone">Phone</Label>
              <Input
                id="manual-phone"
                name="phone"
                type="tel"
                maxLength={40}
                value={phone}
                onChange={(e) => setPhone(formatPhoneInput(e.target.value))}
              />
            </div>
            <div>
              <Label htmlFor="manual-email">Email</Label>
              <Input id="manual-email" name="email" type="email" maxLength={254} />
            </div>
            <div>
              <Label htmlFor="manual-work">Project</Label>
              <Input id="manual-work" name="work" maxLength={180} />
            </div>
            <div>
              <Label htmlFor="manual-address">Street address</Label>
              <Input id="manual-address" name="address" maxLength={200} />
            </div>
            <div>
              <Label htmlFor="manual-zip">ZIP code</Label>
              <Input id="manual-zip" name="postal" maxLength={20} />
            </div>
          </div>
          <div>
            <Label htmlFor="manual-message">Original request</Label>
            <Textarea id="manual-message" name="message" maxLength={12000} />
          </div>
          <details>
            <summary className="min-h-11 cursor-pointer py-3 text-small font-semibold text-brand">
              More details from the request
            </summary>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="manual-unit">Unit or suite</Label>
                <Input id="manual-unit" name="unit" maxLength={100} />
              </div>
              <div>
                <Label htmlFor="manual-city">City</Label>
                <Input id="manual-city" name="city" maxLength={100} />
              </div>
              <div>
                <Label htmlFor="manual-state">State</Label>
                <Input id="manual-state" name="state" maxLength={80} />
              </div>
              <div>
                <Label htmlFor="manual-reference">Project reference</Label>
                <Input id="manual-reference" name="projectRef" maxLength={120} />
              </div>
              <div>
                <Label htmlFor="manual-referral">Referral</Label>
                <Input id="manual-referral" name="referral" maxLength={160} />
              </div>
              <div>
                <Label htmlFor="manual-timing">Timing</Label>
                <Input id="manual-timing" name="timing" maxLength={160} />
              </div>
            </div>
            <Label htmlFor="manual-plans" className="flex min-h-11 items-center gap-2">
              <input id="manual-plans" type="checkbox" name="plans" className="size-5 accent-brand" /> Plans attached
            </Label>
          </details>
          {save.error && (
            <p role="alert" className="text-small text-danger">
              {save.error.message}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? 'Saving…' : 'Save inquiry'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function History({ view }: { view: 'review' | 'all' }) {
  const [, navigate] = useLocation();
  const [channel, setChannel] = useState('');
  const [adding, setAdding] = useState(false);
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ state: view, offset: String((page - 1) * 20) });
  if (channel) params.set('channel', channel);
  const q = useQuery<InquiryList>({ queryKey: [inquiryApi + '?' + params.toString()], refetchInterval: 60_000 });
  return (
    <>
      <PageHeader
        title="Inquiries"
        description="Check uncertain matches before linking a contact or project."
        actions={
          <Button className="min-h-11 max-md:h-11" onClick={() => setAdding(true)}>
            <Plus /> Log inquiry
          </Button>
        }
      />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Segmented
          aria-label="Inquiry status"
          value={view}
          options={[
            { value: 'review', label: 'Needs review' },
            { value: 'all', label: 'All' },
          ]}
          onChange={(v) => {
            setPage(1);
            navigate(inquiryPage + v);
          }}
        />
        <div className="min-w-0">
          <Label htmlFor="filter-inquiry" className="sr-only">
            Filter by source
          </Label>
          <select
            id="filter-inquiry"
            value={channel}
            className={fieldClass + ' min-h-11 max-md:h-11 max-w-full px-3'}
            onChange={(e) => {
              setChannel(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All sources</option>
            {channels.map((k) => (
              <option key={k} value={k}>
                {channelLabel[k]}
              </option>
            ))}
          </select>
        </div>
        <Button asChild variant="link" className="min-h-11 px-1 md:ml-auto">
          <Link href={inquiryPage + 'sources'}>Check sources</Link>
        </Button>
      </div>
      {q.error ? (
        <LoadError label="inquiries" error={q.error} retry={() => void q.refetch()} />
      ) : !q.data ? (
        <p role="status">Loading inquiries…</p>
      ) : (
        <>
          {q.data.items.length ? (
            <InquiryRows rows={q.data.items} />
          ) : (
            <EmptyState
              title={view === 'review' ? 'No matches need review' : 'No inquiries here yet'}
              description="Check your sources and compare the inbox and call log for missing requests."
              onClearFilter={
                channel
                  ? () => {
                      setChannel('');
                      setPage(1);
                    }
                  : undefined
              }
            />
          )}
          {q.data.total > 20 && <Pager page={page} pageSize={20} total={q.data.total} onPage={setPage} />}
        </>
      )}
      {adding && <Capture close={() => setAdding(false)} />}
    </>
  );
}

export function InquiriesPage({ view, id }: { view: string | null; id: string | null }) {
  const allowed = useCanReadInquiries();
  return (
    <>
      <CrmNav top />
      <div className="mx-auto min-w-0 max-w-3xl [overflow-wrap:anywhere]">
        <Button variant="link" asChild className="mb-2 min-h-11 px-0">
          <Link href="/pipeline">
            <ChevronLeft /> Pipeline
          </Link>
        </Button>
        {!allowed ? (
          <LoadError label="inquiries" error={{ status: 403 }} />
        ) : id ? (
          <InquiryOriginal key={id} id={id} />
        ) : view === 'sources' ? (
          <InquirySources />
        ) : (
          <History view={view === 'all' ? 'all' : 'review'} />
        )}
      </div>
    </>
  );
}
