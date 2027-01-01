import { DisclosureSummary } from '@/components/ui/disclosure';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ChoiceField } from '@/components/ui/choice-field';
import { Input } from '@/components/ui/input';
import type { FloorLink } from '@shared/signal-floor-links';
import { inspectionLabels, inspectionStates, type InspectionState, type SignalLink, type InspectionEdit } from '@shared/signal-types';

export function FloorLocation({target}:{target?:FloorLink}) {
  if (!target) return null;
  return <a href={target.href} target="_blank" rel="noreferrer" className="block text-small text-brand">
    {[target.floorName,target.roomName,target.deviceName].filter(Boolean).join(' · ')} ↗
  </a>;
}

// The server supplies the author and date. Show the state on the existing label line.
export function FieldCheck({link, title, busy, onSave, loadIssue}:{
  link:SignalLink;
  title:string;
  busy:boolean;
  onSave?:(edit:InspectionEdit)=>Promise<unknown>;
  loadIssue?:string;
}) {
  const current = link.inspection;
  const [state,setState] = useState<InspectionState>(current?.state ?? 'planned');
  const [note,setNote] = useState(current?.note ?? '');
  const [error,setError] = useState('');
  const status = inspectionLabels[current?.state ?? 'planned'];
  const needsReview = link.issue || loadIssue || current?.state==='review';
  const restricted = (state==='tested' && (loadIssue || link.issue)) || (state==='landed' && link.issue);
  if (!onSave && !current) return <p className="text-small text-muted-foreground">{title}</p>;
  return <details className="text-small" data-testid="field-check">
    <DisclosureSummary data-tap="inline" density="inline" contentClassName="flex items-baseline justify-between gap-2">
      <span className="min-w-0 text-muted-foreground">{title}</span>
      <span className={needsReview?'shrink-0 text-warn':'shrink-0 text-brand'}>{status}</span>
    </DisclosureSummary>
    {current && <div className="mt-1 text-muted-foreground">{new Date(current.at).toLocaleString()}{current.note && ' · '+current.note}</div>}
    {onSave && <form className="space-y-2 py-2" onSubmit={async e=>{
      e.preventDefault();
      const panel=e.currentTarget.closest('details');
      if (busy || restricted) return;
      setError('');
      try {
        await onSave({terminal:link.from,inspection:{state,...(note.trim()&&{note:note.trim()})}});
        if (panel) panel.open=false;
      } catch(e) { setError((e as Error).message); }
    }}>
      <label className="block">Field status
        <ChoiceField className="min-w-0 w-full truncate" value={state} disabled={busy}
          onChange={e=>setState(e.target.value as InspectionState)}>
          {inspectionStates.map(s=><option key={s} value={s}>{inspectionLabels[s]}</option>)}
        </ChoiceField>
      </label>
      <label className="block">Installer note
        <Input value={note} maxLength={280} disabled={busy} onChange={e=>setNote(e.target.value)}/>
      </label>
      {restricted && <p className="text-warn">{restricted}</p>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <Button type="submit" size="sm" disabled={busy || !!restricted || (state===(current?.state??'planned') && note.trim()===(current?.note??''))}>Save status</Button>
    </form>}
  </details>;
}
