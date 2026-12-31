import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { SearchField } from '@/components/ui/search-field';
import { cables } from '@shared/conduit/profiles';
import { runSchema, type Run } from '@shared/conduit/engine';

type Line = Run['cables'][number];
const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export function CablePicker({ onClose, onPick, current }: {
  onClose: () => void; onPick: (line: Line) => void; current?: Line;
}) {
  const [search, setSearch] = useState('');
  const [custom, setCustom] = useState(current?.id === 'custom');
  const [name, setName] = useState(current?.label ?? '');
  const [diameter, setDiameter] = useState(String(current?.customOdMm ?? ''));
  const [count, setCount] = useState(String(current?.qty ?? 1));
  const visible = cables.filter(c => [c.name, ...c.aliases ?? [], ...c.skus ?? []].some(t => normalize(t).includes(normalize(search))));
  const qty = Number(count);
  const valid = Number.isInteger(qty) && qty >= 1 && qty <= 10000;
  const customLine = { id: 'custom', qty, label: name.trim() || undefined, customOdMm: Number(diameter) };
  const validCustom = runSchema.shape.cables.safeParse([customLine]).success;
  const choose = (line: Line) => {
    onPick({ ...line, deviceId: current?.deviceId, deviceName: current?.deviceName });
    onClose();
  };

  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent closeFirst inset="compact" className="flex flex-col gap-3" data-testid="conduit-library">
      <DialogHeader>
        <DialogTitle>{current ? 'Change cable' : 'Add cable'}</DialogTitle>
        <DialogDescription>Set the quantity, then choose the cable.</DialogDescription>
      </DialogHeader>
      <LayoutRow wrap={false}>
        <Label className="shrink-0" htmlFor="cable-count">Quantity</Label>
        <Input id="cable-count" className="max-w-20 flex-1" value={count} inputMode="numeric" onChange={e => setCount(e.target.value)} />
        <Button variant="link" size="inline" className="ml-auto shrink-0" onClick={() => setCustom(!custom)}>{custom ? 'Use library' : <>Custom<span className="hidden sm:inline">diameter</span></>}</Button>
      </LayoutRow>
      {!valid && <p className="text-danger text-small">Enter 1 to 10,000 whole cables.</p>}
      {custom ? <LayoutStack>
        <FieldStack><Label htmlFor="custom-name">Cable name</Label>
          <Input id="custom-name" placeholder="Optional" maxLength={100} value={name} onChange={e => setName(e.target.value)} />
        </FieldStack>
        <FieldStack><Label htmlFor="custom-od">Outside diameter (mm)</Label>
          <Input id="custom-od" inputMode="decimal" value={diameter} onChange={e => setDiameter(e.target.value)} />
          {!!diameter && valid && !validCustom && <p className="text-danger text-small">Enter 0.01 to 1,000 mm with up to six decimals.</p>}
        </FieldStack>
        <DialogFooter layout="compact">
          <Button disabled={!validCustom} onClick={() => choose(customLine)}>{current ? 'Update cable' : 'Add cable'}</Button>
        </DialogFooter>
      </LayoutStack> : <>
        <SearchField label="Search cables" value={search} onChange={e => setSearch(e.target.value)} placeholder="Cat6, 14/4, shade wire or SKU" />
        <div className="min-h-0 overflow-y-auto divide-y divide-line" data-testid="cable-options">
          {visible.map(c => <div key={c.id} className="py-2">
            <Button size="inline" variant="link" className="w-full justify-between text-left" data-testid={'pick-' + c.id}
              disabled={!valid} onClick={() => choose({ id: c.id, qty })}>
              <span className="min-w-0">
                {c.name}
                <span className="block text-small text-ink-muted font-normal">{c.odMm} mm · {c.source}</span>
              </span>
              <ChevronRight />
            </Button>
          </div>)}
          {!visible.length && <p className="text-body text-ink-muted">No matches. Use a custom diameter above.</p>}
        </div>
      </>}
    </DialogContent>
  </Dialog>;
}
