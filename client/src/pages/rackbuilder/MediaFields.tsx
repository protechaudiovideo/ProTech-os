import type { ComponentProps } from 'react';
import { Input } from '@/components/ui/input';
import { ChoiceField } from '@/components/ui/choice-field';
import { fieldLabelClass } from '@/components/ui/kit-styles';
import { Textarea } from '@/components/ui/textarea';
import { titleCase } from './mediaBoxData';

type FieldProps = { label: string; value?: string; onChange: (v: string) => void; disabled?: boolean; max?: number; placeholder?: string };

export function MediaText({ label, value, onChange, max = 500, ...props }: FieldProps) {
  return <label className={fieldLabelClass}>{label}
    <Input {...props} value={value ?? ''} maxLength={max} onChange={e => onChange(e.target.value)} />
  </label>;
}

export function NotesField({ label, value, onChange, max = 4000, ...props }: FieldProps) {
  return <label className={fieldLabelClass}>{label}
    <Textarea {...props} rows={2} maxLength={max} value={value ?? ''} onChange={e => onChange(e.target.value)} />
  </label>;
}

type NumberProps = { label: string; value?: number; onChange: (v?: number) => void; disabled?: boolean; low?: number; max?: number; integer?: boolean };
export function NumberField({ label, value, onChange, low = 0, max = 1000, integer, disabled }: NumberProps) {
  return <label className={fieldLabelClass}>{label}
    <Input type="number" inputMode="decimal" min={low} max={max} step={integer ? 1 : 'any'} disabled={disabled} placeholder="—"
      value={value ?? ''} onChange={e => onChange(e.target.value === '' ? undefined : e.target.valueAsNumber)} />
  </label>;
}

type ChoiceProps<T extends string> = Pick<ComponentProps<typeof ChoiceField>, 'disabled'> &
  { label: string; value?: T; choices: readonly T[]; onChange: (v: T) => void; empty?: string };
export function EnumField<T extends string>({ label, value, choices, onChange, empty, disabled }: ChoiceProps<T>) {
  return <label className={fieldLabelClass}>{label}
    <ChoiceField value={value ?? ''} disabled={disabled} onChange={e => onChange(e.target.value as T)}>
      {empty && <option value="">{empty}</option>}
      {choices.map(k => <option value={k} key={k}>{titleCase(k)}</option>)}
    </ChoiceField>
  </label>;
}
