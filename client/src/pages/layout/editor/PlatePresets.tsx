import { useMemo, useSyncExternalStore } from 'react';
import { BookmarkPlus, Star, Trash2 } from 'lucide-react';
import { z } from 'zod';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { Button } from '@/components/ui/button';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { TextActionDialog } from '@/components/ui/text-action-dialog';
import { useAuth } from '@/hooks/use-auth';
import { useToast } from '@/hooks/use-toast';
import { DEVICE_MAP } from '@shared/layout/devices';
import { defaultPlate, gangNames, plateSchema, type Plate } from '@shared/layout/plate';
import { IconPreview } from '../Prims';
import { newId } from '../api';
import { ed, useEditor } from './store';
import { GangFace } from './PlateFace';

const updated = 'layout-preset-change';
const schema = z.object({
  favorites: z.array(z.string().refine(type => Object.hasOwn(DEVICE_MAP, type))),
  presets: z.array(z.object({ id: z.string(), title: z.string(), plate: plateSchema })),
});
type Preferences = z.infer<typeof schema>;

function subscribe(change: () => void) {
  window.addEventListener(updated, change);
  window.addEventListener('storage', change);
  return () => {
    window.removeEventListener(updated, change);
    window.removeEventListener('storage', change);
  };
}

function usePreferences() {
  const { user } = useAuth();
  const { toast } = useToast();
  const key = 'layout-quick-devices-v1:' + user?.id;
  const raw = useSyncExternalStore(subscribe, () => {
    try { return localStorage.getItem(key); } catch { return null; }
  });
  const prefs = useMemo<Preferences>(() => {
    try { return schema.parse(JSON.parse(raw ?? 'null')); } catch { return { presets: [], favorites: [] }; }
  }, [raw]);
  function save(update: Partial<Preferences>) {
    try {
      localStorage.setItem(key, JSON.stringify({ ...prefs, ...update }));
      window.dispatchEvent(new Event(updated));
      return true;
    } catch {
      toast({ title: 'Could not save on this browser', variant: 'destructive' });
      return false;
    }
  }
  return { ...prefs, save };
}

// Shared presets contain the assembly only. Leave field notes and installation
// references on their original plan, and normalize IDs to deduplicate recents.
function template(plate: Plate): Plate {
  return { gangs: plate.gangs.map(({ notes: _notes, ...g }, index) => ({ ...g, id: 'g' + (index + 1) })) };
}

export function SavePlate({ plate }: { plate: Plate }) {
  const { presets, save } = usePreferences();
  const { toast } = useToast();
  return <TextActionDialog title="Save plate preset" minLength={1} label="Preset name"
    description="Reuse this assembly in this browser. Notes and project links stay on the original marker."
    submitLabel="Save preset" onConfirm={title => {
      if (save({ presets: [{ id: newId(), title: title.trim(), plate: template(plate) }, ...presets] })) toast({ title: 'Plate preset saved' });
    }}>
    <Button type="button" size="sm" inset="compact" variant="outline" data-testid="save-plate-preset"><BookmarkPlus/> Save preset</Button>
  </TextActionDialog>;
}

export function FavoriteDevice({ type }: { type: string }) {
  const { favorites, save } = usePreferences();
  const active = favorites.includes(type);
  return <Button type="button" size="sm" variant="ghost" iconOnly="always" tone={active ? 'brand' : 'muted'}
    aria-pressed={active} aria-label={`Favorite ${DEVICE_MAP[type].name}`} data-testid={'favorite-' + type}
    onClick={() => save({ favorites: active ? favorites.filter(t => t !== type) : [type, ...favorites] })}>
    <Star fill={active ? 'currentColor' : 'none'}/>
  </Button>;
}

export function QuickDevices({ onPicked }: { onPicked?: () => void }) {
  const { favorites, presets, save } = usePreferences();
  const floorId = useEditor(s => s.floorId);
  const tool = useEditor(s => s.tool);
  const devices = useEditor(s => s.doc?.devices);
  const recent = useMemo(() => {
    const seen = new Set([JSON.stringify(defaultPlate()), ...presets.map(p => JSON.stringify(p.plate))]);
    const result: { plate: Plate; title: string }[] = [];
    for (let i = (devices?.length ?? 0) - 1; i >= 0 && result.length < 3; i--) {
      const source = devices![i].plate;
      if (!source) continue;
      const plate = template(source), key = JSON.stringify(plate);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ plate, title: plate.gangs.map(g => [gangNames[g.kind], g.face === 'legacy' && 'Legacy', g.color, g.model].filter(Boolean).join(' ')).join(' + ') });
    }
    return result;
  }, [devices, presets]);

  function pick(type: string, title: string, plate?: Plate, quick = false) {
    const active = tool.kind === 'place' && tool.type === type && JSON.stringify(tool.plate) === JSON.stringify(plate);
    const choose = () => ed.setTool({ kind: 'place', type, plate });
    return <Button type="button" surface={quick ? 'tab-card' : 'index-row'} className={quick ? 'w-full justify-center gap-1' : undefined} disabled={!floorId} aria-pressed={active} title={title}
      draggable={!!floorId && !onPicked}
      onDragStart={e => { choose(); e.dataTransfer.setData('text/x-device-type', type); }}
      onClick={() => {
        if (active) ed.setTool({ kind: 'select' });
        else { choose(); onPicked?.(); }
      }}>
      {plate ? <svg viewBox="0 0 72 124" width="18" height="32" className="shrink-0" aria-hidden="true">
        <GangFace gang={plate.gangs[0]} />
      </svg> : <IconPreview def={DEVICE_MAP[type]} size={quick ? 18 : 22}/>}
      <span className="min-w-0 break-words">{title}</span>
    </Button>;
  }

  return <LayoutStack space="tight" data-testid="quick-devices">
    <div className="grid grid-cols-[1fr_1fr_1.16fr] gap-1">
      <div data-testid="quick-outlet">{pick('outlet', 'Outlet', defaultPlate(), true)}</div>
      <div data-testid="quick-lutron">{pick('outlet', 'Lutron', { gangs: [{ id: 'g1', kind: 'lutron_switch', face: 'decora' }] }, true)}</div>
      <div data-testid="quick-box">{pick('media_box', 'Wall box', undefined, true)}</div>
    </div>
    {!!favorites.length && <details open>
      <DisclosureSummary>Favorites</DisclosureSummary>
      {favorites.map(type => <div key={type}>{pick(type, DEVICE_MAP[type].name)}</div>)}
    </details>}
    {!!presets.length && <details open>
      <DisclosureSummary>Saved plates</DisclosureSummary>
      {presets.map(p => <LayoutRow key={p.id} wrap={false} space="tight">
        {pick('outlet', p.title, p.plate)}
        <Button type="button" size="sm" variant="ghost" tone="quiet-delete" iconOnly="always" aria-label={'Delete preset ' + p.title}
          onClick={() => save({ presets: presets.filter(v => v.id !== p.id) })}><Trash2/></Button>
      </LayoutRow>)}
    </details>}
    {!!recent.length && <details>
      <DisclosureSummary>Recent plates</DisclosureSummary>
      {recent.map(({ title, plate }, i) => <div key={i}>{pick('outlet', title, plate)}</div>)}
    </details>}
  </LayoutStack>;
}
