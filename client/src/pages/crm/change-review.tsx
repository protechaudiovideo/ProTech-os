import { CHANGE_EXCEPTIONS, type ChangeReview } from '@shared/field-change';
import { FieldStack } from '@/components/ui/field-stack';
import { nativeSelectClass } from '@/components/ui/kit-styles';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';

export type ReviewDraft = Omit<ChangeReview, 'ourMistake'> & { ourMistake: boolean | null };
export const emptyReview: ReviewDraft = { requestedBy: '', ourMistake: null, exception: 'standard' };
export function reviewComplete(value: ReviewDraft): value is ChangeReview {
  return !!value.requestedBy.trim() && value.ourMistake !== null;
}

export function ReviewFields({ value, set, prefix, correction }: {
  value: ReviewDraft; set: (next: ReviewDraft) => void; prefix: string; correction?: boolean;
}) {
  return <div className="space-y-3">
    <FieldStack>
      <Label htmlFor={prefix + '-requested-by'}>Who requested this?</Label>
      <Input id={prefix + '-requested-by'} maxLength={120} value={value.requestedBy}
        onChange={event => set({ ...value, requestedBy: event.target.value })} />
    </FieldStack>
    <fieldset>
      <legend className="text-sm font-medium">Was this our mistake?</legend>
      <RadioGroup className="flex flex-wrap gap-x-6" aria-label="Was this our mistake?"
        value={value.ourMistake == null ? '' : String(value.ourMistake)} onValueChange={v => set({ ...value, ourMistake: v === 'true' })}>
        <Label className="flex min-h-8 items-center gap-2"><RadioGroupItem value="false" disabled={correction} />No</Label>
        <Label className="flex min-h-8 items-center gap-2"><RadioGroupItem value="true" />Yes, our mistake</Label>
      </RadioGroup>
    </fieldset>
    <FieldStack>
      <Label htmlFor={prefix + '-exception'}>Scope and pricing</Label>
      <select id={prefix + '-exception'} className={nativeSelectClass + ' w-full'} value={value.exception}
        onChange={event => set({ ...value, exception: event.target.value as ChangeReview['exception'] })}>
        {Object.entries(CHANGE_EXCEPTIONS).map(([id,name]) => <option key={id} value={id}>{name}</option>)}
      </select>
    </FieldStack>
  </div>;
}

export function ReviewSummary({ review }: { review: ChangeReview }) {
  return <p className="text-[13px] text-muted-foreground [overflow-wrap:anywhere]">
    Requested by {review.requestedBy} · {review.ourMistake ? 'Our mistake' : 'No ProTech error'} · {CHANGE_EXCEPTIONS[review.exception]}
  </p>;
}
