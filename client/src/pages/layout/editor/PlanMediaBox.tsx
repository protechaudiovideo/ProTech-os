import { lazy, Suspense, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Box, Unlink } from 'lucide-react';
import type { Device } from '@shared/layout/types';
import type { MediaBoxSummary, MediaBoxView } from '@shared/media-box-api';
import { Button } from '@/components/ui/button';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { ChoiceField } from '@/components/ui/choice-field';
import { get } from '@/lib/api';
import { useRackAccess, API } from '@/pages/rackbuilder/api';
import { ed, useEditor } from './store';

const Preview = lazy(() => import('@/pages/rackbuilder/MediaBoxView').then(m => ({ default: m.MediaBoxView })));
const base = API + '/media-boxes';

export default function PlanMediaBox({ device, readOnly }: { device: Device; readOnly: boolean }) {
  const { level, canEdit } = useRackAccess();
  const jobId = useEditor(s => s.jobId);
  const planId = useEditor(s => s.planId);
  const saved = useEditor(s => s.saveState === 'saved');
  const [dismissed, dismiss] = useState(false);
  const box = device.mediaBoxId;
  const version = device.mediaBoxVersion;
  const canSee = level !== 'none' && !!jobId;
  const list = useQuery({ queryKey: ['media-box-list', jobId], queryFn: () => get<MediaBoxSummary[]>(base + '?jobId=' + jobId),
    enabled: canSee && !readOnly, retry: false, gcTime: 0 });
  const pinned = useQuery({ queryKey: ['plan-media-box', jobId, box, version], enabled: canSee && !!box,
    queryFn: () => get<MediaBoxView>(base + '/' + box + '?version=' + version), retry: false, gcTime: 0 });
  if (!canSee || (readOnly && !box)) return null;
  const options = (list.isError ? [] : list.data ?? []).filter(b => b.jobId === jobId);
  const details = !pinned.isError && pinned.data?.jobId === jobId ? pinned.data : undefined;
  const current = options.find(b => b.id === box);
  const returned = new URLSearchParams(window.location.search);
  const candidate = !dismissed && returned.get('deviceId') === device.id
    ? options.find(b => b.id === returned.get('mediaBoxId') && b.version === Number(returned.get('mediaBoxVersion'))) : undefined;
  function pin(next?: MediaBoxSummary) {
    dismiss(true);
    ed.updateDevices([device.id], d => {
      if (next) { d.mediaBoxId = next.id; d.mediaBoxVersion = next.version; }
      else { delete d.mediaBoxId; delete d.mediaBoxVersion; }
    });
  }
  const query = new URLSearchParams({ jobId, planId, deviceId: device.id });
  const href = '/rack-builder/media-boxes';
  return <LayoutStack space="tight" className="mb-2 [overflow-wrap:anywhere]" data-testid="plan-media-box">
    {details && <>
      <strong className="text-small">{details.name} · v{version}</strong>
      <Suspense fallback={<p>Loading drawing…</p>}><Preview doc={details.doc} print readOnly /></Suspense>
      <span className="text-small text-ink-muted">{details.doc.box.name} · {details.doc.items.length} parts</span>
    </>}
    {pinned.isError && <span role="alert">Unable to load this box.</span>}
    {box && <LayoutRow space="tight">
      <Button asChild size="sm" variant="outline" className="flex-1"><a href={href + '/' + box + '?' + query + '&version=' + version} target="_blank" rel="noopener"><Box/>View layout</a></Button>
      {!readOnly && <Button size="sm" variant="ghost" aria-label="Unlink media box" onClick={() => pin()}><Unlink/></Button>}
    </LayoutRow>}
    {!readOnly && <>
      {candidate && (box !== candidate.id || version !== candidate.version) &&
        <Button size="sm" className="whitespace-normal text-balance" onClick={() => pin(candidate)}>
          Link {candidate.name} · v{candidate.version}
        </Button>}
      {current && current.version !== version && current !== candidate &&
        <Button size="sm" variant="outline" onClick={() => pin(current)}>Use latest version · v{current.version}</Button>}
      {list.isError && <Button variant="link" onClick={() => void list.refetch()}>Retry loading media boxes</Button>}
      {!!options.length && <ChoiceField aria-label="Link a media box" value={box ?? ''} onChange={e => {
        const item = options.find(b => b.id === e.target.value);
        if (item) pin(item);
      }}>
        <option disabled value="">Link a media box…</option>
        {options.map(b => <option key={b.id} value={b.id}>{b.name} · v{b.id === box ? version : b.version}</option>)}
      </ChoiceField>}
      {canEdit && (saved
        ? <Button asChild size="sm" variant="outline"><a href={href + '?' + query}>Design a new box</a></Button>
        : <span className="text-small text-ink-muted">Save the plan before designing a new box.</span>)}
    </>}
  </LayoutStack>;
}
