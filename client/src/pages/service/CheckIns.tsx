import { formatPhone } from '@shared/phone';
import { LayoutStack } from '@/components/ui/layout-stack';
import { ChoiceField } from '@/components/ui/choice-field';
import { justCallHref } from '@/lib/justcall';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'wouter';
import { Phone } from 'lucide-react';
import type { ServiceCheckIn } from '@shared/service-guide';
import { LoadError } from '@/components/load-error';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FieldStack } from '@/components/ui/field-stack';
import { Label } from '@/components/ui/label';
import { ApiError, post } from '@/lib/api';
import { Pad, Section } from '../clean-kit';
import { Chip, longDay, todayYmd, useAct } from '../money/common';
import { ServiceTabs, serviceForm } from './common';

export function CheckIns({ id }: { id?: string }) {
  const { data, error, refetch } = useQuery<{ calls: ServiceCheckIn[] }>({
    queryKey: ['/api/service/check-ins' + (id ? '?jobId=' + encodeURIComponent(id) : '')],
    retry: false,
    refetchOnWindowFocus: true,
    staleTime: 0,
  });
  return (
    <div className="mx-auto max-w-3xl">
      <ServiceTabs />
      <PageHeader
        title="Six-month check-ins"
        description="Personal follow-up after a client starts using the system."
      />
      <LayoutStack space="section">
        {error instanceof ApiError && error.status === 403 ? (
          <p>These calls are private to the owner.</p>
        ) : error ? (
          <LoadError label="check-ins" error={error} retry={() => void refetch()} />
        ) : !data ? (
          <p>Checking due calls…</p>
        ) : data.calls.length ? (
          data.calls.map((call) => <Call key={call.jobId + call.handoverRevision + call.lastEvent} call={call} />)
        ) : (
          <Section>
            <Pad>
              <p role="status">No check-in due here.</p>
            </Pad>
          </Section>
        )}
      </LayoutStack>
    </div>
  );
}

function Call({ call }: { call: ServiceCheckIn }) {
  const act = useAct();
  const cache = useQueryClient();
  const [choice, setChoice] = useState('');
  const [day, setDay] = useState('');
  const [busy, setBusy] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const retry = choice === 'no_answer' || choice === 'call_later';
  const phone = call.phone?.replace(/\D/g, '') ?? '';
  const key = 'check-in-' + call.jobId;
  const save = async () => {
    setBusy(true);
    const saved = await act(
      () =>
        post('/api/service/check-ins/' + call.jobId, {
          requestId,
          handoverOn: call.handoverOn,
          handoverRevision: call.handoverRevision,
          lastEvent: call.lastEvent,
          outcome: choice,
          ...(retry ? { retryOn: day } : {}),
        }),
      retry ? 'Return call scheduled' : 'Check-in recorded',
    );
    if (saved) await cache.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('/api/today') });
    setBusy(false);
  };
  return (
    <Section title={call.customer} className="[overflow-wrap:anywhere]">
      <Pad className={`space-y-2 ${serviceForm}`}>
        <div>
          <p className="font-medium">{call.system}</p>
          <p className="text-ink-muted">
            Handover · {longDay(call.handoverOn)}
            <br />
            Follow up · {longDay(call.dueOn)}
          </p>
        </div>
        {!!call.issues.length && (
          <div className="space-y-1">
            <Chip tone="warn">Service follow-up</Chip>
            {call.issues.map((t) => (
              <Link key={t.id} className="flex min-h-8 items-center text-brand" href={'/service/tickets/' + t.id}>
                {t.otherSite && 'Other property · '}#{t.number} · {t.title}
              </Link>
            ))}
            <p className="text-ink-muted">Review the open work first. Recording a call keeps the ticket open.</p>
          </div>
        )}
        {call.recentOn ? (
          <p className="text-ink-muted">
            You have a recent conversation from {longDay(call.recentOn)}. Check the open case before calling again.
          </p>
        ) : /^1?[2-9]\d{9}$/.test(phone) ? (
          <Button asChild>
            <a href={justCallHref(phone)}>
              <Phone /> Call {formatPhone(call.phone)}
            </a>
          </Button>
        ) : (
          <p>Check the client’s phone number first.</p>
        )}
        {call.siteId && (
          <Link className="flex min-h-8 items-center text-brand" href={'/service/sites/' + call.siteId}>
            Review equipment and service history
          </Link>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <FieldStack>
            <Label htmlFor={key}>What happened?</Label>
            <ChoiceField
              className="w-full"
              id={key}
              value={choice}
              onChange={(e) => {
                setChoice(e.target.value);
                setRequestId(crypto.randomUUID());
              }}
            >
              <option value="">Select outcome</option>
              <option value="spoke">Spoke with client</option>
              <option value="no_answer">No answer</option>
              <option value="call_later">Call later</option>
              <option value="already_spoke">Already spoke recently</option>
            </ChoiceField>
          </FieldStack>
          {retry && (
            <FieldStack>
              <Label htmlFor={key + '-day'}>Call back on</Label>
              <Input
                type="date"
                id={key + '-day'}
                value={day}
                onChange={(e) => {
                  setDay(e.target.value);
                  setRequestId(crypto.randomUUID());
                }}
              />
            </FieldStack>
          )}
        </div>
        <Button variant="secondary" disabled={busy || !choice || (retry && day <= todayYmd())} onClick={save}>
          {busy ? 'Saving…' : 'Save outcome'}
        </Button>
      </Pad>
    </Section>
  );
}
