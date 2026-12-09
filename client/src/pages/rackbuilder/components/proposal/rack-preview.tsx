import type { DeviceSnapshot, RackDoc as ApiRackDoc } from '@/pages/rackbuilder/api';
import { DeviceFace } from '@/pages/rackbuilder/components/rack/device-face';
import { getModel, snapModel } from '@/pages/rackbuilder/lib/rack/library';
import { uLabel } from '@/pages/rackbuilder/lib/rack/placement';

/** Read-only elevation of a planned rack, using the same device faces as the editor (accepted artwork included). */
export function RackPreview({ doc, uPx = 22, snapshots }: { doc: ApiRackDoc; uPx?: number; snapshots?: DeviceSnapshot[] }) {
  // Saved versions resolve from their own pinned snapshots (dimensions and accepted artwork) first.
  const own = new Map((snapshots ?? []).filter((x) => !x.missing).map((x) => [x.id, x.archived ? snapModel(x) : { ...snapModel(x), source: 'db' as const }]));
  const H = doc.rack.heightU;
  return (
    <div className="rounded-md bg-[hsl(var(--rack-frame))] p-2 shadow-md w-full max-w-[460px]" aria-label={`${doc.rack.name} preview, ${H}U`} data-testid="preview-rack">
      <div className="flex">
        <div className="w-7 shrink-0 relative" style={{ height: H * uPx }}>
          {Array.from({ length: H }, (_, i) => (
            <span key={i} className="absolute right-1 font-mono text-[9.5px] tnum text-[hsl(var(--ulabel))]" style={{ top: i * uPx + uPx / 2 - 6 }}>{H - i}</span>
          ))}
        </div>
        <div className="relative flex-1 bg-[hsl(var(--mount))] rounded-[2px]" style={{ height: H * uPx }}>
          {Array.from({ length: H }, (_, i) => <div key={i} className="absolute inset-x-0 border-t border-white/[.04]" style={{ top: i * uPx }} />)}
          {doc.devices.map((d) => {
            const m = own.get(d.modelId) ?? getModel(d.modelId);
            if (!m) return null;
            const ru = Math.max(1, m.ru);
            const top = (H - (d.uBottom + ru - 1)) * uPx;
            return (
              <div key={d.id} className="absolute inset-x-[2px]" style={{ top: top + 1, height: ru * uPx - 2 }}>
                <DeviceFace model={m} name={d.name} heightPx={ru * uPx - 2} uText={uLabel(d.uBottom, d.uBottom + ru - 1)} />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
