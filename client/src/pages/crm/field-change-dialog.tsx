import { useRef, useState, type ReactNode } from 'react';
import { CalendarDays } from 'lucide-react';
import { ReviewFields, emptyReview, reviewComplete, type ReviewDraft } from './change-review';
import { CHANGE_ORDER_TECH_CAP, CHANGE_ORDER_TECH_RATE_CENTS, billedTechnicians, changeOrderTechnicians, fieldPrice, needsOwnerReview, type ChangeReview, type FieldChangeInput } from '@shared/field-change';
import { formatCents, parseUsdToCents } from '@shared/proposals/money';
import { FieldStack } from '@/components/ui/field-stack';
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
  correction: 'Our mistake',
  courtesy: 'Courtesy',
  extension: 'Additional work',
};

type Step = 'scope' | 'estimate' | 'review';
type Saved = { coId: string | null; seq: number | null; totalCents: number; status: string };
type Parent = { id: string; seq: number };
type Props = {
  jobId: string;
  parent?: Parent;
  source?: { id: string; description: string; review?: ChangeReview | null };
  revision?: { id: string; seq: number; input: FieldChangeInput; items: Selection[] };
  calendar: ReactNode;
  onClose: () => void;
  onSaved: () => void;
};

export function technicianCount(value: string) {
  return /^\d+$/.test(value) ? changeOrderTechnicians.safeParse(Number(value)).data : undefined;
}

function parseDiscount(value: string) {
  try {
    const amount = parseUsdToCents(value) ?? 0;
    return amount >= 0 && amount <= 100_000_000 ? amount : null;
  }
  catch { return null; }
}

export function FieldChangeDialog({ jobId, parent, source, revision, calendar, onClose, onSaved }: Props) {
  const { toast } = useToast();
  const [requestId] = useState(() => crypto.randomUUID());
  const [step, setStep] = useState<Step>('scope');
  const previous = revision?.input;
  const [review, setReview] = useState<ReviewDraft>(previous?.review ?? source?.review ?? emptyReview);
  const [kind, setKind] = useState<FieldChangeInput['kind']>(previous?.kind ?? (parent ? 'extension' : 'addition'));
  const [description, setDescription] = useState(previous?.description ?? '');
  const [items, setItems] = useState<Selection[]>(revision?.items ?? []);
  const [minutes, setMinutes] = useState(String(previous?.minutes ?? 30));
  // Reconfirm the actual crew for every quote, including revisions.
  const [techs, setTechs] = useState('');
  const [trip, setTrip] = useState(previous?.separateTrip ?? false);
  const [discount, setDiscount] = useState(previous?.discountCents ? String(previous.discountCents / 100) : '');
  const [reason, setReason] = useState(previous?.reason ?? '');
  const [schedule, setSchedule] = useState(previous?.schedule ?? '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const content = useRef<HTMLDivElement>(null);

  const courtesy = kind === 'courtesy';
  const reduction = parseDiscount(discount);
  const validTime = /^\d+$/.test(minutes) && Number(minutes) <= 60000;
  const needsTechs = trip || Number(minutes) > 0;
  const technicians = needsTechs ? technicianCount(techs) : undefined;
  const scopeComplete = !!description.trim() && items.every(validItem) && reviewComplete(review);
  const input: FieldChangeInput = {
    requestId, kind, description: description.trim(),
    review: { ...review, ourMistake: review.ourMistake === true },
    ...(source && { sourceItemId: source.id, sourceDescription: source.description }),
    ...(revision && { revisionOf: revision.id, sourceItemId: previous?.sourceItemId, sourceDescription: previous?.sourceDescription, parentId: previous?.parentId }),
    items: items.map(({ product, quantity }) => ({
      productId: product.id, quantity: Number(quantity), unitPriceCents: product.priceCents,
    })),
    minutes: Number(minutes),
    ...(technicians && { technicians }),
    separateTrip: trip,
    schedule: courtesy ? '' : schedule.trim(),
    discountCents: courtesy ? 0 : reduction ?? 0,
    reason: courtesy || reduction ? reason.trim() : '',
    ...(parent && { parentId: parent.id }),
  };
  const ownerReview = needsOwnerReview(input,source?.review) || !!revision;
  const price = scopeComplete && validTime && (!needsTechs || technicians) && (courtesy || reduction !== null) ? fieldPrice({ ...input, kind: courtesy ? 'addition' : kind }) : null;
  const ready = price && price.totalCents > 0 && price.totalCents <= 2_147_483_647 && (courtesy || !!input.schedule) && (!(courtesy || input.discountCents) || !!input.reason);

  function move(next: Step) {
    setStep(next);
    setError('');
    content.current?.scrollTo(0, 0);
    content.current?.focus();
  }

  async function save() {
    if (saving || !ready) return;
    setSaving(true);
    setError('');
    try {
      const saved = await post<Saved>(`/api/lifecycle/jobs/${jobId}/field-change`, input);
      toast(saved.status === 'ready' ? { title: 'Waiting for Ben’s decision', description: 'Nothing was sent to the client. Keep the extra work on hold.' } : saved.coId ? {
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
      <DialogContent viewport="small" className="overflow-y-auto" ref={content} onOpenAutoFocus={event => { event.preventDefault(); content.current?.focus(); }}
        onInteractOutside={event => event.preventDefault()} data-testid="dialog-field-change">
        <DialogHeader className="pr-6">
          <DialogTitle>{step === 'scope' ? revision ? `Revise change order ${revision.seq}` : parent ? `Extend change order ${parent.seq}` : 'New field change' : step === 'estimate' ? 'Price and timing' : ownerReview ? 'Review for Ben' : 'Client review'}</DialogTitle>
          <DialogDescription>
            {step === 'scope' ? parent ? 'Pause work until the client signs for the extra scope.' : 'What changed on site?' :
              step === 'estimate' ? courtesy ? 'Record the time and equipment even if we absorb the cost.' : 'Internal estimate. The client sees one fixed price.' : ownerReview ? courtesy ? 'Ben decides whether to record this as no charge.' : 'Ben reviews the price. Work stays on hold until the client signs.' : 'Check the scope, timing and price before creating the order.'}
          </DialogDescription>
        </DialogHeader>
        {step === 'scope' && (
          <>
            {source && <p className="rounded-md bg-muted p-3 text-sm [overflow-wrap:anywhere]">From the office draft · {source.description}</p>}
            {!parent && !previous?.parentId && (
              <RadioGroup value={kind} onValueChange={value => {
                setKind(value as FieldChangeInput['kind']);
                if (value === 'correction') setReview({ ...review, ourMistake: true });
              }} aria-label="Reason for change" className="gap-0 divide-y">
                {(['addition', 'missed', 'correction', 'courtesy'] as const).map(value => (
                  <Label key={value} className="flex min-h-9 items-center gap-3">
                    <RadioGroupItem value={value} />{fieldKinds[value]}
                    {value === 'courtesy' && <span className="ml-auto text-[13px] font-normal text-muted-foreground">No charge</span>}
                  </Label>
                ))}
              </RadioGroup>
            )}
            <ReviewFields prefix="field" value={review} set={setReview} correction={kind === 'correction'} />
            <FieldStack>
              <Label htmlFor="field-description">{courtesy ? 'Private job note' : 'Scope for the client'}</Label>
              <Textarea id="field-description" maxLength={1500} value={description} onChange={e => setDescription(e.target.value)}
                placeholder={courtesy ? 'Rebooted the router' : 'Mount and connect the patio TV.'} />
              <p className="text-[13px] text-muted-foreground">
                {courtesy ? 'A proposed courtesy needs Ben’s decision. It stays private.' : kind === 'addition' ? 'Use standard equipment for client requests.' : parent ? 'Include only the additional work and equipment.' : 'Choose suitable equipment. Request any discount on the next screen.'}
              </p>
            </FieldStack>
            <FieldEquipment jobId={jobId} items={items} onChange={setItems} />
          </>
        )}
        {step === 'estimate' && (
          <>
            <div className="space-y-1">
              <div className="grid grid-cols-2 gap-3">
                <FieldStack>
                  <Label htmlFor="field-techs">Technicians</Label>
                  <Input id="field-techs" inputMode="numeric" required={needsTechs} disabled={!needsTechs}
                    placeholder={needsTechs ? '1–20' : 'None'} value={needsTechs ? techs : ''} onChange={e => setTechs(e.target.value)} />
                </FieldStack>
                <FieldStack>
                  <Label htmlFor="field-minutes">{parent ? 'Extra min each' : 'Minutes each'}</Label>
                  <Input id="field-minutes" inputMode="numeric" value={minutes} onChange={e => setMinutes(e.target.value)} />
                </FieldStack>
              </div>
              {needsTechs && techs && !technicians && <p className="text-small text-destructive">Enter 1 to 20 technicians.</p>}
              {!validTime && <p className="text-small text-destructive">Enter 0 to 60,000 whole minutes.</p>}
              <Label className="flex min-h-9 items-center gap-2">
                <Checkbox checked={trip} onCheckedChange={v => { setTrip(v === true); setSchedule(''); }} /> Separate trip
                <span className="ml-auto text-[13px] font-normal text-muted-foreground">{trip ? '1 hr minimum' : '30 min on site'}</span>
              </Label>
              <p className="text-small text-muted-foreground">
                {formatCents(CHANGE_ORDER_TECH_RATE_CENTS, { whole: true })}/hr per tech, up to {CHANGE_ORDER_TECH_CAP} billed. Time rounds to the nearest half hour. {trip ? 'Trip minimum includes deliveries.' : 'Enter 0 min for equipment only.'}
              </p>
            </div>
            <div className="space-y-2">
              {!courtesy && <FieldStack>
                <Label htmlFor="field-discount">Proposed discount ($, optional)</Label>
                <Input id="field-discount" placeholder="0.00" inputMode="decimal" value={discount} onChange={e => setDiscount(e.target.value)} />
                {reduction === null && <p className="text-[13px] text-destructive">Enter a positive dollar amount.</p>}
              </FieldStack>}
              {(courtesy || !!reduction) && <FieldStack>
                <Label htmlFor="field-reason" className="block">{courtesy ? 'Reason for courtesy (private)' : 'Reason for discount (private)'}</Label>
                <Input id="field-reason" maxLength={500} value={reason} onChange={e => setReason(e.target.value)} />
              </FieldStack>}
            </div>
            {price && (
              <div className="space-y-1 rounded-lg bg-muted p-3 text-sm tabular-nums" aria-live="polite">
                <p className="flex justify-between gap-2">Equipment <span>{formatCents(price.equipmentCents)}</span></p>
                <p className="flex justify-between gap-2">Labor · {technicians && `${billedTechnicians(technicians)} × `}{price.billableMinutes} min <span>{formatCents(price.laborCents)}</span></p>
                {!courtesy && !!reduction && <p className="flex justify-between gap-2">Discount <span>−{formatCents(reduction)}</span></p>}
                {price.totalCents > 2_147_483_647 ? <p className="text-destructive">This total exceeds the order limit. Check quantities.</p> : price.totalCents > 0 ? <p className="flex justify-between gap-2 border-t pt-2 font-semibold">{courtesy ? 'Proposed write-off' : parent ? 'Additional price' : 'Fixed price'} <span>{formatCents(price.totalCents)}</span></p> :
                  <p className="text-destructive">Enter a price above zero or log free work as a courtesy.</p>}
              </div>
            )}
            {ownerReview && <p className="text-sm text-warn">Ben reviews all discounts, courtesies and exceptions.</p>}
            {!courtesy && <div className="space-y-2">
              <p className="flex items-center gap-2 text-sm font-medium"><CalendarDays className="size-4" />Job schedule</p>
              <div className="text-[13px] text-muted-foreground">{calendar}</div>
              <FieldStack>
                <Label className="block" htmlFor="field-schedule">Timing for the client</Label>
                <Input id="field-schedule" placeholder={trip ? 'Return Friday afternoon' : 'Today after approval'} maxLength={500} value={schedule} onChange={e => setSchedule(e.target.value)} />
                <p className="text-[13px] text-muted-foreground">Check <a href="/my-day" target="_blank" rel="noopener noreferrer" className="underline">crew availability</a> first. This does not book a visit.</p>
              </FieldStack>
            </div>}
          </>
        )}
        {step === 'review' && price && (
          <div className="space-y-4 rounded-lg border border-line p-4 text-[15px]">
            {parent && <p className="text-sm font-medium">Additional work for change order {parent.seq}</p>}
            <p className="whitespace-pre-wrap">{input.description}</p>
            {items.length > 0 && <ul className="divide-y">
              {items.map(item => <li className="py-2" key={item.product.id}>{item.quantity} × {item.product.name}</li>)}
            </ul>}
            {!courtesy && <div><h3 className="text-sm font-medium text-muted-foreground">Timing</h3><p>{input.schedule}</p></div>}
            <div className="border-t pt-4">
              <p className="text-sm text-muted-foreground">{courtesy ? 'Proposed write-off' : parent ? 'Additional fixed price' : 'Fixed price'}</p>
              <p className="text-2xl font-semibold tabular-nums" data-testid="field-fixed-price">{formatCents(price.totalCents)}</p>
            </div>
          </div>
        )}
        {step === 'review' && <p className="text-[13px] text-muted-foreground">{ownerReview ? 'Only Ben receives this request. No client message, invoice or work authorization.' : 'Nothing is sent yet. Share the order for signature before starting work.'}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={() => step === 'scope' ? onClose() : move(step === 'review' ? 'estimate' : 'scope')}>
            {step === 'scope' ? 'Cancel' : 'Back'}
          </Button>
          {step === 'scope' ? <Button disabled={!scopeComplete} onClick={() => move('estimate')}>Next</Button> :
            step === 'estimate' ? <Button disabled={!ready} onClick={() => move('review')}>Review price</Button> :
              <Button disabled={saving || !ready} onClick={save}>
                {saving ? 'Saving…' : ownerReview ? 'Ask Ben to review' : 'Create change order'}
              </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
