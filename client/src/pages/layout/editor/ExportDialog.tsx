// Export PDF (LAY-40, LAY-41): the client version (icons, legend, title block) or the tech version (adds rooms,
// cables and labels), for the chosen floors. Built in the browser; nothing is sent anywhere.
import { useState } from 'react';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { LayoutStack } from '@/components/ui/layout-stack';
import { Segmented } from '@/components/ds';
import { EXPORT_PRESETS, exportFileName, exportPlanPdf, type ExportOptions } from '@shared/layout/export';
import { get } from '@/lib/api';
import { API, type PlanView } from '../api';
import { getState, useEditor } from './store';
import { automaticLegend } from '@shared/layout/geometry';
import { pageInk, positionLegend } from './legendPosition';
import { getPdfBytes } from './pdf';

type Preset = 'client' | 'tech';

async function readLogo() {
  const response = await fetch('/brand/protech-logo-trim.png');
  if (!response.ok) throw new Error(`Logo request failed (${response.status})`);
  return response.arrayBuffer();
}

function downloadBytes(bytes: Uint8Array, name: string) {
  const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export default function ExportDialog({ status, open, onOpenChange }: { status?: 'draft' | 'current' | 'previous'; open: boolean; onOpenChange: (o: boolean) => void }) {
  const doc = useEditor((s) => s.doc)!;
  const hiddenTypes = useEditor((s) => s.hiddenTypes);
  const [applyFilter, setApplyFilter] = useState(false);
  const planId = useEditor((s) => s.planId);
  const planName = useEditor((s) => s.planName);
  const readOnly = useEditor((s) => s.readOnly);
  // Technicians (view) start on the tech version; designers on the client version.
  const [preset, setPreset] = useState<Preset>(readOnly ? 'tech' : 'client');
  const [opts, setOpts] = useState<ExportOptions>({ floorIds: doc.floors.map((f) => f.id), ...EXPORT_PRESETS[readOnly ? 'tech' : 'client'] });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const floorIds = opts.floorIds.filter((id) => doc.floors.some((f) => f.id === id));

  const hiddenCount = doc.devices.filter(d => floorIds.includes(d.floorId) && hiddenTypes.includes(d.type)).length;
  const filtered = applyFilter && hiddenCount > 0;

  function pick(p: Preset) {
    setPreset(p);
    setOpts({ ...opts, ...EXPORT_PRESETS[p] });
  }

  async function go() {
    setBusy(true);
    setErr(null);
    try {
      const start = getState();
      const draft = status === 'draft' || start.saveState !== 'saved';
      const previous = status === 'previous' && !draft;
      const floors = [];
      for (const floor of doc.floors) {
        floors.push(opts.legend && floorIds.includes(floor.id) && automaticLegend(floor)
          ? positionLegend(doc, floor, await pageInk(planId, floor).catch(() => null)) : floor);
      }
      const bytes = await exportPlanPdf({ ...doc, floors }, planName, {
        ...opts, floorIds, appOrigin: window.location.origin, tech: preset === 'tech',
        draft, previous, hiddenTypes: filtered ? hiddenTypes : [],
      }, (fileId) => getPdfBytes(planId, fileId), readLogo);
      if (!draft && !previous) {
        // Someone else can issue a new plan while this tab remains open.
        // Verify the edition immediately before releasing an unmarked PDF.
        const latest = await get<PlanView>(API + '/plans/' + planId);
        if (latest.id !== planId || latest.version !== start.baseVersion || (latest.status ?? 'current') !== 'current') {
          throw new Error('The current plan changed. Reopen the plan before downloading a current PDF.');
        }
      }
      if (getState().session !== start.session) return;
      const prefix = draft ? 'DRAFT - ' : previous ? 'PREVIOUS - ' : '';
      downloadBytes(bytes, prefix + exportFileName(doc, planName, preset, filtered));
      onOpenChange(false);
    } catch (e) {
      setErr((e as Error).message || 'The PDF could not be built.');
    } finally {
      setBusy(false);
    }
  }

  const toggle = (k: 'rooms' | 'roomNames' | 'labels' | 'legend' | 'cables', label: string) => (
    <label className="flex cursor-pointer items-start gap-2 py-1.5 text-control sm:py-1 [&_input]:mt-0.5">
      <Checkbox checked={opts[k]} onCheckedChange={(v) => setOpts({ ...opts, [k]: v === true })} data-testid={`check-export-${k}`} />
      {label}
    </label>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent inset="compact" className="flex max-w-md flex-col gap-3" data-testid="dialog-export">
        <DialogHeader>
          <DialogTitle>Export PDF</DialogTitle>
          <DialogDescription>Pages keep their original print scale.{status === 'draft' ? ' Every page will be marked Draft.' : status === 'previous' ? ' Every page will be marked Previous.' : ''}</DialogDescription>
        </DialogHeader>
        <div className="-mx-1 min-h-0 overflow-y-auto overscroll-contain px-1">
          <LayoutStack space="related">
            <Segmented<Preset> value={preset} onChange={pick} aria-label="Version"
              options={[{ value: 'client', label: 'Client version' }, { value: 'tech', label: 'Tech version' }]} testId="segmented-export" />
            {hiddenTypes.length > 0 && (
              <p className="text-small text-ink-muted" role="status">
                {filtered ? `${hiddenCount} device${hiddenCount === 1 ? '' : 's'} hidden. Filtered pages are marked in red.`
                  : 'All devices on the selected floors will be included.'}
              </p>
            )}
            <div className="grid grid-cols-2 gap-x-3">
              {toggle('legend', 'Legend and title block')}
              {toggle('labels', 'Labels')}
              {toggle('rooms', 'Room outlines')}
              {toggle('roomNames', 'Room names')}
              {toggle('cables', 'Cable runs')}
              {hiddenTypes.length > 0 && (
                <label className="flex cursor-pointer items-start gap-2 py-1.5 text-control sm:py-1 [&_input]:mt-0.5">
                  <Checkbox checked={filtered} disabled={!hiddenCount} onCheckedChange={setApplyFilter} data-testid="check-export-filter" />
                  Apply device filter
                </label>
              )}
            </div>
            <div>
              <h3 className="mb-1 text-small font-semibold text-ink-muted">Floors</h3>
              <div>
                {doc.floors.map((f) => (
                  <label key={f.id} className="flex cursor-pointer items-start gap-2 py-1.5 text-control sm:py-1 [&_input]:mt-0.5">
                    <Checkbox checked={floorIds.includes(f.id)}
                      onCheckedChange={(v) => setOpts({ ...opts, floorIds: v === true ? [...floorIds, f.id] : floorIds.filter((x) => x !== f.id) })} />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{f.name}</span>
                  </label>
                ))}
              </div>
            </div>
            {err && <p role="alert" className="text-small text-danger">{err}</p>}
          </LayoutStack>
        </div>
        <DialogFooter layout="compact">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={busy || !floorIds.length} onClick={() => void go()} data-testid="button-download-pdf"><Download /> {busy ? 'Building PDF…' : 'Download PDF'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
