import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import {
  getGetDeviceQueryKey, getListDevicesQueryKey, useCreateDevice, useUpdateDevice,
  type Device, type DeviceInput,
} from '@/pages/rackbuilder/api';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';

const NUM_FIELDS = [
  ['depthIn', 'Depth (in)'], ['weightLb', 'Weight (lb)'], ['watts', 'Power draw (W)'], ['btuOverride', 'BTU/h override'],
  ['poeDrawW', 'PoE draw (W)'], ['poeBudgetW', 'PoE budget (W)'], ['networkPorts', 'Network ports'],
  ['powerCapacityW', 'Power capacity (W)'], ['outletCount', 'Outlets'], ['msrp', 'MSRP ($)'], ['dealerCost', 'Dealer cost ($)'],
] as const;
type NumKey = (typeof NUM_FIELDS)[number][0];
const INT_KEYS: NumKey[] = ['networkPorts', 'outletCount'];

interface FormState {
  manufacturer: string; model: string; category: string; ru: string; width: '' | 'full' | 'half';
  rackMountable: '' | 'yes' | 'no'; requiredRackKit: string; productUrl: string; notes: string; verified: boolean;
  aliases: string[]; nums: Record<NumKey, string>;
}

const s = (n: number | null | undefined) => (n == null ? '' : String(n));

function toState(d?: Partial<Device>): FormState {
  const nums = {} as Record<NumKey, string>;
  for (const [k] of NUM_FIELDS) nums[k] = s(d?.[k] as number | null | undefined);
  return {
    manufacturer: d?.manufacturer ?? '', model: d?.model ?? '', category: d?.category ?? '', ru: s(d?.ru),
    width: d?.width ?? '', rackMountable: d?.rackMountable == null ? '' : d.rackMountable ? 'yes' : 'no',
    requiredRackKit: d?.requiredRackKit ?? '', productUrl: d?.productUrl ?? '', notes: d?.notes ?? '',
    verified: !!d?.verified, aliases: d?.aliases ?? [], nums,
  };
}

interface Props {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  device?: Device | null;
  /** Prefill for create (e.g. from a device request). */
  seed?: Partial<Device>;
  categories: string[];
  manufacturers: string[];
  onSaved?: (d: Device) => void;
}

export function DeviceFormDialog({ open, onOpenChange, device, seed, categories, manufacturers, onSaved }: Props) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [f, setF] = useState<FormState>(() => toState(device ?? seed));
  const [alias, setAlias] = useState('');
  const [errs, setErrs] = useState<Record<string, string>>({});
  const create = useCreateDevice();
  const update = useUpdateDevice();
  const pending = create.isPending || update.isPending;

  useEffect(() => {
    if (open) { setF(toState(device ?? seed)); setAlias(''); setErrs({}); }
  }, [open, device, seed]);

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((x) => ({ ...x, [k]: v }));
  const setNum = (k: NumKey, v: string) => setF((x) => ({ ...x, nums: { ...x.nums, [k]: v } }));
  const addAlias = () => {
    const a = alias.trim();
    if (a && !f.aliases.includes(a)) set('aliases', [...f.aliases, a]);
    setAlias('');
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const er: Record<string, string> = {};
    if (!f.manufacturer.trim()) er.manufacturer = 'Required';
    if (!f.model.trim()) er.model = 'Required';
    if (!f.category.trim()) er.category = 'Required';
    let ru: number | null = null;
    if (f.ru.trim() !== '') {
      ru = Number(f.ru);
      if (!Number.isInteger(ru) || ru < 0) er.ru = 'Whole number, 0 or more';
    }
    const nums = {} as Record<NumKey, number | null>;
    for (const [k] of NUM_FIELDS) {
      const raw = f.nums[k].trim();
      if (raw === '') { nums[k] = null; continue; }
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0) er[k] = 'Must be 0 or more';
      else if (INT_KEYS.includes(k) && !Number.isInteger(n)) er[k] = 'Whole number';
      nums[k] = n;
    }
    if (f.productUrl.trim() && !/^https?:\/\//i.test(f.productUrl.trim())) er.productUrl = 'Start with http:// or https://';
    setErrs(er);
    if (Object.keys(er).length) return;

    const body: DeviceInput = {
      manufacturer: f.manufacturer.trim(), model: f.model.trim(), category: f.category.trim(), ru,
      width: f.width === '' ? null : f.width,
      ...nums,
      rackMountable: f.rackMountable === '' ? null : f.rackMountable === 'yes',
      requiredRackKit: f.requiredRackKit.trim() || null,
      productUrl: f.productUrl.trim() || null,
      notes: f.notes.trim() || null,
      verified: f.verified,
      aliases: f.aliases,
    };
    const done = (d: Device) => {
      qc.invalidateQueries({ queryKey: getListDevicesQueryKey() });
      qc.invalidateQueries({ queryKey: getGetDeviceQueryKey(d.id) });
      toast({ title: device ? 'Device updated' : 'Device added', description: `${d.manufacturer} ${d.model}` });
      onSaved?.(d);
      onOpenChange(false);
    };
    // ProTech OS (D-41): show the server's own message (e.g. "A device with this manufacturer and model is already in
    // the library.") rather than the "HTTP 409 Conflict: …" wrapper.
    const fail = (e: Error) => {
      const serverMessage = (e as { data?: { error?: unknown } | null }).data?.error;
      toast({ title: 'Not saved', description: typeof serverMessage === 'string' ? serverMessage : e.message, variant: 'destructive' });
    };
    if (device) update.mutate({ id: device.id, data: body as unknown as Record<string, unknown> }, { onSuccess: done, onError: fail });
    else create.mutate({ data: body }, { onSuccess: done, onError: fail });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[720px] max-h-[92dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{device ? 'Edit library device' : 'Add library device'}</DialogTitle>
          <DialogDescription>Leave a spec blank when it is not known. Blank stays unknown and is never treated as zero.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-5">
          <Group title="Identity">
            <F label="Manufacturer" err={errs.manufacturer}><input list="dl-mfr" value={f.manufacturer} onChange={(e) => set('manufacturer', e.target.value)} className={inp} data-testid="input-device-manufacturer" /></F>
            <F label="Model" err={errs.model}><input value={f.model} onChange={(e) => set('model', e.target.value)} className={inp} data-testid="input-device-model" /></F>
            <F label="Category" err={errs.category}><input list="dl-cat" value={f.category} onChange={(e) => set('category', e.target.value)} className={inp} data-testid="input-device-category" /></F>
            <datalist id="dl-mfr">{manufacturers.map((m) => <option key={m} value={m} />)}</datalist>
            <datalist id="dl-cat">{categories.map((m) => <option key={m} value={m} />)}</datalist>
            <F label="Aliases" wide>
              <div className="flex flex-wrap gap-1 rounded-md border border-input bg-card p-1 min-h-9">
                {f.aliases.map((a) => (
                  <span key={a} className="inline-flex items-center gap-1 h-6 pl-2 pr-1 rounded bg-muted text-[12px]">
                    {a}
                    <button type="button" onClick={() => set('aliases', f.aliases.filter((x) => x !== a))} aria-label={`Remove alias ${a}`} className="hover:text-destructive" data-testid={`button-remove-alias-${a}`}><X className="h-3 w-3" /></button>
                  </span>
                ))}
                <input
                  value={alias}
                  onChange={(e) => setAlias(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addAlias(); } }}
                  onBlur={addAlias}
                  placeholder={f.aliases.length ? '' : 'Type and press Enter'}
                  className="flex-1 min-w-[120px] h-6 bg-transparent text-[12.5px] outline-none px-1"
                  data-testid="input-device-alias"
                />
              </div>
            </F>
          </Group>

          <Group title="Mounting">
            <F label="Rack units (blank = unknown)" err={errs.ru}><input type="number" min={0} step={1} value={f.ru} onChange={(e) => set('ru', e.target.value)} className={`${inp} font-mono`} data-testid="input-device-ru" /></F>
            <F label="Width">
              <select value={f.width} onChange={(e) => set('width', e.target.value as FormState['width'])} className={inp} data-testid="select-device-width">
                <option value="">Unknown</option><option value="full">Full width</option><option value="half">Half width</option>
              </select>
            </F>
            <F label="Rack mountable">
              <select value={f.rackMountable} onChange={(e) => set('rackMountable', e.target.value as FormState['rackMountable'])} className={inp} data-testid="select-device-rackmountable">
                <option value="">Unknown</option><option value="yes">Yes</option><option value="no">No</option>
              </select>
            </F>
            <F label="Required rack kit"><input value={f.requiredRackKit} onChange={(e) => set('requiredRackKit', e.target.value)} className={inp} data-testid="input-device-rackkit" /></F>
          </Group>

          <Group title="Specs and pricing">
            {NUM_FIELDS.map(([k, label]) => (
              <F key={k} label={label} err={errs[k]}>
                <input type="number" min={0} step="any" value={f.nums[k]} onChange={(e) => setNum(k, e.target.value)} placeholder="Unknown" className={`${inp} font-mono`} data-testid={`input-device-${k}`} />
              </F>
            ))}
          </Group>

          <Group title="Reference">
            <F label="Product URL" err={errs.productUrl} wide><input value={f.productUrl} onChange={(e) => set('productUrl', e.target.value)} placeholder="https://" className={inp} data-testid="input-device-url" /></F>
            <F label="Notes" wide><textarea rows={3} value={f.notes} onChange={(e) => set('notes', e.target.value)} className={`${inp} h-auto py-2`} data-testid="input-device-notes" /></F>
            <label className="col-span-full flex items-center justify-between gap-4 rounded-md border bg-muted/40 px-3 py-2.5">
              <span>
                <span className="block text-[13px] font-medium">Verified specification</span>
                <span className="block text-[11.5px] text-muted-foreground">Only switch on after checking against the manufacturer sheet.</span>
              </span>
              <Switch checked={f.verified} onCheckedChange={(v) => set('verified', v)} data-testid="switch-device-verified" />
            </label>
          </Group>

          <div className="flex justify-end gap-2 sticky bottom-0 bg-background pt-2">
            <button type="button" onClick={() => onOpenChange(false)} className="h-9 px-3 rounded-md border text-[13px] hover:bg-muted" data-testid="button-device-cancel">Cancel</button>
            <button type="submit" disabled={pending} className="h-9 px-4 rounded-md bg-primary text-primary-foreground text-[13px] font-medium disabled:opacity-60" data-testid="button-device-save">
              {pending ? 'Saving' : device ? 'Save changes' : 'Add device'}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const inp = 'w-full h-9 px-2.5 rounded-md border border-input bg-card text-[13px] outline-none focus:ring-2 focus:ring-ring/40';

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset>
      <legend className="mb-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{title}</legend>
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-x-3 gap-y-2.5">{children}</div>
    </fieldset>
  );
}
function F({ label, err, wide, children }: { label: string; err?: string; wide?: boolean; children: ReactNode }) {
  return (
    <label className={wide ? 'block col-span-full' : 'block'}>
      <span className="block mb-1 text-[11.5px] text-muted-foreground">{label}</span>
      {children}
      {err && <span className="block mt-0.5 text-[11px] text-destructive">{err}</span>}
    </label>
  );
}
