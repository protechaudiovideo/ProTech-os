import { formatPhone } from '@shared/phone';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { LayoutStack, LayoutRow } from '@/components/ui/layout-stack';
import { Checkbox } from '@/components/ui/checkbox';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BookOpen, FileText } from 'lucide-react';
import { Link } from 'wouter';
import { LoadError } from '@/components/load-error';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { FieldStack } from '@/components/ui/field-stack';
import { Label } from '@/components/ui/label';
import { ApiError, post } from '@/lib/api';
import { guideTopics, type GuideStatus, type GuideTopic } from '@shared/service-guide';
import { Chip, longDay, todayYmd, useAct } from '../money/common';
import { serviceForm } from './common';

type Review = 'verify' | 'withdraw' | 'demonstrated' | 'received' | 'show' | 'hide';
const actions: Record<Review, string> = {
  verify: 'Verify ProVision',
  withdraw: 'Withdraw contact',
  demonstrated: 'Record demonstration',
  received: 'Confirm receipt',
  show: 'Show on client portal',
  hide: 'Hide from client portal',
};

export function OwnerGuide({ jobId }: { jobId: string }) {
  const [review, setReview] = useState<Review | null>(null);
  const { data, error, refetch } = useQuery<GuideStatus>({ queryKey: [`/api/service/guides/${jobId}`], retry: false });
  const act = useAct();
  if (error instanceof ApiError && error.status === 403)
    return <p className="text-ink-muted">A manager with Projects and Service access can review this guide.</p>;
  if (error) return <LoadError label="the system guide" error={error} retry={() => void refetch()} />;
  if (!data) return <p>Loading the system guide…</p>;
  const { guide, portal } = data;
  const base = `/api/money/jobs/${jobId}/closeout/guide`;
  return (
    <section
      className="space-y-3 border-y border-line py-4 [overflow-wrap:anywhere] max-sm:[&_button]:min-h-11! max-sm:[&_a]:min-h-11!"
      data-testid="owner-guide"
    >
      <LayoutRow className="justify-between">
        <h3 className="text-base font-semibold">Owner’s guide</h3>
        <Chip tone={portal === 'visible' ? 'good' : portal === 'stale' ? 'warn' : 'muted'}>
          {portal === 'visible' ? 'On client portal' : portal === 'stale' ? 'Hidden · review changes' : 'Private'}
        </Chip>
      </LayoutRow>
      <p className="text-ink-muted">
        {guide.equipment.length} installed {guide.equipment.length === 1 ? 'unit' : 'units'} ·{' '}
        {guide.coverage ? guide.coverage.tier + ' through ' + longDay(guide.coverage.through) : 'Coverage unconfirmed'}
      </p>
      {data.productCheckOpen ? (
        <p className="font-medium" role="status">
          Resolve the equipment check before printing or sharing the guide.
        </p>
      ) : (
        <LayoutRow>
          <Button asChild variant="secondary">
            <a href={base} rel="noreferrer" target="_blank" data-testid="link-client-web-guide">
              <BookOpen /> Preview guide
            </a>
          </Button>
          <Button asChild variant="outline">
            <a
              href={base + '.pdf'}
              rel="noreferrer"
              target="_blank"
              data-testid="link-client-guide"
              onClick={() => setTimeout(() => act(async () => null, null), 1500)}
            >
              <FileText /> Open PDF
            </a>
          </Button>
        </LayoutRow>
      )}
      {data.remaining.length > 0 && (
        <div className="flex items-start gap-2" role="status">
          <p className="text-ink-muted">
            {data.remaining[0]} {data.remaining.length > 1 ? `${data.remaining.length - 1} more checks below.` : ''}
          </p>
        </div>
      )}
      <details>
        <DisclosureSummary density="row" className="text-brand">Review support and delivery</DisclosureSummary>
        <LayoutStack>
          {data.remaining.length > 1 && (
            <ul className="list-disc space-y-1 pl-5 text-ink-muted">
              {data.remaining.slice(1).map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}
          <div className="space-y-1">
            {data.siteId && (
              <Link className="inline-flex min-h-11 items-center text-brand" href={'/service/sites/' + data.siteId}>
                Review units, warranties and equipment guides
              </Link>
            )}
            <p>
              {data.supportOwner
                ? `Support accepted by ${data.supportOwner} · ${longDay(data.supportOn)}`
                : 'Support handoff pending'}
            </p>
            <p>{data.declined ? 'Plan declined' : data.enrolled ? 'Enrollment recorded' : 'No confirmed enrollment'}</p>
            <p>
              {guide.contact
                ? `ProVision · ${formatPhone(guide.contact.phone)} · verified through ${longDay(guide.contact.validThrough)}`
                : 'ProVision contact unverified'}
            </p>
            {data.verification && (
              <p className="text-ink-muted">
                Checked by {data.verification.verifiedBy} · {longDay(data.verification.verifiedOn)} ·{' '}
                {data.verification.sourceRef}
              </p>
            )}
          </div>
          {data.canVerify && (
            <LayoutRow>
              <Button variant="outline" onClick={() => setReview('verify')}>
                {actions.verify}
              </Button>
              {data.contactRevision && (
                <Button variant="ghost" onClick={() => setReview('withdraw')}>
                  {actions.withdraw}
                </Button>
              )}
            </LayoutRow>
          )}
          <p className="text-ink-muted">
            Training · {longDay(guide.trainedOn)}
            <br />
            Client demonstration · {longDay(guide.demonstratedOn)}
            <br />
            Receipt of this version · {longDay(data.receivedOn)}
          </p>
          {data.canEdit && (
            <LayoutRow>
              <Button
                variant="secondary"
                disabled={!guide.trainedOn || !guide.equipment.length}
                onClick={() => setReview('demonstrated')}
              >
                {actions.demonstrated}
              </Button>
              <Button
                variant="secondary"
                disabled={data.productCheckOpen || !guide.trainedOn || !guide.equipment.length || !!data.receivedOn}
                onClick={() => setReview('received')}
              >
                {actions.received}
              </Button>
              {portal === 'missing' ? (
                <p className="basis-full text-ink-muted">No existing client portal.{!data.productCheckOpen && ' You can still print the guide.'}</p>
              ) : portal === 'visible' ? (
                <Button variant="outline" onClick={() => setReview('hide')}>
                  {actions.hide}
                </Button>
              ) : (
                <Button variant="outline" disabled={!!data.remaining.length} onClick={() => setReview('show')}>
                  {actions.show}
                </Button>
              )}
              {portal === 'stale' && (
                <Button variant="ghost" onClick={() => setReview('hide')}>
                  Clear earlier approval
                </Button>
              )}
            </LayoutRow>
          )}
        </LayoutStack>
      </details>
      {review && (
        <GuideDialog
          key={[jobId, review, data.version, data.revision].join('/')}
          data={data}
          jobId={jobId}
          action={review}
          onClose={() => setReview(null)}
        />
      )}
    </section>
  );
}

function GuideDialog({
  data,
  jobId,
  action,
  onClose,
}: {
  data: GuideStatus;
  jobId: string;
  action: Review;
  onClose: () => void;
}) {
  const act = useAct();
  const [busy, setBusy] = useState(false);
  const [on, setOn] = useState(todayYmd());
  const [topics, setTopics] = useState<GuideTopic[]>([]);
  const [checked, setChecked] = useState(false);
  const [phone, setPhone] = useState(data.guide.contact?.phone ?? '');
  const [link, setLink] = useState(data.guide.contact?.requestUrl ?? '');
  const [ref, setRef] = useState('');
  const [through, setThrough] = useState('');
  const valid =
    action === 'demonstrated'
      ? topics.length > 0
      : action === 'verify'
        ? checked && phone.trim() && ref.trim() && through
        : action === 'show'
          ? checked
          : true;
  const save = async () => {
    setBusy(true);
    const provider = action === 'verify' || action === 'withdraw';
    const body = provider
      ? {
          action,
          expectedId: data.contactRevision,
          ...(action === 'verify'
            ? {
                phone: phone.trim(),
                requestUrl: link.trim() || null,
                sourceRef: ref.trim(),
                verifiedOn: on,
                validThrough: through,
                confirmed24Hours: checked,
              }
            : {}),
        }
      : {
          action,
          revision: data.revision,
          version: data.version,
          ...(action === 'demonstrated'
            ? { on, topics }
            : action === 'received'
              ? { on }
              : action === 'show'
                ? { reviewed: checked }
                : {}),
        };
    const result = await act(
      () => post(provider ? '/api/service/support-contact' : `/api/service/guides/${jobId}/review`, body),
      'Saved',
    );
    setBusy(false);
    if (result) onClose();
  };
  const hint = {
    verify:
      'Use the provider’s current documentation. This contact applies to every guide. Changing it hides earlier portal approvals.',
    withdraw: 'This removes the number from all guides and hides existing portal copies until reviewed again.',
    demonstrated: 'Select only the tasks the client completed without help. This replaces the previous checklist.',
    received: 'Confirm the client received this exact version in print or online. No message will be sent.',
    show: 'The current guide will be available to anyone with this project’s existing private portal link. No message will be sent.',
    hide: 'Remove this guide from the client portal. Previously downloaded copies stay with the client.',
  }[action];
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className={`grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden ${serviceForm}`}>
        <DialogHeader>
          <DialogTitle>{actions[action]}</DialogTitle>
          <DialogDescription>{hint}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 space-y-4 overflow-y-auto p-1">
          {action === 'verify' && (
            <>
              <FieldStack>
                <Label htmlFor="contact-phone">ProVision 24/7 number</Label>
                <Input id="contact-phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
              </FieldStack>
              <FieldStack>
                <Label htmlFor="request-url">Public service request link, if verified</Label>
                <Input id="request-url" type="url" value={link} onChange={(e) => setLink(e.target.value)} />
              </FieldStack>
              <FieldStack>
                <Label htmlFor="contact-reference">Provider document or case reference</Label>
                <Input id="contact-reference" value={ref} onChange={(e) => setRef(e.target.value)} />
              </FieldStack>
            </>
          )}
          {['verify', 'demonstrated', 'received'].includes(action) && (
            <FieldStack>
              <Label htmlFor="guide-event-day">
                {action === 'verify' ? 'Verified on' : action === 'received' ? 'Received on' : 'Demonstrated on'}
              </Label>
              <Input
                id="guide-event-day"
                type="date"
                value={on}
                max={todayYmd()}
                onChange={(e) => setOn(e.target.value)}
              />
            </FieldStack>
          )}
          {action === 'verify' && (
            <FieldStack>
              <Label htmlFor="verify-through">Verified through</Label>
              <Input
                id="verify-through"
                type="date"
                min={todayYmd()}
                value={through}
                onChange={(e) => setThrough(e.target.value)}
              />
            </FieldStack>
          )}
          {action === 'demonstrated' &&
            Array.from(new Set(data.guide.equipment.map((e) => e.topic))).map((topic) => (
              <label key={topic} className="flex min-h-11 items-center gap-3 text-sm">
                <Checkbox
                  checked={topics.includes(topic)}
                  onChange={(e) => setTopics(e.target.checked ? [...topics, topic] : topics.filter((t) => t !== topic))}
                />
                {guideTopics[topic].title}
              </label>
            ))}
          {action === 'show' && (
            <div>
              <p className="font-medium">
                {data.guide.customer} · {data.guide.equipment.length} installed{' '}
                {data.guide.equipment.length === 1 ? 'unit' : 'units'}
              </p>
              <a
                className="inline-flex min-h-11 items-center text-brand"
                target="_blank"
                rel="noreferrer"
                href={`/api/money/jobs/${jobId}/closeout/guide`}
              >
                Review the client copy
              </a>
            </div>
          )}
          {(action === 'verify' || action === 'show') && (
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <Checkbox checked={checked} onChange={(e) => setChecked(e.target.checked)} />
              {action === 'verify'
                ? 'I confirmed the number, 24/7 availability and any request link.'
                : 'I reviewed this version for this client and approve sharing it on their portal.'}
            </label>
          )}
        </div>
        <DialogFooter>
          <Button disabled={busy} variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy || !valid} onClick={save}>
            {busy ? 'Saving…' : actions[action]}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
