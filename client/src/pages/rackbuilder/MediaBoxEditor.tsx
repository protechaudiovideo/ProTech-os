import { useState } from 'react';
import { useLocation, useSearch, Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Box, Cable, ChevronRight, Copy, History, Lock, MoreHorizontal, Plus, Printer, Redo2, RotateCcw, Undo2, Unlock, WandSparkles } from 'lucide-react';
import { arrangeMediaBox, assessMediaBox, type MediaBoxDoc, type MediaBoxItem, type MediaBoxConnection, type MediaBoxAssessment } from '@shared/media-box';
import type { MediaBoxView as SavedBox, MediaBoxHistory } from '@shared/media-box-api';
import { PageHeader } from '@/pages/main';
import { LoadError } from '@/components/load-error';
import { get, post } from '@/lib/api';
import { StatusBadge } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { groupedRows } from '@/components/ui/collection-styles';
import { LayoutStack, LayoutRow } from '@/components/ui/layout-stack';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Dialog, DialogContent, DialogHeader, DialogDescription, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { dateTime, useRackAccess } from './api';
import { RackNav } from './common';
import { lidGap, boxPath, boxesApi, dimensions, interior, planPath, titleCase, useMediaLibrary } from './mediaBoxData';
import { useMediaBoxDocument, type Operation } from './useMediaBoxDocument';
import { MediaBoxView } from './MediaBoxView';
import { MediaAdd, MediaItemEditor, MeasurementFields } from './MediaParts';
import { MediaWiring, wireAt } from './MediaWiring';
import { NotesField, NumberField, MediaText } from './MediaFields';
import { EnclosurePicker } from './MediaBoxes';
import { MediaPrint } from './MediaPrint';

export default function MediaBoxEditor({ id }: { id: string }) {
  const search = new URLSearchParams(useSearch());
  const version = search.get('version');
  const query = useQuery({ queryKey: ['media-box', id, version],
    queryFn: () => get<SavedBox>(boxesApi + '/' + id + (version ? '?version=' + encodeURIComponent(version) : '')),
    refetchOnWindowFocus: false, refetchOnMount: 'always', staleTime: 0 });
  if (query.error) return <LoadError label="this media box" error={query.error} retry={query.refetch} />;
  if (!query.data || (query.isFetching && !query.isFetchedAfterMount)) return <p role="status">Opening box…</p>;
  return <Editor key={version ?? 'current'} initial={query.data} search={search} />;
}

type Sheet = Operation | 'add' | 'history' | 'arrange' | 'reload';
function Editor({ initial, search }: { initial: SavedBox; search: URLSearchParams }) {
  const [, navigate] = useLocation();
  const { canEdit, canManage } = useRackAccess();
  const historical = !!search.get('version');
  const state = useMediaBoxDocument(initial, historical, canEdit);
  const { doc, name, record, busy, status, error, readOnly, change } = state;
  const [tab, setTab] = useState('items');
  const [dialog, setDialog] = useState<Sheet>();
  const [failure, setFailure] = useState('');
  const [copyName, setCopyName] = useState('');
  const [itemId, setItemId] = useState<string | null>(null);
  const [wireId, setWireId] = useState<string | null>(null);
  const [endpoint, setEndpoint] = useState<MediaBoxConnection['from']>();
  const [recovering, setRecovering] = useState(false);
  const library = useMediaLibrary(record.jobId);
  const assessment = assessMediaBox(doc);
  const item = doc.items.find(i => i.id === itemId);
  const history = useQuery({ queryKey: ['media-history', record.id],
    queryFn: () => get<MediaBoxHistory[]>(boxesApi + '/' + record.id + '/versions'), enabled: dialog === 'history' });
  const back = planPath(search, record.id, record.viewingVersion);
  const updated = status === 'Saved';
  const open = (what?: Sheet) => {
    setFailure('');
    if (what === 'duplicate') setCopyName((name.slice(0, 110) + ' copy').trim());
    setDialog(what);
  };
  const select = (id: string | null) => {
    setTab('items');
    setItemId(id);
    setWireId(null);
    setEndpoint(undefined);
  };
  const wiring = (id: string | null, end?: MediaBoxConnection['from']) => {
    setTab('wiring');
    setItemId(null);
    setEndpoint(end);
    setWireId(id);
  };
  function add(incoming: MediaBoxItem[]) {
    // Adding one part must not move a hand-positioned device.
    const existing = doc.items.map(i => ({ ...i, locked: true }));
    const placed = arrangeMediaBox({ ...doc, items: [...existing, ...incoming] }).items.slice(existing.length);
    change({ ...doc, items: [...doc.items, ...placed] });
    select(placed.length === 1 ? placed[0]!.id : null);
    open();
  }
  const switchTab = (value: string) => {
    setTab(value);
    if (value !== 'items') setItemId(null);
    if (value !== 'wiring') { setEndpoint(undefined); setWireId(null); }
  };
  const action = async (command: Operation) => {
    try {
      const result = await state.operate(command, copyName.trim());
      if (!result) { setFailure('Save your changes before continuing.'); return; }
      open();
      if (command === 'restore' || command === 'duplicate') navigate(boxPath(result.id, search));
    } catch (e) {
      if (command === 'lock') void library.refetch();
      setFailure((e as Error).message);
    }
  };
  async function recoverCopy() {
    setRecovering(true);
    try {
      const result = await post<SavedBox>(boxesApi, { jobId: record.jobId, name: name.slice(0, 109) + ' recovered', doc });
      state.discard();
      navigate(boxPath(result.id, search));
    } catch (e) { setFailure((e as Error).message); }
    finally { setRecovering(false); }
  }

  return <LayoutStack data-testid="media-editor" className="[overflow-wrap:anywhere]">
    <PageHeader title={name || 'Media box'} actions={<>
      {!readOnly && <Button size="sm" data-testid="media-add" onClick={() => open('add')} disabled={doc.items.length >= 100}><Plus /> Add item</Button>}
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button size="sm" variant="outline" iconOnly="always" aria-label="Media box actions" data-testid="media-actions"><MoreHorizontal /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => open('history')} disabled={!updated}><History /> Version history</DropdownMenuItem>
          {canEdit && <DropdownMenuItem disabled={!updated} onSelect={() => open('duplicate')}><Copy /> Duplicate</DropdownMenuItem>}
          {historical && canEdit && !record.locked && <DropdownMenuItem onSelect={() => open('restore')}><RotateCcw /> Restore version</DropdownMenuItem>}
          {!historical && !record.locked && canEdit && <DropdownMenuItem disabled={!updated} onSelect={() => open('lock')}><Lock /> Lock for install</DropdownMenuItem>}
          {!historical && record.locked && canManage && <DropdownMenuItem onSelect={() => open('unlock')}><Unlock /> Unlock</DropdownMenuItem>}
          <DropdownMenuItem disabled={!updated} onSelect={() => window.print()}><Printer /> Print installation sheet</DropdownMenuItem>
          <DropdownMenuItem asChild disabled={!updated}>
            <a href={boxesApi + '/' + record.id + '/labels.pdf?version=' + record.viewingVersion} target="_blank" rel="noreferrer">Avery labels</a>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>} />
    <RackNav jobId={record.jobId} />
    <LayoutRow className="text-small">
      <Button size="sm" variant="ghost" tone="brand" inset="flush" asChild>
        <Link href={boxPath('', search)}><ArrowLeft /> Media boxes</Link>
      </Button>
      <span className="min-w-0 flex-1 font-semibold">{record.job.name}</span>
      {back && updated && <Button size="sm" variant="outline" asChild><Link href={back}>Return to plan</Link></Button>}
      {historical && <span className="text-small text-ink-muted">
        {record.viewingLockedBy ? 'Locked by ' + record.viewingLockedBy : 'Draft'} · {record.viewingCreatedBy} · {dateTime(record.viewingCreatedAt)}
      </span>}
      {historical ? <Button size="sm" variant="outline" asChild><Link href={boxPath(record.id, search)}>View current</Link></Button>
        : record.locked && <StatusBadge tone="ok" dot={false} wrap><Lock className="size-3" /> Locked by {record.lockedBy}</StatusBadge>}
      <span className="text-ink-muted" data-testid="media-save-state" role="status">
        {historical ? 'History' : updated && readOnly ? 'View only' : status} · v{record.viewingVersion}
      </span>
    </LayoutRow>
    {error && <LayoutRow role="alert">
      <span className="text-small text-danger">{error}</span>
      {status === 'Conflict' ? <>
        <Button variant="outline" size="sm" onClick={() => open('reload')}>Reload</Button>
        <Button size="sm" onClick={recoverCopy} disabled={recovering}>Keep as a copy</Button>
      </> : <>
        <Button size="sm" variant="outline" onClick={() => void state.flush()}>Retry save</Button>
        <Button variant="ghost" size="sm" onClick={() => open('reload')}>Discard edits</Button>
      </>}
      {failure && <p className="text-small text-danger">{failure}</p>}
    </LayoutRow>}
    <div className="grid min-w-0 grid-cols-1 items-start gap-3 lg:grid-cols-3">
      <LayoutStack className="lg:col-span-2" space="related">
        <Card density="compact"><CardContent className="p-3">
          <MediaBoxView doc={doc} selectedId={itemId} selectedWireId={wireId} readOnly={readOnly} onSelect={select} onWireSelect={wiring}
            onMoveBend={(id, index, point) => change({ ...doc, connections: doc.connections.map(c => c.id === id
              ? { ...c, tested: false, points: c.points?.map((p, i) => i === index ? point : p) } : c) })}
            onMove={(id, x, y, z) => change({ ...doc, items: doc.items.map(i => i.id === id && !i.locked ? { ...i, x, y, z } : i) })} />
        </CardContent></Card>
        <LayoutRow space="tight">
          <Button surface="tool" onClick={() => switchTab('checks')} data-testid="media-fit-result">
            <StatusBadge tone={assessment.status === 'fits' ? 'ok' : assessment.status === 'conflict' ? 'danger' : 'warn'}>
              {assessment.status === 'fits' ? 'Fits' : assessment.status === 'conflict' ? 'Conflict' : 'Needs measurements'}
            </StatusBadge>
          </Button>
          <span className="flex-1" />
          {!readOnly && <>
            <Button size="sm" variant="ghost" iconOnly="always" aria-label="Undo" disabled={!state.canUndo} onClick={() => state.step(true)}><Undo2 /></Button>
            <Button size="sm" variant="ghost" iconOnly="always" aria-label="Redo" disabled={!state.canRedo} onClick={() => state.step(false)}><Redo2 /></Button>
            <Button size="sm" variant="outline" inset="compact" disabled={!doc.items.some(i => !i.locked)} onClick={() => open('arrange')}><WandSparkles /> Arrange</Button>
          </>}
        </LayoutRow>
      </LayoutStack>
      <Card density="compact"><CardContent className="p-3">
        <Tabs value={tab} onValueChange={switchTab}>
          <TabsList aria-label="Media box details" className="w-full">
            <TabsTrigger value="items" density="compact">Items</TabsTrigger>
            <TabsTrigger value="box" density="compact">Box</TabsTrigger>
            <TabsTrigger value="wiring" density="compact">Wiring</TabsTrigger>
            <TabsTrigger value="checks" density="compact">Checks</TabsTrigger>
          </TabsList>
          <TabsContent value="items">
            {item ? <MediaItemEditor key={item.id} doc={doc} item={item} library={library} readOnly={readOnly} change={change} select={select}
              connect={p => {
                const end = { itemId: item.id, portId: p.id };
                wiring(wireAt(doc, end)?.id ?? null, end);
              }} /> :
              <LayoutStack>
                <Button surface="row" onClick={() => switchTab('box')}>
                  <Box className="size-5 shrink-0 text-brand" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-control font-semibold">{doc.box.name}</span>
                    <span className="block text-label text-ink-muted">Interior · {interior(doc.box)}</span>
                  </span>
                  <ChevronRight className="size-4 text-ink-muted" />
                </Button>
                {doc.items.length ? <div className={groupedRows}>{doc.items.map((i, n) =>
                  <Button key={i.id} surface="detail-row" data-testid={'media-item-' + n} onClick={() => select(i.id)}>
                    <span className="text-label font-semibold tabular-nums text-brand">{n + 1}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-control font-semibold">{i.name}</span>
                      <span className="block text-label text-ink-muted">{dimensions(i)}{i.location ? ' · ' + i.location : ''}</span>
                    </span>
                    {i.locked && <Lock className="size-3" aria-label="Pinned" />}
                    <ChevronRight className="size-4 text-ink-muted" />
                  </Button>)}</div> :
                  <p className="text-small text-ink-muted">{readOnly ? 'No equipment in this version.' : 'Add an item to start placing equipment. Set the usable dimensions under Box.'}</p>}
                <Button size="sm" variant="ghost" tone="brand" onClick={() => wiring(null)}><Cable /> {doc.connections.length} connections</Button>
              </LayoutStack>}
          </TabsContent>
          <TabsContent value="box">
            <fieldset className="min-w-0" disabled={readOnly}>
              <LayoutStack>
                <MediaText label="Location or name" value={name} max={120} onChange={next => change(doc, next)} />
                <EnclosurePicker equipment={library.data?.equipment} box={doc.box} boxes={library.boxes} readOnly={readOnly} onPick={box => change({ ...doc, box })} />
                <LayoutStack space="tight">
                  <strong className="text-small">Usable interior before cover</strong>
                  <MeasurementFields spec={{ width: doc.box.usableWidth, height: doc.box.usableHeight, depth: doc.box.usableDepth }}
                    update={patch => change({ ...doc, box: { ...doc.box,
                      usableWidth: 'width' in patch ? patch.width : doc.box.usableWidth,
                      usableHeight: 'height' in patch ? patch.height : doc.box.usableHeight,
                      usableDepth: 'depth' in patch ? patch.depth : doc.box.usableDepth } })} />
                </LayoutStack>
                <NumberField label="Cover intrusion (in)" value={doc.box.coverDepth} onChange={coverDepth => change({ ...doc, box: { ...doc.box, coverDepth } })} />
                <MediaText label="Measurement source" max={2048} value={doc.box.source} onChange={source => change({ ...doc, box: { ...doc.box, source } })} />
                <details>
                  <DisclosureSummary>Outer dimensions and mounting</DisclosureSummary>
                  <LayoutStack space="related">
                    <MeasurementFields spec={doc.box} update={patch => change({ ...doc, box: { ...doc.box, ...patch } })} />
                    <MediaText label="Model" value={doc.box.model} onChange={model => change({ ...doc, box: { ...doc.box, model } })} />
                    <MediaText label="Mounting" value={doc.box.mounting} onChange={mounting => change({ ...doc, box: { ...doc.box, mounting } })} />
                    <MediaText label="Fasteners" value={doc.box.fastening} onChange={fastening => change({ ...doc, box: { ...doc.box, fastening } })} />
                  </LayoutStack>
                </details>
                {doc.box.notes && <p className="text-small text-ink-muted">{doc.box.notes}</p>}
                <NotesField label="Installation notes" value={doc.notes} onChange={notes => change({ ...doc, notes })} />
              </LayoutStack>
            </fieldset>
          </TabsContent>
          <TabsContent value="wiring">
            <MediaWiring key={endpoint?.portId ?? 'list'} doc={doc} change={change} readOnly={readOnly}
              selectedId={wireId} selectWire={wiring} select={select} endpoint={endpoint} />
          </TabsContent>
          <TabsContent value="checks">
            <MediaChecks doc={doc} assessment={assessment} inspect={issue => {
              if (issue.connectionId) wiring(issue.connectionId);
              else if (issue.itemId) select(issue.itemId);
              else switchTab('box');
            }} />
          </TabsContent>
        </Tabs>
      </CardContent></Card>
    </div>
    {dialog === 'add' && <MediaAdd doc={doc} library={library} onClose={() => open()} onAdd={add} />}
    {dialog && dialog !== 'add' && <Dialog open onOpenChange={o => { if (!o && !busy) open(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{{ history: 'Version history', duplicate: 'Duplicate media box', restore: 'Restore this version?', lock: 'Lock for install?', unlock: 'Unlock this box?', arrange: 'Auto-arrange equipment?', reload: 'Reload current version?' }[dialog]}</DialogTitle>
          <DialogDescription>{{ history: 'Open a saved version to inspect, copy or restore it.',
            duplicate: 'Keep the measurements and wiring. Assign project units separately on the new copy.',
            restore: 'Save version ' + record.viewingVersion + ' as the new current version. The existing history stays available.',
            lock: assessment.status === 'fits' ? 'This saves a read-only version for the crew. Only a manager can unlock it.' : 'Resolve fit conflicts and missing measurements in Checks first.',
            unlock: 'The crew will see an editable version. The locked drawing stays in history.',
            arrange: 'Pack movable items into available space. Pinned items stay in place. Check the wiring and clearances afterward.',
            reload: 'Discard unsaved edits and retrieve the current version.' }[dialog]}</DialogDescription>
        </DialogHeader>
        {dialog === 'duplicate' && <MediaText label="Name" value={copyName} max={120} onChange={setCopyName} />}
        {dialog === 'history' && (history.error ? <LoadError label="version history" retry={history.refetch} /> :
          <div className={groupedRows}>{history.data?.map(v => <Button disabled={v.version === record.viewingVersion}
            key={v.version} surface="detail-row" onClick={() => { open(); navigate(boxPath(record.id, search, v.version === record.version ? undefined : v.version)); }}>
            <span className="text-control font-semibold">v{v.version}</span>
            <span className="min-w-0 flex-1 text-small">{titleCase(v.action)} · {v.createdBy}<span className="block text-label text-ink-muted">{dateTime(v.createdAt)}</span></span>
            {v.lockedBy && <Lock className="size-3" aria-label="Locked for install" />}
            {v.version === record.version && <StatusBadge>Current</StatusBadge>}
          </Button>) ?? <p>Loading history…</p>}</div>)}
        {failure && <p role="alert" className="text-small text-danger">{failure}</p>}
        {dialog !== 'history' && <DialogFooter>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => open()}>Cancel</Button>
          <Button size="sm" disabled={busy || (dialog === 'duplicate' && !copyName.trim())} onClick={() => {
            if (dialog === 'arrange') { change(arrangeMediaBox(doc)); open(); }
            else if (dialog === 'reload') { state.discard(); window.location.reload(); }
            else if (dialog === 'lock' && assessment.status !== 'fits') { open(); switchTab('checks'); }
            else void action(dialog);
          }}>{dialog === 'lock' && assessment.status !== 'fits' ? 'Review checks' : titleCase(dialog)}</Button>
        </DialogFooter>}
      </DialogContent>
    </Dialog>}
    <MediaPrint record={record} doc={doc} name={name} assessment={assessment} saved={updated} />
  </LayoutStack>;
}

function MediaChecks({ doc, assessment, inspect }: {
  doc: MediaBoxDoc; assessment: MediaBoxAssessment; inspect: (issue: MediaBoxAssessment['issues'][number]) => void;
}) {
  const draws = doc.items.filter(i => i.kind === 'device' || i.kind === 'adapter');
  const total = (values: (number | undefined)[], unit: string) => {
    const known = values.filter((v): v is number => v != null);
    if (!known.length) return 'Unknown';
    return Number(known.reduce((a, v) => a + v, 0).toFixed(2)) + ' ' + unit + (known.length === values.length ? '' : ' · ' + (values.length - known.length) + ' unknown');
  };
  return <LayoutStack>
    <div className="grid grid-cols-2 gap-2 text-small">
      <p>Usable depth<br /><strong>{doc.box.usableDepth ? doc.box.usableDepth + ' in' : 'Unknown'}</strong></p>
      <p>Cover gap<br /><strong>{lidGap(doc)}</strong></p>
      <p>Load<br /><strong>{total(draws.map(i => i.watts), 'W')}</strong></p>
      <p>Heat estimate<br /><strong>{total(draws.map(i => i.btu ?? (i.watts != null ? i.watts * 3.412 : undefined)), 'BTU/h')}</strong></p>
      <p>Weight<br /><strong>{total(doc.items.map(i => i.weightLb), 'lb')}</strong></p>
      <p>Outlets<br /><strong>{total(doc.items.filter(i => i.kind === 'outlet' || i.outlets != null).map(i => i.outlets), 'outlets')}</strong></p>
    </div>
    <p className="text-small text-ink-muted">Fit uses entered dimensions. Verify clearances, mounting and heat on site.</p>
    <div className={groupedRows}>
      {assessment.issues.map((issue, i) =>
        <Button surface="detail-row" key={i} onClick={() => inspect(issue)}>
          <span className="flex-1 text-small">
            <span className={'block font-semibold ' + (issue.status === 'conflict' ? 'text-danger' : 'text-warn')}>{issue.status === 'unknown' ? 'Measurement needed' : titleCase(issue.status)}</span>
            {issue.message}
          </span>
          <ChevronRight className="size-4 shrink-0 text-ink-muted" />
        </Button>)}
      {!assessment.issues.length && <p className="p-3 text-small text-ok">No issues found.</p>}
    </div>
  </LayoutStack>;
}
