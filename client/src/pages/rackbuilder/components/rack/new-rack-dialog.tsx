import { useState, type FormEvent, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { validateRackInput, type NewRackInput } from '@/pages/rackbuilder/lib/rack/actions';
import { RACK_TYPE_LABEL, type RackType } from '@/pages/rackbuilder/lib/rack/types';
import { cn } from '@/lib/utils';

interface Props {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  populatedCount: number;
  onCreate: (i: NewRackInput) => void;
}

const TYPES: RackType[] = ['floor', 'wall', 'swing'];

export function NewRackDialog({ open, onOpenChange, populatedCount, onCreate }: Props) {
  const [name, setName] = useState('');
  const [height, setHeight] = useState('12');
  const [type, setType] = useState<RackType>('wall');
  const [depth, setDepth] = useState('18');
  const [confirm, setConfirm] = useState(false);
  const [touched, setTouched] = useState(false);

  const input: NewRackInput = { name, heightU: Number(height), type, depthIn: Number(depth) };
  const errors = validateRackInput(input);
  const valid = Object.keys(errors).length === 0;

  const reset = () => { setConfirm(false); setTouched(false); };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!valid) return;
    if (populatedCount > 0 && !confirm) { setConfirm(true); return; }
    onCreate(input);
    setName(''); reset();
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) reset(); }}>
      <DialogContent className="sm:max-w-[420px] bg-card">
        <DialogHeader>
          <DialogTitle className="text-[15px]">New rack</DialogTitle>
          <DialogDescription className="text-[12px]">One rack is edited at a time. The new rack replaces the current draft on this browser.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3" noValidate>
          <Field label="Rack name" err={touched ? errors.name : undefined}>
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Lakeview Residence, Equipment Room" className={inp(!!(touched && errors.name))} data-testid="input-new-name" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Height (4–48U)" err={touched ? errors.heightU : undefined}>
              <input type="number" inputMode="numeric" min={4} max={48} value={height} onChange={(e) => setHeight(e.target.value)} className={cn(inp(!!(touched && errors.heightU)), 'font-mono')} data-testid="input-new-height" />
            </Field>
            <Field label="Usable depth (in)" err={touched ? errors.depthIn : undefined}>
              <input type="number" inputMode="decimal" min={4} max={48} step={0.5} value={depth} onChange={(e) => setDepth(e.target.value)} className={cn(inp(!!(touched && errors.depthIn)), 'font-mono')} data-testid="input-new-depth" />
            </Field>
          </div>
          <Field label="Rack type">
            <div className="grid grid-cols-3 gap-1 p-1 rounded-md bg-muted">
              {TYPES.map((t) => (
                <button type="button" key={t} onClick={() => setType(t)} className={cn('h-7 rounded text-[12px] font-medium transition-colors', type === t ? 'bg-card shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground')} data-testid={`button-type-${t}`}>
                  {RACK_TYPE_LABEL[t]}
                </button>
              ))}
            </div>
          </Field>
          {confirm && (
            <div className="flex gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-[12px]" data-testid="text-confirm-replace">
              <AlertTriangle className="h-4 w-4 shrink-0 text-destructive" />
              <span>The current rack has <b>{populatedCount}</b> placed item{populatedCount === 1 ? '' : 's'}. Creating a new rack discards it. You can undo right after.</span>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={() => { onOpenChange(false); reset(); }} className="h-8 px-3 rounded-md border bg-card text-[12.5px] hover:bg-muted" data-testid="button-cancel-new">Cancel</button>
            <button type="submit" className={cn('h-8 px-3 rounded-md text-[12.5px] font-medium', confirm ? 'bg-destructive text-destructive-foreground' : 'bg-primary text-primary-foreground', 'hover:opacity-90')} data-testid="button-create-rack">
              {confirm ? 'Replace current rack' : 'Create rack'}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const inp = (bad: boolean) => cn('w-full h-8 px-2 rounded-md border bg-background text-[12.5px] outline-none focus:ring-2', bad ? 'border-destructive focus:ring-destructive/30' : 'border-input focus:ring-ring/40');

function Field({ label, err, children }: { label: string; err?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="flex justify-between mb-1 text-[11px] text-muted-foreground">{label}{err && <span className="text-destructive">{err}</span>}</span>
      {children}
    </label>
  );
}
