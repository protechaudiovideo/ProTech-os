import { LayoutStack, LayoutRow } from '@/components/ui/layout-stack';
import { ChoiceField } from '@/components/ui/choice-field';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ServiceClockEntry, ServiceReturn, TimeMatch } from '@shared/service-guide';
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
import { post } from '@/lib/api';
import { Chip, longDay, todayYmd, useAct } from '../money/common';
import { serviceForm, type ServicePermissions } from './common';

export function TimeReview({
  id,
  matches,
  entries,
  canReview,
}: {
  id: string;
  entries: ServiceClockEntry[];
  matches: TimeMatch[];
  canReview: boolean;
}) {
  const act = useAct();
  const [busy, setBusy] = useState(false);
  const review = async (match: TimeMatch, sameWork: boolean) => {
    setBusy(true);
    const { entryId, logId, minutes } = match;
    await act(
      () => post(`/api/service/tickets/${id}/reconcile`, { entryId, logId, minutes, sameWork }),
      'Time reviewed',
    );
    setBusy(false);
  };
  const shared = entries.filter(
    (e) =>
      e.allocation === 'held' ||
      (e.allocation === 'assigned' && canReview && !matches.some((m) => m.entryId === e.id && m.sameWork)),
  );
  const assign = async (e: ServiceClockEntry) => {
    setBusy(true);
    const action = e.allocation === 'held' ? 'assign' : 'release';
    await act(
      () => post(`/api/service/tickets/${id}/assign-time`, { entryId: e.id, minutes: e.minutes, date: e.date, action }),
      action === 'assign' ? 'Time assigned to this ticket' : 'Time released for review',
    );
    setBusy(false);
  };
  if (!matches.length && !shared.length) return null;
  return (
    <LayoutStack className="border-b border-line px-4 py-3 text-sm">
      {shared.map((e) => (
        <div key={e.id} className="space-y-2">
          <p className="font-medium">
            {e.worker} · {e.minutes} minutes · {longDay(e.date)}
          </p>
          <p className="text-ink-muted">
            {e.allocation === 'held'
              ? 'This time fits more than one open ticket. Assign it to the correct case before preparing billing.'
              : 'Assigned to this ticket only.'}
          </p>
          {canReview && (
            <Button variant="secondary" className="max-sm:min-h-11!" disabled={busy} onClick={() => assign(e)}>
              {e.allocation === 'held' ? 'Assign time to this ticket' : 'Release for review'}
            </Button>
          )}
        </div>
      ))}
      {matches.map((m) => (
        <LayoutStack space="related" key={m.entryId + m.logId}>
          <p className="font-medium">
            {m.worker} · {m.minutes} minutes · {longDay(m.date)}
          </p>
          <p className="text-ink-muted">
            {m.sameWork === null
              ? 'The ticket and Time Clock may describe the same work. Billing is on hold.'
              : m.sameWork
                ? 'Matched with Time Clock. Counted once.'
                : 'Confirmed as separate work.'}
          </p>
          {canReview && (
            <LayoutRow>
              <Button
                className="max-sm:min-h-11!"
                variant="secondary"
                disabled={busy || m.sameWork === true}
                onClick={() => review(m, true)}
              >
                Same work
              </Button>
              <Button
                className="max-sm:min-h-11!"
                variant="outline"
                disabled={busy || m.sameWork === false}
                onClick={() => review(m, false)}
              >
                Separate work
              </Button>
            </LayoutRow>
          )}
        </LayoutStack>
      ))}
    </LayoutStack>
  );
}

type Unit = {
  id: string;
  jobId: string | null;
  name: string;
  model: string | null;
  serial: string | null;
  location: string | null;
};
type Case = {
  id: string;
  siteId: string | null;
  jobId: string | null;
  status: string;
  assignedUserId: string | null;
  permissions: ServicePermissions;
  returns: ServiceReturn[];
};
type Stage = 'start' | 'delivered' | 'installed' | 'retested' | 'credit';
const labels = {
  start: 'Track a replacement',
  delivered: 'Record delivery',
  installed: 'Confirm installation',
  retested: 'Confirm retest',
  credit: 'Review credit',
};
const creditLabel = {
  pending: 'Credit pending',
  received: 'Credit received',
  not_required: 'No credit needed',
  review: 'Credit not reviewed',
};

export function ReturnWork({ ticket }: { ticket: Case }) {
  const [dialog, setDialog] = useState<{ stage: Stage; unit?: ServiceReturn } | null>(null);
  const active = ticket.permissions.works && !['resolved', 'closed'].includes(ticket.status);
  return (
    <LayoutStack className="border-t border-line px-4 py-3 text-sm max-sm:[&_button]:min-h-11!">
      <p className="font-medium">Replacement history</p>
      {ticket.returns.map((unit) => {
        const stage = !unit.deliveredOn
          ? 'delivered'
          : !unit.installedOn
            ? 'installed'
            : !unit.retestedOn
              ? 'retested'
              : null;
        return (
          <LayoutStack space="related" className="[overflow-wrap:anywhere]" key={unit.equipmentId}>
            <p>
              {[unit.original, unit.serial].filter(Boolean).join(' · ')}
              {unit.replacement && (
                <>
                  {' '}
                  → {unit.replacement} · {unit.replacementSerial}
                </>
              )}
            </p>
            <p className="text-ink-muted">
              Delivered · {longDay(unit.deliveredOn)}
              <br />
              Installed · {longDay(unit.installedOn)}
              <br />
              Retest passed · {longDay(unit.retestedOn)}
            </p>
            <Chip tone={['pending', 'review'].includes(unit.credit) ? 'warn' : 'good'}>{creditLabel[unit.credit]}</Chip>
            <LayoutRow>
              {active && stage && (
                <Button variant="secondary" onClick={() => setDialog({ stage, unit })}>
                  {labels[stage]}
                </Button>
              )}
              {active && ticket.permissions.runs && (
                <Button variant="outline" onClick={() => setDialog({ stage: 'credit', unit })}>
                  {labels.credit}
                </Button>
              )}
            </LayoutRow>
          </LayoutStack>
        );
      })}
      {active &&
        (ticket.siteId && ticket.assignedUserId ? (
          <Button variant="outline" onClick={() => setDialog({ stage: 'start' })}>
            {labels.start}
          </Button>
        ) : (
          <p className="text-ink-muted">Assign this ticket and confirm the service site to track a replacement.</p>
        ))}
      {dialog && <ReturnDialog {...dialog} ticket={ticket} close={() => setDialog(null)} />}
    </LayoutStack>
  );
}

function ReturnDialog({
  stage,
  unit,
  ticket,
  close,
}: {
  stage: Stage;
  unit?: ServiceReturn;
  ticket: Case;
  close: () => void;
}) {
  const act = useAct();
  const { data, error } = useQuery<{ equipment: Unit[] }>({
    queryKey: ['/api/service/sites/' + ticket.siteId],
    enabled: stage === 'start',
  });
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [day, setDay] = useState(todayYmd());
  const [credit, setCredit] = useState('');
  const [fields, setFields] = useState({
    name: '',
    model: '',
    location: '',
    serial: '',
    warrantyUntil: '',
    evidence: '',
  });
  const available = data?.equipment.filter(
    (e) =>
      (!ticket.jobId || !e.jobId || ticket.jobId === e.jobId) && !ticket.returns.some((r) => r.equipmentId === e.id),
  );
  const valid =
    stage === 'start'
      ? selected
      : stage === 'credit'
        ? credit
        : stage === 'retested'
          ? fields.evidence.trim().length >= 6
          : stage === 'installed'
            ? fields.name.trim() && fields.location.trim() && fields.model.trim() && fields.serial.trim()
            : !!day;
  const save = async () => {
    setBusy(true);
    const { evidence, warrantyUntil, ...device } = fields;
    const body = {
      action: stage,
      equipmentId: unit?.equipmentId ?? selected,
      expectedUpdatedAt: unit?.updatedAt,
      ...(['delivered', 'installed', 'retested'].includes(stage) ? { on: day } : {}),
      ...(stage === 'installed'
        ? { ...device, warrantyUntil: warrantyUntil || undefined }
        : stage === 'retested'
          ? { evidence }
          : stage === 'credit'
            ? { credit }
            : {}),
    };
    const saved = await act(() => post(`/api/service/tickets/${ticket.id}/returns`, body), 'Return updated');
    setBusy(false);
    if (saved) close();
  };
  const field = (key: keyof typeof fields, label: string) => (
    <FieldStack>
      <Label htmlFor={'return-' + key}>{label}</Label>
      <Input
        id={'return-' + key}
        type={key === 'warrantyUntil' ? 'date' : 'text'}
        value={fields[key]}
        onChange={(e) => setFields({ ...fields, [key]: e.target.value })}
      />
    </FieldStack>
  );
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && close()}>
      <DialogContent className={`grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden ${serviceForm}`}>
        <DialogHeader>
          <DialogTitle>{labels[stage]}</DialogTitle>
          <DialogDescription>
            {stage === 'installed'
              ? 'This replaces the original device in the register. Check its serial and room.'
              : 'Record the confirmed step on this ticket. Nothing will be sent or ordered.'}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 space-y-3 overflow-y-auto p-1">
          {unit && (
            <p className="text-sm">
              {unit.original} · {unit.serial}
            </p>
          )}
          {stage === 'start' && (
            <FieldStack>
              <Label htmlFor="return-unit">Installed unit</Label>
              <ChoiceField
                id="return-unit"
                className="w-full"
                value={selected}
                onChange={(e) => setSelected(e.target.value)}
              >
                <option value="">Choose a device</option>
                {available?.map((e) => (
                  <option key={e.id} value={e.id}>
                    {[e.name, e.location, e.serial].filter(Boolean).join(' · ')}
                  </option>
                ))}
              </ChoiceField>
              {error ? (
                <p>Could not load the register.</p>
              ) : available?.length === 0 ? (
                <p>No other active units for this project.</p>
              ) : null}
            </FieldStack>
          )}
          {stage === 'credit' && (
            <FieldStack>
              <Label htmlFor="return-credit">Credit status</Label>
              <ChoiceField
                id="return-credit"
                className="w-full"
                value={credit}
                onChange={(e) => setCredit(e.target.value)}
              >
                <option value="">Select status</option>
                <option value="pending">Credit pending</option>
                <option value="received">Credit received</option>
                <option value="not_required">No credit required</option>
              </ChoiceField>
            </FieldStack>
          )}
          {stage !== 'start' && stage !== 'credit' && (
            <FieldStack>
              <Label htmlFor="return-date">Completed on</Label>
              <Input
                id="return-date"
                value={day}
                type="date"
                max={todayYmd()}
                onChange={(e) => setDay(e.target.value)}
              />
            </FieldStack>
          )}
          {stage === 'installed' && (
            <>
              {field('name', 'New device')}
              {field('model', 'Model')}
              {field('serial', 'New serial')}
              {field('location', 'Installation location')}
              {field('warrantyUntil', 'Warranty through, if confirmed')}
            </>
          )}
          {stage === 'retested' && field('evidence', 'What did you test successfully?')}
        </div>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button disabled={busy || !valid} onClick={save}>
            {busy ? 'Saving…' : labels[stage]}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
