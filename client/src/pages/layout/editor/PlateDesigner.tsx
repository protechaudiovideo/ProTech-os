import { useId, useState } from 'react';
import { ArrowLeft, ArrowRight, CopyPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ChoiceField } from '@/components/ui/choice-field';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { Textarea } from '@/components/ui/textarea';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { defaultPlate, faceNames, gangDetails, gangLabel, gangNames, MAX_GANGS, type Gang } from '@shared/layout/plate';
import type { Device } from '@shared/layout/types';
import { newId } from '../api';
import { ed } from './store';
import { PlateFace } from './PlateFace';
import { SavePlate } from './PlatePresets';

export { QuickDevices, FavoriteDevice } from './PlatePresets';

export function PlateDesigner({ device, readOnly }: { device: Device; readOnly: boolean }) {
  const plate = device.plate ?? defaultPlate();
  const { gangs } = plate;
  const [position, setPosition] = useState(0);
  const [reduceTo, setReduceTo] = useState<number>();
  const selected = Math.min(position, gangs.length - 1);
  const current = gangs[selected];
  const uid = useId();
  const removed = reduceTo ? gangs.slice(reduceTo) : [];
  const removedLinks = device.equipment?.filter(link => removed.some(g => g.id === link.gangId)) ?? [];

  function update(next: Gang[], snapshot = true) {
    ed.updateDevices([device.id], d => {
      d.plate = { gangs: next };
      if (next.length < gangs.length && d.equipment) {
        const links = d.equipment.filter(link => !link.gangId || next.some(g => g.id === link.gangId));
        if (links.length) d.equipment = links;
        else delete d.equipment;
      }
    }, snapshot);
  }

  function change(props: Partial<Gang>, snapshot = true) {
    update(gangs.map(g => g.id === current.id ? { ...g, ...props } : g), snapshot);
  }

  function count(next: number) {
    if (next < gangs.length) { setReduceTo(next); return; }
    const more: Gang[] = Array.from({ length: next - gangs.length }, () => ({ id: newId(), kind: 'blank', face: 'decora' }));
    update([...gangs, ...more]);
    setPosition(gangs.length);
  }

  function move(direction: number) {
    const to = selected + direction;
    const next = [...gangs];
    [next[selected], next[to]] = [next[to], next[selected]];
    update(next);
    setPosition(to);
  }

  function field(key: 'amps'|'gauge'|'model'|'style'|'color', title: string, max: number) {
    return <FieldStack>
      <Label htmlFor={uid+key}>{title}</Label>
      <Input id={uid+key} value={current[key] ?? ''} maxLength={max} density="compact"
        onFocus={() => ed.snapshot()} onChange={e => change({ [key]: e.target.value }, false)}
        data-testid={'gang-' + key} />
    </FieldStack>;
  }

  return <LayoutStack space="related" className="border-b border-line pb-3 mb-3" data-testid="plate-designer">
    <LayoutRow wrap={false} className="justify-between">
      <Label htmlFor={uid+'count'}>Wall plate</Label>
      {readOnly ? <span className="text-small">{gangs.length} {gangs.length === 1 ? 'gang' : 'gangs'}</span> :
        <ChoiceField id={uid+'count'} density="compact" className="w-auto" aria-label="Gang count" data-testid="plate-count"
          value={gangs.length} onChange={e => count(Number(e.target.value))}>
          {Array.from({ length: MAX_GANGS }, (_,i) => <option key={i} value={i+1}>{i+1} {i ? 'gangs' : 'gang'}</option>)}
        </ChoiceField>}
    </LayoutRow>
    <PlateFace plate={plate} selected={selected} onSelect={setPosition}/>
    <LayoutRow className="justify-between" space="tight">
      <Label htmlFor={uid+'kind'}>Gang {selected+1} of {gangs.length}</Label>
      {!readOnly && gangs.length > 1 && <LayoutRow space="tight">
        <Button size="sm" iconOnly="always" variant="outline" aria-label="Move gang left" disabled={!selected} onClick={() => move(-1)}><ArrowLeft/></Button>
        <Button size="sm" iconOnly="always" variant="outline" aria-label="Move gang right" disabled={selected === gangs.length-1} onClick={() => move(1)}><ArrowRight/></Button>
      </LayoutRow>}
    </LayoutRow>
    {readOnly ? <div className="text-small break-words">
      <p className="font-semibold">{gangLabel(current)}</p>
      <p>{gangDetails(current)}</p>
      <p className="whitespace-pre-wrap">{current.notes}</p>
    </div> : <>
      <ChoiceField id={uid+'kind'} aria-label="Gang device" density="compact" data-testid="gang-kind" value={current.kind}
        onChange={e => change({ kind: e.target.value as Gang['kind'] })}>
        {Object.entries(gangNames).map(([value,name]) => <option key={value} value={value}>{name}</option>)}
      </ChoiceField>
      <div className="grid grid-cols-2 gap-2">
        {current.kind !== 'blank' && <FieldStack>
          <Label htmlFor={uid+'face'}>Face</Label>
          <ChoiceField id={uid+'face'} density="compact" data-testid="gang-face" value={current.face}
            onChange={e => change({ face: e.target.value as Gang['face'] })}>
            {Object.entries(faceNames).map(([value,name]) => <option key={value} value={value}>{name}</option>)}
          </ChoiceField>
        </FieldStack>}
        {field('color', 'Color', 40)}
        {current.kind !== 'blank' && <>{field('amps', 'Amps', 20)}{field('gauge', 'Wire (AWG)', 20)}</>}
        {field('style', 'Style', 50)}
        {field('model', 'Model', 80)}
      </div>
      <FieldStack>
        <Label htmlFor={uid+'notes'}>Gang notes</Label>
        <Textarea id={uid+'notes'} rows={2} maxLength={320} value={current.notes ?? ''} data-testid="gang-notes"
          onFocus={() => ed.snapshot()} onChange={e => change({ notes: e.target.value }, false)}/>
      </FieldStack>
      <LayoutRow space="tight">
        <SavePlate plate={plate}/>
        <Button size="sm" variant="secondary" inset="compact" data-testid="repeat-plate"
          onClick={() => { ed.clearSel(); ed.setTool({ kind: 'place', type: 'outlet', plate }); window.dispatchEvent(new Event('layout-place-plate')); }}>
          <CopyPlus/> Place more
        </Button>
      </LayoutRow>
      <AlertDialog open={!!reduceTo} onOpenChange={open => { if (!open) setReduceTo(undefined); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removed.length} {removed.length === 1 ? 'gang' : 'gangs'}?</AlertDialogTitle>
            <AlertDialogDescription>
              {removed.map((g,i) => 'Gang ' + (i+1+(reduceTo ?? 0)) + ' (' + gangNames[g.kind] + ')').join(', ')} will be removed with all saved details.
              {!!removedLinks.length && ' The equipment links for these positions will also be removed.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep plate</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (reduceTo) { update(gangs.slice(0, reduceTo)); setPosition(Math.min(selected, reduceTo-1)); } }}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>}
  </LayoutStack>;
}
