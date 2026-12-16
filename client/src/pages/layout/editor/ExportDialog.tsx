// Export PDF (LAY-40, LAY-41): the client version (icons, legend, title block) or the tech version (adds rooms,
// cables and labels), for the chosen floors. Built in the browser; nothing is sent anywhere.
import { useState } from 'react';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Segmented } from '@/components/ds';
import { EXPORT_PRESETS, exportFileName, exportPlanPdf, type ExportOptions } from '@shared/layout/export';
import { useEditor } from './store';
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

export default function ExportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const doc = useEditor((s) => s.doc)!;
  const planId = useEditor((s) => s.planId);
  const planName = useEditor((s) => s.planName);
  const readOnly = useEditor((s) => s.readOnly);
  // Technicians (view) start on the tech version; designers on the client version.
  const [preset, setPreset] = useState<Preset>(readOnly ? 'tech' : 'client');
  const [opts, setOpts] = useState<ExportOptions>({ floorIds: doc.floors.map((f) => f.id), ...EXPORT_PRESETS[readOnly ? 'tech' : 'client'] });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const floorIds = opts.floorIds.filter((id) => doc.floors.some((f) => f.id === id));

  function pick(p: Preset) {
    setPreset(p);
    setOpts({ ...opts, ...EXPORT_PRESETS[p] });
  }

  async function go() {
    setBusy(true);
    setErr(null);
    try {
      const bytes = await exportPlanPdf(doc, planName, { ...opts, floorIds }, (fileId) => getPdfBytes(planId, fileId), readLogo);
      downloadBytes(bytes, exportFileName(doc, planName, preset));
      onOpenChange(false);
    } catch (e) {
      setErr((e as Error).message || 'The PDF could not be built.');
    } finally {
      setBusy(false);
    }
  }

  const toggle = (k: keyof Omit<ExportOptions, 'floorIds'>, label: string) => (
    <label className="flex min-h-11 cursor-pointer items-start gap-2.5 py-2.5 text-body [&_button]:mt-0.5">
      <Checkbox checked={opts[k]} onCheckedChange={(v) => setOpts({ ...opts, [k]: v === true })} data-testid={`check-export-${k}`} />
      {label}
    </label>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" data-testid="dialog-export">
        <DialogHeader>
          <DialogTitle>Export PDF</DialogTitle>
          <DialogDescription>Pages keep their original size and the drawing stays sharp, so it prints at full scale on large paper.</DialogDescription>
        </DialogHeader>
        <Segmented<Preset> value={preset} onChange={pick} aria-label="Version"
          options={[{ value: 'client', label: 'Client version' }, { value: 'tech', label: 'Tech version' }]} testId="segmented-export" />
        <p className="-mt-1 text-small text-ink-muted">{preset === 'client' ? 'Icons, legend and title block only.' : 'Adds rooms, cable runs (with lengths once the scale is set) and labels.'}</p>
        <div className="grid grid-cols-2 gap-x-3">
          {toggle('legend', 'Legend and title block')}
          {toggle('labels', 'Labels')}
          {toggle('rooms', 'Room outlines')}
          {toggle('roomNames', 'Room names')}
          {toggle('cables', 'Cable runs')}
        </div>
        <div>
          <h3 className="mb-1 text-small font-semibold text-ink-muted">Floors</h3>
          <div className="max-h-40 overflow-y-auto">
            {doc.floors.map((f) => (
              <label key={f.id} className="flex min-h-11 cursor-pointer items-start gap-2.5 py-2.5 text-body [&_button]:mt-0.5">
                <Checkbox checked={floorIds.includes(f.id)}
                  onCheckedChange={(v) => setOpts({ ...opts, floorIds: v === true ? [...floorIds, f.id] : floorIds.filter((x) => x !== f.id) })} />
                <span className="min-w-0 [overflow-wrap:anywhere]">{f.name}</span>
              </label>
            ))}
          </div>
        </div>
        {err && <p className="text-small text-danger">{err}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={busy || !floorIds.length} onClick={() => void go()} data-testid="button-download-pdf"><Download /> {busy ? 'Building PDF…' : 'Download PDF'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
