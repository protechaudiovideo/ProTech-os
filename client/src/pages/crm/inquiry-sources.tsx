import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link } from 'wouter';
import { ExternalLink, Mail, MessageSquare, PhoneMissed, ClipboardList } from 'lucide-react';
import { channelLabel, type InquirySource, type MailPreview } from '@shared/inquiries';
import { formatPhone, formatPhoneInput } from '@shared/phone';
import { PageHeader, StatusBadge, type StatusTone } from '@/components/ds';
import { LoadError } from '@/components/load-error';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { post } from '@/lib/api';
import { useAuth } from '@/hooks/use-auth';
import { useToast } from '@/hooks/use-toast';
import { Card } from './light-card';
import { dateTime } from './common';
import { inquiryApi, inquiryPage, useInquiryRefresh, useInquiryStatus } from './intake-status';

const states: Record<InquirySource['status'], [string, StatusTone]> = {
  off: ['Off', 'neutral'],
  waiting: ['Unverified', 'warn'],
  error: ['Check source', 'danger'],
  stale: ['Overdue', 'danger'],
  connected: ['Connected', 'ok'],
};
export const sourceIcons = { website: ClipboardList, email: Mail, missed_call: PhoneMissed, text: MessageSquare };
const titles = { website: 'Website forms', email: 'Sales emails', missed_call: 'Missed calls', text: 'Incoming texts' };
const intro = {
  website:
    'Read Wix consultation submissions delivered to the company Gmail account linked to your Package Track login.',
  email:
    'Read incoming messages carrying one dedicated custom Gmail label. Keep unrelated and personal emails outside it.',
  missed_call:
    'Use the missed-call and voicemail events delivered to the existing JustCall integration for one business line.',
  text: 'Use incoming texts delivered to the existing JustCall integration for one business line. The provider must send SMS received events.',
};

function Setup({ source, close }: { source: InquirySource; close: () => void }) {
  const { channel, enabled } = source;
  const [label, setLabel] = useState(source.label ?? '');
  const mail = channel === 'website' || channel === 'email';
  const { toast } = useToast();
  const refresh = useInquiryRefresh();
  const body = { channel, ...(label.trim() ? { label: label.trim() } : {}) };
  const preview = useMutation({ mutationFn: () => post<MailPreview>(inquiryApi + '/preview', body) });
  const save = useMutation({
    mutationFn: () => post(inquiryApi + '/configure', { ...body, enabled: !enabled }),
    onSuccess: async () => {
      await refresh();
      toast({
        title: enabled ? 'Source paused' : 'Source enabled',
        description: enabled
          ? 'Saved inquiries are unchanged.'
          : 'Check the next delivery before relying on this source.',
      });
      close();
    },
  });
  const busy = save.isPending || preview.isPending;
  const missing = channel !== 'website' && !label.trim();
  const error = save.error ?? preview.error;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{titles[channel]}</DialogTitle>
          <DialogDescription>{intro[channel]}</DialogDescription>
        </DialogHeader>
        {channel !== 'website' && (
          <FieldStack>
            <Label htmlFor="source-label">{mail ? 'Gmail label' : 'JustCall business number'}</Label>
            <Input
              id="source-label"
              type={mail ? 'text' : 'tel'}
              maxLength={mail ? 120 : 40}
              value={mail ? label : formatPhone(label)}
              disabled={enabled || busy}
              onChange={(e) => {
                setLabel(mail ? e.target.value : formatPhoneInput(e.target.value));
                preview.reset();
                save.reset();
              }}
            />
          </FieldStack>
        )}
        <p className="text-body">
          {enabled
            ? 'Pausing stops new intake. Saved records stay in the pipeline.'
            : 'Only new requests are collected after activation. Each can create a lead, service ticket or review. No replies are sent.'}
        </p>
        {mail && (
          <div className="space-y-2">
            <Button
              variant="secondary"
              className="min-h-11"
              disabled={busy || missing}
              onClick={() => preview.mutate()}
            >
              {preview.isPending ? 'Checking…' : 'Preview recent mail'}
            </Button>
            <p className="text-small text-ink-muted">
              Check up to 10 messages from the past 30 days. Preview does not save inquiries.
            </p>
            {preview.data && (
              <div aria-live="polite">
                {!preview.data.complete && (
                  <p className="text-small text-warn">Partial preview. Check Gmail for more.</p>
                )}
                {!preview.data.items.length && <p className="text-small">No matching mail found in this sample.</p>}
                <ul className="divide-y divide-line">
                  {preview.data.items.map((item) => (
                    <li key={item.originalUrl}>
                      <a
                        href={item.originalUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="flex min-h-11 items-center justify-between gap-2 py-2 text-small"
                      >
                        <span>
                          <span className="block text-brand">{dateTime(item.receivedAt)}</span>
                          {item.outcome}
                        </span>
                        <ExternalLink className="size-4 shrink-0 text-brand" />
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-small text-danger">
            {error.message}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button disabled={busy || (!enabled && missing)} onClick={() => save.mutate()}>
            {save.isPending ? 'Saving…' : enabled ? 'Pause source' : 'Enable source'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function InquirySources() {
  const { user } = useAuth();
  const q = useInquiryStatus();
  const [selected, setSelected] = useState<InquirySource>();
  return (
    <>
      <PageHeader
        title="Inquiry sources"
        description="Check the original inbox or call log when a source is off, unverified or overdue."
        actions={
          <Button asChild variant="secondary" className="min-h-11">
            <Link href={inquiryPage + 'all'}>All inquiries</Link>
          </Button>
        }
      />
      {q.error ? (
        <LoadError error={q.error} label="inquiry sources" retry={() => void q.refetch()} />
      ) : !q.data ? (
        <p role="status">Checking sources…</p>
      ) : (
        <Card>
          <ul className="divide-y divide-line">
            {q.data.sources.map((source) => {
              const { channel, lastSuccessAt, lastReceivedAt } = source;
              const Icon = sourceIcons[channel];
              const [label, tone] = states[source.status];
              return (
                <li
                  key={channel}
                  data-testid={'inquiry-source-' + channel}
                  className="flex flex-wrap items-center justify-between gap-2 p-4"
                >
                  <div className="min-w-0 flex-1 basis-40 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <Icon className="size-4 text-ink-muted" />
                      <h2 className="text-heading">{titles[channel]}</h2>
                      <StatusBadge tone={tone}>{label}</StatusBadge>
                    </div>
                    <p className="text-body">{source.detail}</p>
                    <p className="text-small text-ink-muted">
                      Last success · {lastSuccessAt ? dateTime(lastSuccessAt) : 'Never'}
                    </p>
                    {lastReceivedAt && (
                      <p className="text-small text-ink-muted">Last inquiry · {dateTime(lastReceivedAt)}</p>
                    )}
                    {source.lastFailureAt && (
                      <p className="text-small text-ink-muted">Last failure · {dateTime(source.lastFailureAt)}</p>
                    )}
                  </div>
                  {user?.isAdmin && (
                    <Button
                      variant="secondary"
                      className="min-h-11"
                      onClick={() => setSelected(source)}
                      aria-label={(source.enabled ? 'Manage ' : 'Set up ') + channelLabel[channel]}
                    >
                      {source.enabled ? 'Manage' : 'Set up'}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>
      )}
      <p className="mt-4 text-small text-ink-muted">
        Website and sales email use Gmail. Calls and texts use JustCall.{' '}
        {user?.isAdmin ? 'A successful check can find zero messages.' : 'An administrator manages the connections.'}
      </p>
      {selected && <Setup source={selected} close={() => setSelected(undefined)} />}
    </>
  );
}
