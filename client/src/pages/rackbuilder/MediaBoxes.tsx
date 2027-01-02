import { useEffect, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Box, ChevronRight, Lock, SquareStack } from 'lucide-react';
import { emptyMediaBox, type MediaBoxSpec } from '@shared/media-box';
import type { MediaBoxSummary, MediaBoxView, MediaJobItem } from '@shared/media-box-api';
import { get, post } from '@/lib/api';
import { PageHeader } from '@/pages/main';
import { SearchAddButton } from '@/components/ds/search-dock';
import { SearchField } from '@/components/ui/search-field';
import { PageTools } from '@/shell/PageTools';
import { groupedRows, rowPad, rowMeta } from '@/components/ui/collection-styles';
import { Button } from '@/components/ui/button';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ChoiceField } from '@/components/ui/choice-field';
import { fieldLabelClass } from '@/components/ui/kit-styles';
import { LoadError } from '@/components/load-error';
import { StatusBadge } from '@/components/ds';
import { API, type Job, type JobPageData, useRackAccess, shortDate } from './api';
import { JobPicker, RackNav } from './common';
import { boxPath, boxesApi, customBox, dimensions, planPath, useMediaLibrary } from './mediaBoxData';
import { MediaText } from './MediaFields';

function firstUnit(line?: MediaJobItem) {
  const reserved = new Set(line?.reserved);
  for (let unit = 1; unit <= (line?.quantity ?? 1); unit++) if (!reserved.has(unit)) return unit;
  return 1;
}

export function EnclosurePicker({ boxes, box, onPick, equipment, readOnly }: {
  equipment?: MediaJobItem[]; readOnly?: boolean;
  boxes: MediaBoxSpec[]; box: MediaBoxSpec; onPick: (spec: MediaBoxSpec) => void;
}) {
  const choices = [...boxes, customBox];
  const line = equipment?.find(e => e.projectItemId === box.projectItemId);
  // Duplicates retain the enclosure dimensions but no longer claim a job unit.
  const hasMatch = choices.some(b => b.id === box.id && b.projectItemId === box.projectItemId);
  return <><label className={fieldLabelClass}>Enclosure
    <ChoiceField value={hasMatch ? box.id : ''} onChange={event => {
      const option = choices.find(b => b.id === event.target.value);
      if (!option) return;
      const project = equipment?.find(e => e.projectItemId === option.projectItemId);
      const dimensions = option.id === box.id || (option.model && option.model === box.model) ? {
        usableWidth: box.usableWidth, usableHeight: box.usableHeight, usableDepth: box.usableDepth, coverDepth: box.coverDepth,
        mounting: box.mounting, fastening: box.fastening,
      } : {};
      onPick({ ...option, ...dimensions, sourceKey: option.projectItemId, unit: option.projectItemId ? firstUnit(project) : undefined });
    }} data-testid="media-enclosure">
      {!hasMatch && <option value="">{box.name} · Saved specification</option>}
      {choices.map(b => <option key={b.id} value={b.id}>{b.projectItemId ? [b.location || 'Job', b.name].join(' · ') : b.name}</option>)}
    </ChoiceField>
  </label>
    {line && line.quantity > 1 && <label className={fieldLabelClass}>Project unit
      <ChoiceField value={box.unit ?? 1} onChange={e => onPick({ ...box, unit: Number(e.target.value) })}>
        {Array.from({ length: Math.min(1000, line.quantity) }, (_, n) =>
          <option key={n} value={n + 1} disabled={!readOnly && line.reserved?.includes(n + 1)}>Unit {n + 1}{!readOnly && line.reserved?.includes(n + 1) ? ' · Locked' : ''}</option>)}
      </ChoiceField>
    </label>}
    {!readOnly && line?.reserved?.includes(box.unit ?? 1) && <p className="text-small text-warn">This unit is already locked for installation. Choose another unit or an unassigned enclosure.</p>}
  </>;
}

function NewMediaBox({ job, onClose, search }: { job: Job; onClose: () => void; search: URLSearchParams }) {
  const [, navigate] = useLocation();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const library = useMediaLibrary(job.id);
  const [selection, setSelection] = useState<MediaBoxSpec>();
  const selected = selection ?? library.boxes.find(b => b.projectItemId) ?? library.boxes[0] ?? customBox;
  const line = library.data?.equipment.find(e => e.projectItemId === selected.projectItemId);
  const box: MediaBoxSpec = selected.projectItemId ? { ...selected, sourceKey: selected.projectItemId, unit: selected.unit ?? firstUnit(line) } : selected;
  const ready = !!name.trim() && !library.isLoading && !line?.reserved?.includes(box.unit ?? 1);
  const create = useMutation({
    mutationFn: () => post<MediaBoxView>(boxesApi, { jobId: job.id, name: name.trim(), doc: emptyMediaBox(box) }),
    onSuccess: data => {
      void qc.invalidateQueries({ queryKey: ['media-box-list'] });
      qc.setQueryData(['media-box', data.id, null], data);
      navigate(boxPath(data.id, search));
    },
  });
  return <Dialog open onOpenChange={o => { if (!o && !create.isPending) onClose(); }}>
    <DialogContent className="max-w-md">
      <DialogHeader>
        <DialogTitle>New media box</DialogTitle>
        <DialogDescription>{[job.name, job.number, job.address].filter(Boolean).join(' · ')}</DialogDescription>
      </DialogHeader>
      <form onSubmit={e => { e.preventDefault(); if (ready && !create.isPending) create.mutate(); }}>
        <LayoutStack>
          <MediaText label="Location or name" value={name} onChange={setName} max={120} placeholder="Living room · Behind TV" />
          {library.isLoading ? <p role="status">Loading enclosures…</p> : <>
            {library.error && <LoadError label="project equipment" retry={library.refetch} />}
            <EnclosurePicker equipment={library.data?.equipment} boxes={library.boxes} box={box} onPick={setSelection} />
            <LayoutRow wrap={false}>
              <SquareStack aria-hidden className="shrink-0 text-brand" />
              <div className="min-w-0 text-small">
                <p className="font-semibold">{[box.manufacturer, box.model].filter(Boolean).join(' ') || box.name}</p>
                <p className="text-ink-muted">{dimensions(box)} · Confirm usable space in the editor.</p>
              </div>
            </LayoutRow>
          </>}
          {create.error && <p role="alert" className="text-small text-danger">{create.error.message}</p>}
          <DialogFooter>
            <Button variant="outline" type="button" disabled={create.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" data-testid="create-media-box" disabled={!ready || create.isPending}>
              {create.isPending ? 'Creating…' : 'Create box'}
            </Button>
          </DialogFooter>
        </LayoutStack>
      </form>
    </DialogContent>
  </Dialog>;
}

export default function MediaBoxes() {
  const search = new URLSearchParams(useSearch());
  const jobId = search.get('jobId');
  const back = planPath(search);
  const { canEdit } = useRackAccess();
  const [query, setQuery] = useState('');
  const [picking, setPicking] = useState(false);
  const [job, setJob] = useState<Job>();
  const [opening, setOpening] = useState(!!back || search.get('new') === '1');
  const params = new URLSearchParams();
  if (jobId) params.set('jobId', jobId);
  const list = useQuery({ queryKey: ['media-box-list', jobId], queryFn: () => get<MediaBoxSummary[]>(boxesApi + '?' + params) });
  const project = useQuery({ queryKey: ['rb-job', jobId], queryFn: () => get<JobPageData>(API + '/jobs/' + encodeURIComponent(jobId!)), enabled: !!jobId });
  useEffect(() => {
    if (canEdit && opening && project.data) { setJob(project.data.job); setOpening(false); }
  }, [canEdit, opening, project.data]);
  const groups = new Map<string, MediaBoxSummary[]>();
  for (const b of list.data ?? []) {
    const terms = [b.name, b.job.name, b.job.customerName, b.job.number, b.job.address, b.boxModel].join(' ').toLowerCase();
    if (terms.includes(query.toLowerCase().trim())) groups.set(b.jobId, [...(groups.get(b.jobId) ?? []), b]);
  }
  return <div className="mx-auto max-w-5xl">
    <PageHeader title="Media boxes" />
    <RackNav jobId={jobId ?? undefined} />
    <PageTools search={<SearchField inToolbar className="flex-1" label="Search media boxes" value={query} onChange={e => setQuery(e.target.value)} />}
      action={canEdit && <SearchAddButton label="New media box" data-testid="new-media-box" disabled={!!jobId && !project.data}
        onClick={() => project.data ? setJob(project.data.job) : setPicking(true)} />} />
    <LayoutStack space="section" className="[overflow-wrap:anywhere]">
      {jobId && <LayoutRow>
        <strong className="min-w-0 flex-1 text-heading">{project.data?.job.name}</strong>
        {back && <Button size="sm" variant="outline" asChild><Link href={back}>Return to plan</Link></Button>}
        <Button size="sm" variant="ghost" tone="brand" asChild><Link href="/media-boxes">All jobs</Link></Button>
      </LayoutRow>}
      {project.error && <LoadError label="job" error={project.error} retry={project.refetch} />}
      {list.error && <LoadError label="media boxes" error={list.error} retry={list.refetch} />}
      {list.isLoading && <p role="status">Loading media boxes…</p>}
      {list.data && !groups.size && <LayoutStack className="items-center py-8 text-center text-ink-muted" data-testid="media-empty">
        <Box className="size-8" />
        <div>
          <p className="font-semibold text-ink">{query ? 'No matching media boxes' : 'No media boxes yet'}</p>
          <p className="text-small">{query ? 'Try a room, job or model.' : canEdit ? 'Use + to design a recessed box for a TV or other equipment.' : 'Saved media boxes appear here.'}</p>
        </div>
      </LayoutStack>}
      {[...groups].map(([id, boxes]) => {
        const { job } = boxes[0]!;
        return <LayoutStack key={id} space="tight">
          {!jobId && <div className="px-1">
            <Link href={'/jobs/' + id} className="text-control font-semibold text-brand hover:underline">{job.name}</Link>
            <p className={rowMeta}>{[job.customerName, job.number, job.address].filter(Boolean).join(' · ')}</p>
          </div>}
          <div className={groupedRows}>{boxes.map(b =>
            <Link key={b.id} href={boxPath(b.id, search)} className={'flex items-center gap-3 hover:bg-surface-sunk ' + rowPad} data-testid={'media-row-' + b.id}>
              <Box aria-hidden className="shrink-0 text-brand" />
              <div className="min-w-0 flex-1">
                <LayoutRow><span className="text-row font-semibold">{b.name}</span>
                  {b.locked ? <StatusBadge tone="ok" dot={false}><Lock className="size-3" /> Locked</StatusBadge> : <StatusBadge dot={false}>Draft</StatusBadge>}
                </LayoutRow>
                <p className={rowMeta}>{b.boxModel} · {b.itemCount} {b.itemCount === 1 ? 'item' : 'items'} · v{b.version} · {shortDate(b.updatedAt)}</p>
              </div>
              <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-muted" />
            </Link>)}</div>
        </LayoutStack>;
      })}
    </LayoutStack>
    {canEdit && <JobPicker open={picking} onOpenChange={setPicking} title="Choose a job" description="Save this media box with the project."
      onPick={selected => { setPicking(false); setJob(selected); }} />}
    {job && canEdit && <NewMediaBox job={job} onClose={() => setJob(undefined)} search={search} />}
  </div>;
}
