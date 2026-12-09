import { useEffect, useState } from 'react';
import { Download, FileText } from 'lucide-react';
import { useListRackVersions, type Project } from '@/pages/rackbuilder/api';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { exportProjectPdf, type ExportAudience, type ExportSelection } from '@/pages/rackbuilder/lib/export';
import { fmtWhen } from '@/pages/rackbuilder/lib/projects/adapters';

type Rack = Project['racks'][number];

function RackChoice({ rack, selected, onChange }: {
  rack: Rack; selected: ExportSelection | undefined; onChange: (value: ExportSelection | null) => void;
}) {
  const versions = useListRackVersions(rack.id);
  return (
    <div className="rounded-md border p-3 space-y-2">
      <label className="flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" checked={!!selected} onChange={e => onChange(e.target.checked ? { rackId: rack.id, version: rack.currentVersion } : null)} />
        {rack.current.doc.rack.name}
      </label>
      {selected && (
        <div className="pl-5 text-xs space-y-1">
          {versions.isError ? <p role="alert" className="text-destructive">Saved versions could not load. <button type="button" onClick={() => versions.refetch()} className="underline">Retry</button></p>
            : versions.isLoading ? <p>Loading saved versions…</p>
            : !versions.data?.length ? <p role="alert">No saved versions available.</p>
            : <select aria-label={`Saved version for ${rack.current.doc.rack.name}`} className="h-8 w-full rounded border bg-background px-2" value={selected.version}
              onChange={e => onChange({ rackId: rack.id, version: Number(e.target.value) })}>
              {[...versions.data].sort((a, b) => b.version - a.version).map(v =>
                <option key={v.id} value={v.version}>v{v.version} · {fmtWhen(v.createdAt)}{v.approved ? ' · Approved' : ''}{v.unverifiedDraft ? ' · Unverified' : ''}</option>)}
            </select>}
        </div>
      )}
    </div>
  );
}

export function ExportDialog({ project, open, onOpenChange }: { project: Project; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [audience, setAudience] = useState<ExportAudience>('client');
  const [selected, setSelected] = useState<ExportSelection[]>([]);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (open) {
      setSelected(project.racks.map(r => ({ rackId: r.id, version: r.currentVersion })));
      setAudience('client');
      setError('');
    }
  }, [open, project.id]); // Reopening resets to the latest saved heads.
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  const change = (rackId: string, value: ExportSelection | null) => {
    setSelected(current => value ? [...current.filter(s => s.rackId !== rackId), value] : current.filter(s => s.rackId !== rackId));
    setPreview(null); setError('');
  };
  const generate = async (download: boolean) => {
    if (!selected.length) { setError('Select at least one saved rack.'); return; }
    setBusy(true); setError('');
    try {
      const blob = await exportProjectPdf(project.id, audience, project.racks.flatMap(r => selected.filter(s => s.rackId === r.id)));
      const url = URL.createObjectURL(blob);
      if (download) {
        const a = document.createElement('a');
        a.href = url;
        a.download = `${project.name.replace(/[^a-z0-9_-]+/gi, '-').slice(0, 70) || 'project'}-${audience}-racks.pdf`;
        document.body.appendChild(a); a.click(); a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      } else setPreview(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not generate PDF.');
    } finally { setBusy(false); }
  };
  return <Dialog open={open} onOpenChange={o => { if (!busy) { onOpenChange(o); if (!o) setPreview(null); } }}>
    <DialogContent className="max-w-4xl max-h-[90dvh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>Export rack elevations</DialogTitle>
        <DialogDescription>Select saved rack versions and the intended audience. Export does not save or change the project.</DialogDescription>
      </DialogHeader>
      <div className="grid gap-4 md:grid-cols-[270px_1fr]">
        <div className="space-y-3">
          <fieldset className="space-y-1 text-sm">
            <legend className="font-medium mb-2">Audience</legend>
            {(['client', 'technician'] as const).map(a => <label key={a} className="flex gap-2 items-center">
              <input type="radio" name="export-audience" checked={audience === a} onChange={() => { setAudience(a); setPreview(null); setError(''); }} />
              {a === 'client' ? 'Client · no internal notes or prices' : 'Technician · installation notes'}
            </label>)}
          </fieldset>
          <div className="max-h-64 overflow-y-auto space-y-2">
            {project.racks.map(r => <RackChoice key={r.id} rack={r} selected={selected.find(s => s.rackId === r.id)} onChange={v => change(r.id, v)} />)}
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy || !selected.length} onClick={() => generate(false)} className="h-9 rounded border px-3 inline-flex items-center gap-2 text-sm disabled:opacity-50"><FileText size={15} /> {busy ? 'Generating…' : 'Preview PDF'}</button>
            <button type="button" disabled={busy || !selected.length} onClick={() => generate(true)} className="h-9 rounded btn-primary px-3 inline-flex items-center gap-2 text-sm disabled:opacity-50"><Download size={15} /> Download</button>
          </div>
        </div>
        <div className="rounded border bg-muted/30 min-h-[340px]">
          {preview ? <iframe src={preview} title="Rack PDF preview" className="w-full h-[62dvh] min-h-[340px]" /> :
            <div className="h-full flex items-center justify-center text-sm text-muted-foreground px-4 text-center">Choose saved versions and select Preview PDF to view the document.</div>}
        </div>
      </div>
    </DialogContent>
  </Dialog>;
}