import { useRef, useState, type ReactNode } from 'react';
import { CalendarDays } from 'lucide-react';
import { FIELD_RATE_CENTS, fieldPrice, type FieldChangeInput } from '@shared/field-change';
import { formatCents, parseUsdToCents } from '@shared/proposals/money';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { ApiError, post } from '@/lib/api';
import { FieldEquipment, validItem, type Selection } from './field-equipment';

export const fieldKinds = {
  addition: 'Client request',
  missed: 'Missed scope',
  correction: 'ProTech correction',
  courtesy: 'Courtesy',
  extension: 'Additional work',
};

type Step = 'scope' | 'estimate' | 'review';
type Saved = { coId: string | null; seq: number | null; totalCents: number };
type Parent = { id: string; seq: number };
type Props = {
  jobId: string;
  parent?: Parent;
  calendar: ReactNode;
  onClose: () => void;
  onSaved: () => void;
};

function parseDiscount(value: string) {
  try {
    const amount = parseUsdToCents(value) ?? 0;
    return amount >= 0 && amount <= 100_000_000 ? amount : null;
  }
  catch { return null; }
}

export function FieldChangeDialog({ jobId, parent, calendar, onClose, onSaved }: Props) {
  const { toast } = useToast();
  const [requestId] = useState(() => crypto.randomUUID());
  const [step, setStep] = useState<Step>('scope');
  const [kind, setKind] = useState<FieldChangeInput['kind']>(parent ? 'extension' : 'addition');
  const [description, setDescription] = useState('');
  const [items, setItems] = useState<Selection[]>([]);
  const [minutes, setMinutes] = useState('30');
  const [trip, setTrip] = useState(false);
  const [discount, setDiscount] = useState('');
  const [reason, setReason] = useState('');
  const [schedule, setSchedule] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const content = useRef<HTMLDivElement>(null);

  const courtesy = kind === 'courtesy';
  const reduction = parseDiscount(discount);
  const validTime = /^\d+$/.test(minutes) && Number(minutes) <= 60000;
  const scopeComplete = !!description.trim() && (courtesy || items.every(validItem));
  const input: FieldChangeInput = {
    requestId, kind, description: description.trim(),
    items: courtesy ? [] : items.map(({ product, quantity }) => ({
      productId: product.id, quantity: Number(quantity), unitPriceCents: product.priceCents,
    })),
    minutes: courtesy ? 0 : Number(minutes),
    separateTrip: !courtesy && trip,
    schedule: courtesy ? '' : schedule.trim(),
    discountCents: courtesy ? 0 : reduction ?? 0,
    reason: courtesy ? description.trim().slice(0, 500) : reduction ? reason.trim() : '',
    ...(parent && { parentId: parent.id }),
  };
  const price = scopeComplete && validTime && reduction !== null ? fieldPrice(input) : null;
  const ready = price && price.totalCents > 0 && price.totalCents <= 2_147_483_647 && !!input.schedule && (!input.discountCents || !!input.reason);

  function move(next: Step) {
    setStep(next);
    setError('');
    content.current?.scrollTo(0, 0);
    content.current?.focus();
  }

  async function save() {
    if (saving || !(courtesy ? scopeComplete : ready)) return;
    setSaving(true);
    setError('');
    try {
      const saved = await post<Saved>(`/api/lifecycle/jobs/${jobId}/field-change`, input);
      toast(saved.coId ? {
        title: `Change order ${saved.seq} ready for signature`,
        description: 'Use Send to client to share the link. Wait for acceptance before starting.',
      } : { title: 'Courtesy logged', description: 'No charge or change order.' });
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to confirm the save. Check your connection and retry here.');
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !saving) onClose(); }}>
      <DialogContent ref={content} onOpenAutoFocus={event => { event.preventDefault(); content.current?.focus(); }}
        onInteractOutside={event => event.preventDefault()} data-testid="dialog-field-change">
        <DialogHeader className="pr-6">
          <DialogTitle>{step === 'scope' ? parent ? `Extend change order ${parent.seq}` : 'New field change' : step === 'estimate' ? 'Price and timing' : 'Client review'}</DialogTitle>
          <DialogDescription>
            {step === 'scope' ? parent ? 'Pause work until the client signs for the extra scope.' : 'What changed on site?' :
              step === 'estimate' ? 'Internal estimate. The client sees one fixed price.' : 'Check the scope, timing and price before creating the order.'}
          </DialogDescription>
        </DialogHeader>
        {step === 'scope' && (
          <>
            {!parent && (
              <RadioGroup value={kind} onValueChange={value => setKind(value as FieldChangeInput['kind'])} aria-label="Reason for change" className="gap-0 divide-y">
                {(['addition', 'missed', 'correction', 'courtesy'] as const).map(value => (
                  <Label key={value} className="flex min-h-11 items-center gap-3">
                    <RadioGroupItem value={value} />{fieldKinds[value]}
                    {value === 'courtesy' && <span className="ml-auto text-[13px] font-normal text-muted-foreground">No charge</span>}
                  </Label>
                ))}
              </RadioGroup>
            )}
            <div className="space-y-1">
              <Label htmlFor="field-description">{courtesy ? 'Private job note' : 'Scope for the client'}</Label>
              <Textarea id="field-description" maxLength={1500} value={description} onChange={e => setDescription(e.target.value)}
                placeholder={courtesy ? 'Rebooted the router' : 'Mount the patio TV and connect it to the existing system.'} />
              <p className="text-[13px] text-muted-foreground">
                {courtesy ? 'This stays on the job. No invoice or change order.' : kind === 'addition' ? 'Use standard equipment for client requests.' : parent ? 'Include only the additional work and equipment.' : 'Choose suitable equipment. Apply any discount on the next screen.'}
              </p>
            </div>
            {!courtesy && <FieldEquipment jobId={jobId} items={items} onChange={setItems} />}
          </>
        )}
        {step === 'estimate' && (
          <>
            <div className="space-y-1">
              <Label htmlFor="field-minutes">{parent ? 'Extra crew time (minutes)' : 'Estimated crew time (minutes)'}</Label>
              <Input id="field-minutes" className="h-11" inputMode="numeric" value={minutes} onChange={e => setMinutes(e.target.value)} />
              {!validTime && <p className="text-[13px] text-destructive">Enter 0 to 60,000 whole minutes.</p>}
              <Label className="flex min-h-11 items-center gap-2">
                <Checkbox checked={trip} onCheckedChange={v => { setTrip(v === true); setSchedule(''); }} /> Separate trip
                <span className="ml-auto text-[13px] font-normal text-muted-foreground">{trip ? '1 hr minimum' : '30 min on site'}</span>
              </Label>
              <p className="text-[13px] text-muted-foreground">Crew labor rounds to the nearest half hour at {formatCents(FIELD_RATE_CENTS, { whole: true })}/hr. {trip ? 'The trip minimum also applies to equipment delivery.' : 'Enter 0 for equipment only.'}</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="field-discount">Discount ($, optional)</Label>
              <Input id="field-discount" className="h-11" placeholder="0.00" inputMode="decimal" value={discount} onChange={e => setDiscount(e.target.value)} />
              {reduction === null && <p className="text-[13px] text-destructive">Enter a positive dollar amount.</p>}
              {!!reduction && <>
                <Label htmlFor="field-reason" className="block">Reason for discount (private)</Label>
                <Input id="field-reason" className="h-11" maxLength={500} value={reason} onChange={e => setReason(e.target.value)} />
              </>}
            </div>
            {price && (
              <div className="space-y-1 rounded-lg bg-muted p-3 text-sm tabular-nums" aria-live="polite">
                <p className="flex justify-between gap-2">Equipment <span>{formatCents(price.equipmentCents)}</span></p>
                <p className="flex justify-between gap-2">Labor · {price.billableMinutes} min <span>{formatCents(price.laborCents)}</span></p>
                {!!reduction && <p className="flex justify-between gap-2">Discount <span>−{formatCents(reduction)}</span></p>}
                {price.totalCents > 2_147_483_647 ? <p className="text-destructive">This total exceeds the order limit. Check quantities.</p> : price.totalCents > 0 ? <p className="flex justify-between gap-2 border-t pt-2 font-semibold">{parent ? 'Additional price' : 'Fixed price'} <span>{formatCents(price.totalCents)}</span></p> :
                  <p className="text-destructive">Enter a price above zero or log free work as a courtesy.</p>}
              </div>
            )}
            <div className="space-y-2">
              <p className="flex items-center gap-2 text-sm font-medium"><CalendarDays className="size-4" />Job schedule</p>
              <div className="text-[13px] text-muted-foreground">{calendar}</div>
              <Label className="block" htmlFor="field-schedule">Timing for the client</Label>
              <Input id="field-schedule" className="h-11" placeholder={trip ? 'Return Friday afternoon' : 'Today after approval'} maxLength={500} value={schedule} onChange={e => setSchedule(e.target.value)} />
              <p className="text-[13px] text-muted-foreground">Check <a href="/my-day" target="_blank" rel="noopener noreferrer" className="underline">crew availability</a> first. This does not book a visit.</p>
            </div>
          </>
        )}
        {step === 'review' && price && (
          <div className="space-y-4 rounded-lg border border-line p-4 text-[15px]">
            {parent && <p className="text-sm font-medium">Additional work for change order {parent.seq}</p>}
            <p className="whitespace-pre-wrap">{input.description}</p>
            {items.length > 0 && <ul className="divide-y">
              {items.map(item => <li className="py-2" key={item.product.id}>{item.quantity} × {item.product.name}</li>)}
            </ul>}
            <div><h3 className="text-sm font-medium text-muted-foreground">Timing</h3><p>{input.schedule}</p></div>
            <div className="border-t pt-4">
              <p className="text-sm text-muted-foreground">{parent ? 'Additional fixed price' : 'Fixed price'}</p>
              <p className="text-2xl font-semibold tabular-nums" data-testid="field-fixed-price">{formatCents(price.totalCents)}</p>
            </div>
          </div>
        )}
        {step === 'review' && <p className="text-[13px] text-muted-foreground">Nothing is sent yet. Share the order for signature before starting work.</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" className="min-h-11" disabled={saving} onClick={() => step === 'scope' ? onClose() : move(step === 'review' ? 'estimate' : 'scope')}>
            {step === 'scope' ? 'Cancel' : 'Back'}
          </Button>
          {step === 'scope' && !courtesy ? <Button className="min-h-11" disabled={!scopeComplete} onClick={() => move('estimate')}>Next</Button> :
            step === 'estimate' ? <Button className="min-h-11" disabled={!ready} onClick={() => move('review')}>Review price</Button> :
              <Button className="min-h-11" disabled={saving || !(courtesy ? scopeComplete : ready)} onClick={save}>
                {saving ? 'Saving…' : courtesy ? 'Log courtesy' : 'Create change order'}
              </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
