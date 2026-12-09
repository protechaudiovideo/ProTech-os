import type { ReactNode } from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { Device, DeviceSnapshot, RackDoc } from '@/pages/rackbuilder/api';
import { RackPreview } from '@/pages/rackbuilder/components/proposal/rack-preview';
import { diffCount, type LayoutPreview } from '@/pages/rackbuilder/lib/standards-api';

export function Stat({ label, value, testId }: { label: string; value: ReactNode; testId?: string }) {
  return (
    <div className="rounded-lg bg-muted/60 px-3 py-2">
      <div className="text-[10.5px] uppercase tracking-[0.1em] text-muted-foreground font-semibold">{label}</div>
      <div className="font-mono tnum text-[15px] mt-0.5" data-testid={testId}>{value}</div>
    </div>
  );
}

/** Review block: the server-validated proposal, what changed and why, and what could not be placed. */
export function PreviewReview({ preview, before, beforeSnapshots, devices }: { preview: LayoutPreview; before?: RackDoc; beforeSnapshots?: DeviceSnapshot[]; devices?: Device[] }) {
  const c = diffCount(preview.diff);
  const s = preview.standards;
  const name = (id: string) => { const d = devices?.find((x) => x.id === id); return d ? `${d.manufacturer} ${d.model}` : id; };
  return (
    <div className="space-y-4" data-testid="section-preview-review">
      <div className={`rounded-lg px-3 py-2.5 text-[13px] flex items-start gap-2 ${preview.valid ? 'bg-[hsl(var(--ok)/.1)]' : 'bg-[hsl(var(--warn)/.12)]'}`} data-testid="status-preview-valid">
        {preview.valid ? <CheckCircle2 className="h-4 w-4 mt-0.5 text-[hsl(var(--ok))]" /> : <AlertTriangle className="h-4 w-4 mt-0.5 text-[hsl(var(--warn))]" />}
        <span>{preview.valid ? 'Every placement passed server validation.' : 'Validation raised errors. Accepting saves it as an unverified draft.'}</span>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <Stat label="Added" value={c.added} testId="text-diff-added" />
        <Stat label="Moved" value={c.moved} testId="text-diff-moved" />
        <Stat label="Removed" value={c.removed} testId="text-diff-removed" />
        <Stat label="Known RU" value={`${preview.totals.knownRu}U`} testId="text-total-ru" />
      </div>
      <div className="rounded-lg border px-3 py-2.5 text-[12.5px] text-muted-foreground" data-testid="text-standards-applied">
        <span className="font-semibold text-foreground">Why this layout.</span>{' '}
        Applied team standards rev {s.revision}: {s.ventilationGapU}U ventilation gap, {s.heavyLow ? 'heavy gear kept low' : 'no weight ordering'}
        {s.reservedU.length ? `, reserved U ${s.reservedU.join(', ')}` : ''}{s.groupOrder.length ? `, groups top to bottom: ${s.groupOrder.join(' / ')}` : ''}.
      </div>
      <div className={`grid gap-4 ${before ? 'md:grid-cols-2' : ''}`}>
        {before && (
          <div><p className="text-[11px] uppercase tracking-[0.1em] font-semibold text-muted-foreground mb-2">Current</p><RackPreview doc={before} snapshots={beforeSnapshots} uPx={16} /></div>
        )}
        <div><p className="text-[11px] uppercase tracking-[0.1em] font-semibold text-muted-foreground mb-2">Proposed</p><RackPreview doc={preview.doc} snapshots={preview.snapshots} uPx={16} /></div>
      </div>
      {preview.unplaced.length > 0 && (
        <div className="rounded-lg border border-[hsl(var(--warn)/.5)] p-3" data-testid="list-unplaced">
          <p className="text-[12.5px] font-semibold">Not placed</p>
          <ul className="mt-1.5 space-y-1 text-[12.5px]">
            {preview.unplaced.map((u, i) => (
              <li key={i} className="flex gap-2" data-testid={`row-unplaced-${i}`}><span className="font-mono tnum">{u.quantity}x</span><span>{name(u.deviceId)}</span>{u.reason && <span className="text-muted-foreground">{u.reason}</span>}</li>
            ))}
          </ul>
        </div>
      )}
      {preview.findings.length > 0 && (
        <ul className="space-y-1 text-[12.5px]" data-testid="list-findings">
          {preview.findings.map((f, i) => (
            <li key={i} className="flex gap-2"><span className={`font-mono text-[10.5px] uppercase ${f.severity === 'error' ? 'text-destructive' : 'text-[hsl(var(--warn))]'}`}>{f.severity}</span>{f.message}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
