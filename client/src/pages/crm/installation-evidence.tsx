import { ChoiceField } from '@/components/ui/choice-field';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { get, post } from '@/lib/api';
import type { JobBillingEvidence } from '@shared/schema';
import { longDay, useAct } from '../money/common';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

type Observations = {
  row: JobBillingEvidence | null; today: string; canRecord: boolean;
  prewireConflict: string | null; installConflict: string | null; handoverConflict: string | null;
};

const options = [
  ['prewire_return', 'Prewire needs a return visit'],
  ['prewire_complete', 'All prewire finished, including return work'],
  ['first_install_day', 'First equipment installed on site'],
  ['install_canceled', 'Installation canceled before work began'],
];

export function InstallationEvidence({ jobId }: { jobId: string }) {
  const url = '/api/money/jobs/' + jobId + '/billing-evidence';
  const { data, refetch, isError } = useQuery({ queryKey: ['billing-evidence', jobId], queryFn: () => get<Observations>(url) });
  const act = useAct();
  const [entry, setEntry] = useState<{ event: string; occurredOn: string; note: string; revision: number } | null>(null);
  const [busy, setBusy] = useState(false);
  if (isError) return <Button variant="outline" onClick={() => void refetch()}>Retry loading installation dates</Button>;
  if (!data) return null;
  const { row, today } = data;
  const conflicts = [data.prewireConflict, data.installConflict, data.handoverConflict].filter(Boolean);
  const observations = [
    { title: 'Prewire', date: row?.prewireCompleteOn ?? row?.prewireReturnOn, proof: row?.prewireProof,
      status: row?.prewireCompleteOn ? 'Complete' : row?.prewireReturnOn ? 'Return needed' : 'No date recorded' },
    { title: 'First installation', date: row?.firstInstallOn ?? row?.installCanceledOn, proof: row?.installProof,
      status: row?.firstInstallOn ? 'Equipment installed' : row?.installCanceledOn ? 'Canceled' : 'No date recorded' },
  ];
  async function save() {
    setBusy(true);
    const ok = await act(() => post(url, entry), 'Installation record saved');
    await refetch();
    setBusy(false);
    if (ok) setEntry(null);
  }
  return (
    <Card density="compact" data-testid="card-installation-evidence">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-3">
        <CardTitle>Installation dates</CardTitle>
        {data.canRecord && <Button size="sm" variant="outline" data-testid="button-record-work"
          onClick={() => setEntry({ event: '', occurredOn: today, note: '', revision: row?.revision ?? 0 })}>Record work</Button>}
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <dl className="grid gap-3 sm:grid-cols-2">
          {observations.map(({ title, date, status, proof }) => (
            <div key={title} className="min-w-0">
              <dt className="font-medium">{title}</dt>
              <dd className="text-muted-foreground">{status}{date && ' · ' + longDay(date)}</dd>
              {proof && <dd className="mt-1 break-words">{proof.byName} · {proof.note}</dd>}
            </div>
          ))}
        </dl>
        {conflicts.length > 0 && <p className="text-amber-800 dark:text-amber-300">{conflicts.join(' ')}{' '}
          <Link className="underline" href={'/projects/' + jobId + '?tab=readiness'}>Review rooms</Link></p>}
      </CardContent>
      {entry && <Dialog open onOpenChange={open => !open && !busy && setEntry(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Record work on site</DialogTitle>
            <DialogDescription>These dates determine when installments are due. Saving a date does not send an invoice or take a payment.</DialogDescription>
          </DialogHeader>
          <FieldStack>
            <Label htmlFor="work-event">What happened?</Label>
            <ChoiceField id="work-event" value={entry.event} className="w-full"
              onChange={e => setEntry({ ...entry, event: e.target.value })}>
              <option value="">Choose an event</option>
              {options.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </ChoiceField>
          </FieldStack>
          <FieldStack>
            <Label htmlFor="work-date">Actual date</Label>
            <Input type="date" id="work-date" max={today} value={entry.occurredOn}
              onChange={e => setEntry({ ...entry, occurredOn: e.target.value })} />
          </FieldStack>
          <FieldStack>
            <Label htmlFor="work-note">What did you confirm on site?</Label>
            <Textarea id="work-note" value={entry.note} maxLength={500}
              onChange={e => setEntry({ ...entry, note: e.target.value })} />
          </FieldStack>
          {entry.revision !== (row?.revision ?? 0) && <p role="alert">The dates changed. Close this form and review them first.</p>}
          <DialogFooter>
            <Button variant="ghost" disabled={busy} onClick={() => setEntry(null)}>Cancel</Button>
            <Button disabled={busy || !entry.event || !entry.occurredOn || entry.occurredOn > today ||
              entry.note.trim().length < 3 || entry.revision !== (row?.revision ?? 0)} onClick={save}>Save work</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>}
    </Card>
  );
}
