// The Layout editor (ported from the standalone app, same layout): a top bar (plan, save state, tools, undo/redo,
// zoom, layers, export), floors and rooms on the left, the plan in the middle, details and the device palette on the
// right. Desktop docks both panels; an iPad slides them over the plan; a phone gets a compact top bar, a dedicated
// tool bar, a card for the selection and bottom sheets for floors, devices and details.
import { useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { Link } from 'wouter';
import {
  ChevronDown, ChevronLeft, Download, Eye, Hand, Layers as LayersIcon, Minus, MousePointer2, MoreHorizontal, PanelLeft, PanelRight, PenLine, Plus, Redo2,
  RotateCw, Ruler, Scan, Spline, SquareDashed, Trash2, Undo2, Copy, Info, Maximize2, Minimize2, Grid2X2, X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTouchTablet } from '@/hooks/use-touch-tablet';
import { useSidebar } from '@/components/ui/sidebar';
import { NoGlass } from '@/components/ui/glass';
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { BottomSheet, useIsPhone } from '@/components/ds';
import { cn } from '@/lib/utils';
import { DEVICE_MAP, baseIconPt } from '@shared/layout/devices';
import { roomOf } from '@shared/layout/geometry';
import { IconPreview } from '../Prims';
import { plural } from '../api';
import { ed, getState, useEditor, type Layers, type SaveState, type Tool } from './store';
import PlanCanvas, { fitPlan, zoomPlan } from './PlanCanvas';
import FloorsPanel, { useUploader } from './FloorsPanel';
import InspectorPanel, { Inspector, Palette } from './InspectorPanel';
import AutoGenerate from './AutoGenerate';
import ExportDialog from './ExportDialog';

// On phones only the sheet body should scroll. A Vaul drawer extends below
// its visible bounds, so making the outer dialog scrollable moves the header too.
const phoneSheet = 'max-md:overflow-hidden! md:touch-pan-y';

const LAYERS: [keyof Layers, string][] = [
  ['rooms', 'Room outlines'], ['roomNames', 'Room names'], ['cables', 'Cable runs'], ['labels', 'Labels and cable lengths'], ['legend', 'Legend and title block'],
];

function useMedia(query: string) {
  const [on, setOn] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const f = () => setOn(m.matches);
    f();
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, [query]);
  return on;
}

export default function Editor({ backHref, jobName, onReload, onKeepMine }: { backHref: string; jobName: string | null; onReload: () => void; onKeepMine: () => void }) {
  const doc = useEditor((s) => s.doc);
  const floorId = useEditor((s) => s.floorId);
  const planName = useEditor((s) => s.planName);
  const tool = useEditor((s) => s.tool);
  const saveState = useEditor((s) => s.saveState);
  const conflict = useEditor((s) => s.conflict);
  const readOnly = useEditor((s) => s.readOnly);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const landscapePhone = useMedia('(pointer: coarse) and (orientation: landscape) and (max-height: 540px) and (max-width: 1023px)');
  const tablet = useTouchTablet();
  const [fullScreen, setFullScreen] = useState(false);
  const phone = useIsPhone() || landscapePhone;
  const wide = useMedia('(min-width: 1280px)'); // both panels docked
  const mid = useMedia('(min-width: 1024px)'); // the right panel docked
  const [generate, setGenerate] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [leftOpen, setLeftOpen] = useState(false);
  const [rightOpen, setRightOpen] = useState(false);
  const [sheet, setSheet] = useState<null | 'floors' | 'add' | 'details'>(null);

  useKeyboard();
  useEffect(() => {
    if (!tablet || (!fullScreen && !sheet)) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || (event.target as Element)?.closest('[role="dialog"],[role="menu"],[role="listbox"]')) return;
      setSheet(null);
      setFullScreen(false);
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [tablet, fullScreen, sheet]);

  if (!doc) return null;
  const floor = doc.floors.find((f) => f.id === floorId) || null;
  const openGenerator = () => { setSheet(null); setGenerate(true); };
  const generator = generate && floor && !readOnly && <AutoGenerate floor={floor} close={() => setGenerate(false)} />;
  const set = (t: Tool) => ed.setTool(t);
  const leftDocked = wide && !phone;
  const rightDocked = mid && !phone;

  const toolBtn = (t: Tool, label: string, icon: ComponentType<{ className?: string }>, key: string, title: string) => {
    const Icon = icon;
    const active = tool.kind === t.kind;
    return (
      <button type="button" title={title} aria-pressed={active} onClick={() => set(t)} data-testid={`tool-${t.kind}`}
        className={cn('inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[13px] font-semibold', active ? 'bg-brand-soft text-brand-ink' : 'text-ink hover:bg-surface-sunk')}>
        <Icon className="size-4" />
        <span className="hidden 2xl:inline">{label}</span>
        {key && <span className="hidden text-label font-normal text-ink-muted 2xl:inline">{key}</span>}
      </button>
    );
  };

  const layersMenu = (trigger: ReactNode) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        <DropdownMenuLabel className="text-small text-ink-muted">Show on the plan</DropdownMenuLabel>
        <LayerItems />
      </DropdownMenuContent>
    </DropdownMenu>
  );

  // ------------------------------------------------------------ phone
  if (phone) {
    return (
      <div className="relative flex h-full flex-col" data-testid="layout-editor" data-layout="phone">
        <header className="flex h-12 shrink-0 items-center gap-1 border-b border-line bg-surface px-1.5" data-glass-off="">
          <Link href={backHref} className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-ink-muted hover:bg-surface-sunk" aria-label="Back to plans" data-testid="link-editor-back">
            <ChevronLeft className="size-5" />
          </Link>
          <button type="button" className="flex min-w-0 flex-1 flex-col items-start text-left" onClick={() => setSheet('floors')} data-testid="button-phone-floor">
            <span className="w-full truncate text-[15px] font-semibold leading-5 text-ink">{planName}</span>
            <span className="flex max-w-full items-center gap-1 text-small leading-4 text-ink-muted">
              <span className="truncate">{floor?.name ?? 'No floors yet'}</span><ChevronDown className="size-3 shrink-0" />
            </span>
          </button>
          <SaveBadge state={saveState} readOnly={readOnly} compact />
          <Button type="button" variant="ghost" size="icon" className="shrink-0 text-brand disabled:opacity-40 [&_svg]:size-5" aria-label="Export PDF"
            disabled={!doc.floors.length} onClick={() => setExportOpen(true)} data-testid="button-export">
            <Download />
          </Button>
        </header>
        {conflict && <ConflictBar message={conflict.message} onReload={onReload} onKeepMine={onKeepMine} />}
        <main className="relative min-h-0 flex-1">
          {floor ? <PlanCanvas key={floor.id} floor={floor} /> : <EmptyPlan readOnly={readOnly} />}
          {tool.kind !== 'place' && <SelectionCard onDetails={() => setSheet('details')} />}
        </main>
        <PhoneToolbar onFloors={() => setSheet('floors')} onAdd={() => setSheet('add')} onDetails={() => setSheet('details')} />
        <NoGlass>
          <BottomSheet className={phoneSheet} open={sheet === 'floors'} onOpenChange={(o) => !o && setSheet(null)} title="Floors and rooms" testId="sheet-floors">
            <FloorsPanel phone onPicked={() => setSheet(null)} />
          </BottomSheet>
          <BottomSheet className={phoneSheet} open={sheet === 'add'} onOpenChange={(o) => !o && setSheet(null)} title="Add a device" description="Choose a device, then tap the plan to place it." testId="sheet-add">
            <Palette onGenerate={openGenerator} onPicked={() => setSheet(null)} />
          </BottomSheet>
          <BottomSheet className={phoneSheet} open={sheet === 'details'} onOpenChange={(o) => !o && setSheet(null)} title="Details" testId="sheet-details">
            <div className="-mt-3 [&>section]:px-1"><Inspector /></div>
          </BottomSheet>
        </NoGlass>
        {generator}
        {exportOpen && <ExportDialog open={exportOpen} onOpenChange={setExportOpen} />}
      </div>
    );
  }

  // A tablet keeps the drawing mounted at full width. Neither panel resizes it.
  if (tablet) {
    const close = () => setSheet(null);
    const drawing = ['room', 'cable', 'calibrate'].includes(tool.kind);
    const button = 'inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-ink hover:bg-surface-sunk active:bg-brand-soft disabled:opacity-35';
    const panelContent = 'mt-0 min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-b-2xl [&_input]:text-base! [&_textarea]:text-base!';
    const right = sheet === 'add' || sheet === 'details';
    return (
      <div className="relative flex h-full min-w-0 flex-col bg-surface-sunk" data-testid="layout-editor" data-layout="tablet">
        {!fullScreen && (
          <header className="flex h-14 shrink-0 items-center gap-1 border-b border-line bg-surface px-3" data-glass-off="" data-testid="tablet-toolbar">
            <button type="button" className="flex h-11 max-w-[25%] shrink-0 items-center gap-2 rounded-xl bg-brand-soft px-3 text-left text-brand-ink"
              aria-expanded={sheet === 'floors'} onClick={() => setSheet(sheet === 'floors' ? null : 'floors')} data-testid="button-toggle-floors">
              <LayersIcon className="size-5 shrink-0" />
              <span className="min-w-0">
                <span className="block text-label leading-4">Floors</span>
                <span className="block truncate text-[15px] font-semibold leading-5">{floor?.name ?? 'Add a floor'}</span>
              </span>
              <ChevronDown className="size-4 shrink-0" />
            </button>
            <div className="min-w-0 flex-1 pl-2">
              <div className="truncate text-[14px] font-semibold text-ink" data-testid="text-plan-name">{planName}</div>
              <SaveBadge state={saveState} readOnly={readOnly} />
            </div>
            <nav className="flex shrink-0 items-center gap-0.5 [&>button]:size-11 [&>button>svg]:size-5" aria-label="Plan tools">
              {!readOnly && <>
                <IconBtn label="Select" icon={MousePointer2} active={tool.kind === 'select'} onClick={() => set({ kind: 'select' })} testId="tool-select" />
                <IconBtn label="Pan" icon={Hand} active={tool.kind === 'pan'} onClick={() => set({ kind: 'pan' })} testId="tool-pan" />
                <DropdownMenu>
                  <DropdownMenuTrigger className={cn(button, drawing && 'bg-brand-soft text-brand-ink')} aria-label="Draw" data-testid="button-tablet-draw">
                    <PenLine className="size-5" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="center" className="min-w-44">
                    <DrawItems />
                  </DropdownMenuContent>
                </DropdownMenu>
                <div className="mx-1 h-5 w-px bg-line" />
                <IconBtn label="Undo" icon={Undo2} disabled={!canUndo} onClick={() => ed.undo()} testId="button-undo" />
                <IconBtn label="Redo" icon={Redo2} disabled={!canRedo} onClick={() => ed.redo()} testId="button-redo" />
                <div className="mx-1 h-5 w-px bg-line" />
              </>}
              <IconBtn label="Fit the plan" icon={Scan} onClick={fitPlan} testId="button-fit" />
              {layersMenu(<Button type="button" variant="ghost" size="icon" aria-label="Layers" data-testid="button-layers"><Eye /></Button>)}
              <IconBtn label="Details and devices" icon={PanelRight} active={right} onClick={() => setSheet(right ? null : 'details')} testId="button-toggle-details" />
              <IconBtn label="Full screen" icon={Maximize2} onClick={() => { close(); setFullScreen(true); }} testId="button-fullscreen" />
              <TabletMore backHref={backHref} onExport={() => { close(); setExportOpen(true); }} canExport={!!floor} />
            </nav>
          </header>
        )}
        {conflict && <ConflictBar message={conflict.message} onReload={onReload} onKeepMine={onKeepMine} />}
        <main className="relative min-h-0 flex-1" data-glass-off="">
          {floor ? <PlanCanvas key={floor.id} floor={floor} reserveDrawerEdge /> : <EmptyPlan readOnly={readOnly} />}
          {fullScreen ? (
            <button type="button" className={cn(button, 'absolute right-3 top-3 z-20 border border-line bg-surface shadow-sheet')}
              aria-label="Show tools" onClick={() => setFullScreen(false)} data-testid="button-show-tools">
              <Minimize2 className="size-5" />
            </button>
          ) : (
            <>
              {sheet === 'floors' && (
                <>
                  <button type="button" aria-label="Close floors" className="absolute inset-0 z-10" onClick={close} />
                  <aside aria-label="Floors and rooms" className="absolute left-3 top-2 z-20 max-h-[calc(100%-1rem)] w-80 overflow-y-auto overscroll-contain rounded-2xl border border-line bg-surface px-4 shadow-sheet">
                    <FloorsPanel phone onPicked={close} />
                  </aside>
                </>
              )}
              {right && (
                <Tabs asChild value={sheet} onValueChange={(tab) => setSheet(tab === 'add' ? 'add' : 'details')}>
                  <aside aria-label="Details and devices" className="absolute inset-y-2 right-2 z-20 flex w-80 flex-col rounded-2xl border border-line bg-surface shadow-sheet" data-testid="tablet-panel">
                    <div className="flex items-center gap-1 border-b border-line p-2">
                      {readOnly ? <h2 className="flex-1 text-center text-sm font-semibold">Details</h2> : (
                        <TabsList aria-label="Plan panel" className="h-11 flex-1 gap-1 p-0">
                          <TabsTrigger value="add" className="h-11 flex-1">Devices</TabsTrigger>
                          <TabsTrigger value="details" className="h-11 flex-1">Details</TabsTrigger>
                        </TabsList>
                      )}
                      <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0 [&_svg]:size-5" aria-label="Close panel" onClick={close}><X /></Button>
                    </div>
                    {readOnly ? <div className={panelContent}><Inspector /></div> : (
                      <>
                        <TabsContent value="add" className={panelContent}><div className="p-2"><Palette onGenerate={openGenerator} onPicked={close} /></div></TabsContent>
                        <TabsContent value="details" className={panelContent}><Inspector /></TabsContent>
                      </>
                    )}
                  </aside>
                </Tabs>
              )}
              {!sheet && !readOnly && floor && (
                <Button type="button" size="action" className="absolute bottom-5 right-5 z-10 h-12 px-5 active:scale-95 [&_svg]:size-5"
                  aria-label="Add a device" onClick={() => setSheet('add')} data-testid="button-tablet-add">
                  <Plus /> Add
                </Button>
              )}
              {!sheet && tool.kind !== 'place' && !drawing && <SelectionCard onDetails={() => setSheet('details')} />}
            </>
          )}
          {!sheet && tool.kind === 'place' && (
            <div className="absolute bottom-5 left-1/2 -translate-x-1/2"><PlacementBar /></div>
          )}
        </main>
        {generator}
        {exportOpen && <ExportDialog open={exportOpen} onOpenChange={setExportOpen} />}
      </div>
    );
  }

  // ------------------------------------------------------------ desktop
  return (
    <div className="flex h-full flex-col" data-testid="layout-editor" data-layout={leftDocked ? 'desktop' : 'tablet'}>
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-line bg-surface px-2" data-glass-off="">
        <Link href={backHref} className="inline-flex h-8 shrink-0 items-center gap-0.5 rounded-lg pl-1 pr-2 text-small text-ink-muted hover:bg-surface-sunk hover:text-ink" data-testid="link-editor-back">
          <ChevronLeft className="size-4" /> Plans
        </Link>
        {!leftDocked && (
          <IconBtn label="Floors and rooms" icon={PanelLeft} active={leftOpen} onClick={() => setLeftOpen((o) => !o)} testId="button-toggle-floors" />
        )}
        <div className="mx-1 min-w-0 max-w-64 shrink">
          <div className="truncate text-[14px] font-semibold leading-5 text-ink" title={planName} data-testid="text-plan-name">{planName}</div>
          {jobName && <div className="truncate text-label text-ink-muted">{jobName}</div>}
        </div>
        <SaveBadge state={saveState} readOnly={readOnly} />
        <div className="mx-1 h-5 w-px shrink-0 bg-line" />
        <nav className="flex shrink-0 items-center gap-0.5" aria-label="Tools">
          {toolBtn({ kind: 'select' }, 'Select', MousePointer2, 'V', readOnly ? 'Look at a device (V)' : 'Select (V) · Drag the background to pan · Shift-drag to select multiple devices')}
          {toolBtn({ kind: 'pan' }, 'Pan', Hand, 'H', 'Pan the plan (H, or hold Space)')}
          {!readOnly && toolBtn({ kind: 'room' }, 'Room', SquareDashed, '', 'Draw a room outline')}
          {!readOnly && toolBtn({ kind: 'cable' }, 'Cable', Spline, '', 'Draw a cable run')}
          {!readOnly && toolBtn({ kind: 'calibrate' }, 'Scale', Ruler, '', 'Set the drawing scale from a known length')}
        </nav>
        {!readOnly && (
          <>
            <div className="mx-1 h-5 w-px shrink-0 bg-line" />
            <IconBtn label="Undo (Ctrl+Z)" icon={Undo2} disabled={!canUndo} onClick={() => ed.undo()} testId="button-undo" />
            <IconBtn label="Redo (Ctrl+Shift+Z)" icon={Redo2} disabled={!canRedo} onClick={() => ed.redo()} testId="button-redo" />
          </>
        )}
        <div className="flex-1" />
        <IconBtn label="Zoom out" icon={Minus} onClick={() => zoomPlan(1 / 1.25)} />
        <IconBtn label="Fit the plan (F)" icon={Scan} onClick={fitPlan} testId="button-fit" />
        <IconBtn label="Zoom in" icon={Plus} onClick={() => zoomPlan(1.25)} />
        {layersMenu(
          <button type="button" aria-label="Layers" className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-[13px] font-semibold text-ink hover:bg-surface-sunk" data-testid="button-layers">
            <LayersIcon className="size-4" /><span className="hidden xl:inline">Layers</span>
          </button>,
        )}
        {!rightDocked && (
          <IconBtn label="Details and devices" icon={PanelRight} active={rightOpen} onClick={() => setRightOpen((o) => !o)} testId="button-toggle-details" />
        )}
        <Button size="sm" className="ml-1" disabled={!doc.floors.length} onClick={() => setExportOpen(true)} data-testid="button-export"><Download /> Export PDF</Button>
      </header>
      {conflict && <ConflictBar message={conflict.message} onReload={onReload} onKeepMine={onKeepMine} />}
      {readOnly && (
        <div className="flex shrink-0 items-center gap-2 border-b border-line bg-surface-sunk px-3 py-1.5 text-small text-ink-muted" data-testid="bar-read-only">
          <Eye className="size-4" /> View only: tap a device to see what it is. Export makes the tech or client PDF.
        </div>
      )}

      <div className="relative flex min-h-0 flex-1">
        {(leftDocked || leftOpen) && (
          <aside className={cn('w-64 shrink-0 overflow-y-auto overscroll-contain border-r border-line bg-surface',
            !leftDocked && 'absolute inset-y-0 left-0 z-20 w-72 shadow-sheet')}>
            <FloorsPanel onPicked={() => !leftDocked && setLeftOpen(false)} />
          </aside>
        )}
        <main className="relative min-w-0 flex-1">
          {floor ? <PlanCanvas key={floor.id} floor={floor} /> : <EmptyPlan readOnly={readOnly} />}
        </main>
        {(rightDocked || rightOpen) && (
          <aside className={cn('w-72 shrink-0 overflow-y-auto overscroll-contain border-l border-line bg-surface',
            !rightDocked && 'absolute inset-y-0 right-0 z-20 w-80 shadow-sheet')}>
            <InspectorPanel onGenerate={openGenerator} />
          </aside>
        )}
      </div>
      {generator}
      {exportOpen && <ExportDialog open={exportOpen} onOpenChange={setExportOpen} />}
    </div>
  );
}

function TabletMore({ backHref, onExport, canExport }: { backHref: string; onExport: () => void; canExport: boolean }) {
  const { setOpenMobile } = useSidebar();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="inline-flex size-11 items-center justify-center rounded-xl text-ink hover:bg-surface-sunk" aria-label="More" data-testid="button-tablet-more">
        <MoreHorizontal className="size-5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuItem disabled={!canExport} onSelect={onExport} data-testid="button-export"><Download /> Export PDF</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => zoomPlan(1.25)}><Plus /> Zoom in</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => zoomPlan(1 / 1.25)}><Minus /> Zoom out</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => setOpenMobile(true)}><Grid2X2 /> Open apps</DropdownMenuItem>
        <DropdownMenuItem asChild><Link href={backHref} data-testid="link-editor-back"><ChevronLeft /> Back to plans</Link></DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function LayerItems() {
  const layers = useEditor((s) => s.layers);
  return (
    <>
      {LAYERS.map(([k, label]) => (
        <DropdownMenuCheckboxItem key={k} checked={layers[k]} onSelect={(e) => e.preventDefault()} onCheckedChange={(v) => ed.setLayers({ [k]: v === true })} data-testid={`layer-${k}`}>
          {label}
        </DropdownMenuCheckboxItem>
      ))}
    </>
  );
}

function IconBtn({ label, icon: Icon, onClick, disabled, active, testId }: { label: string; icon: ComponentType<{ className?: string }>; onClick: () => void; disabled?: boolean; active?: boolean; testId?: string }) {
  return (
    <Button type="button" variant="ghost" size="icon" title={label} aria-label={label} onClick={onClick} disabled={disabled} aria-pressed={active} data-testid={testId}
      className={cn('size-8 shrink-0 text-ink disabled:opacity-35', active && 'bg-brand-soft text-brand-ink')}>
      <Icon />
    </Button>
  );
}

function SaveBadge({ state, readOnly, compact }: { state: SaveState; readOnly: boolean; compact?: boolean }) {
  if (readOnly) return compact ? null : <span className="shrink-0 rounded-md bg-surface-sunk px-1.5 py-0.5 text-label text-ink-muted">View only</span>;
  const map: Record<SaveState, [string, string]> = {
    saved: ['Saved', 'text-ink-muted'],
    saving: ['Saving…', 'text-ink-muted'],
    dirty: ['Unsaved', 'text-warn'],
    error: ['Not saved, retrying', 'text-danger'],
    conflict: ['Not saved', 'text-danger'],
  };
  const [t, c] = map[state];
  return <span className={cn('shrink-0 whitespace-nowrap text-label', c, compact && state === 'saved' && 'sr-only')} data-testid="text-save-state" data-state={state}>{t}</span>;
}

function ConflictBar({ message, onReload, onKeepMine }: { message: string; onReload: () => void; onKeepMine: () => void }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-warn-soft px-3 py-2 text-small text-ink" role="alert" data-testid="bar-conflict">
      <span className="min-w-0 flex-[1_1_9rem] [overflow-wrap:anywhere]">{message} Your latest changes are not saved yet.</span>
      <div className="ml-auto flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="outline" onClick={onReload} data-testid="button-conflict-reload">Load their version</Button>
        <Button size="sm" variant="secondary" onClick={onKeepMine} data-testid="button-conflict-keep">Keep mine</Button>
      </div>
    </div>
  );
}

function EmptyPlan({ readOnly }: { readOnly: boolean }) {
  const up = useUploader();
  return (
    <div className="flex h-full justify-center overflow-y-auto bg-surface-sunk p-4">
      <div className="my-auto max-w-sm text-center">
        <div className="mb-1 text-heading text-ink">{readOnly ? 'No floor plans yet' : 'Add the floor plans to start'}</div>
        <p className="text-small text-ink-muted">
          {readOnly ? 'A project manager uploads the plan PDFs for this job.' : 'Every page of each PDF becomes a floor you can rename. Scanned PDFs are fine.'}
        </p>
        {!readOnly && (
          <label className="mt-4 inline-flex">
            <input type="file" accept="application/pdf,.pdf" multiple className="sr-only" data-testid="input-plan-pdf-empty"
              onChange={(e) => { void up.onFiles(e.target.files ? Array.from(e.target.files) : null); e.target.value = ''; }} />
            <span className="btn-primary inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-4 text-[14px] font-semibold">{up.busy ? 'Uploading…' : 'Choose plan PDFs'}</span>
          </label>
        )}
        {up.status && <p className="mt-2 text-small text-ink-muted">{up.status}</p>}
        {up.error && <p className="mt-2 text-small text-danger">{up.error}</p>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------ phone pieces

function PlacementBar() {
  const tool = useEditor((s) => s.tool);
  const placing = tool.kind === 'place' ? DEVICE_MAP[tool.type] : null;
  if (!placing) return null;
  return (
    <div className="flex max-w-full items-center gap-2 rounded-xl bg-surface py-1 pl-2.5 pr-1 text-small shadow-sheet" data-testid="bar-placing">
      <IconPreview def={placing} size={18} /> <span className="truncate font-semibold">{placing.name}</span><span className="shrink-0 text-ink-muted">tap a blank spot</span>
      <Button size="sm" variant="outline" onClick={() => ed.setTool({ kind: 'select' })}>Done</Button>
    </div>
  );
}

function DrawItems() {
  return (
    <>
      <DropdownMenuItem onSelect={() => ed.setTool({ kind: 'room' })}><SquareDashed /> Room outline</DropdownMenuItem>
      <DropdownMenuItem onSelect={() => ed.setTool({ kind: 'cable' })}><Spline /> Cable run</DropdownMenuItem>
      <DropdownMenuItem onSelect={() => ed.setTool({ kind: 'calibrate' })}><Ruler /> Scale</DropdownMenuItem>
    </>
  );
}

function PhoneToolbar({ onFloors, onAdd, onDetails }: { onFloors: () => void; onAdd: () => void; onDetails: () => void }) {
  const tool = useEditor((s) => s.tool);
  const readOnly = useEditor((s) => s.readOnly);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const btn = 'inline-flex h-11 flex-col items-center justify-center gap-0.5 rounded-xl text-[12px] font-medium leading-3 text-ink active:bg-surface-sunk disabled:opacity-35';
  return (
    <div data-phone-tools="" className="flex shrink-0 flex-col items-center gap-1 bg-surface-sunk px-2 pb-2" data-glass-off="">
      <PlacementBar />
      <div role="group" aria-label="Plan tools" className={cn('grid w-full gap-0.5 rounded-2xl border border-line bg-surface p-1 shadow-sheet', readOnly ? 'max-w-48 grid-cols-3' : 'max-w-sm grid-cols-6')} data-tool-captions="" data-testid="phone-toolbar">
        <button type="button" className={btn} onClick={onFloors} data-testid="button-phone-floors"><PanelLeft className="size-5" />Floors</button>
        {!readOnly && <button type="button" className={btn} onClick={onAdd} data-testid="button-phone-add"><Plus className="size-5" />Add</button>}
        {!readOnly && (
          <DropdownMenu>
            <DropdownMenuTrigger className={cn(btn, ['room', 'cable', 'calibrate'].includes(tool.kind) && 'bg-brand-soft text-brand-ink')} data-testid="button-phone-draw">
              <PenLine className="size-5" />Draw
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="center">
              <DrawItems />
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {!readOnly && <button type="button" className={btn} disabled={!canUndo} onClick={() => ed.undo()} data-testid="button-undo"><Undo2 className="size-5" />Undo</button>}
        <button type="button" className={btn} onClick={fitPlan} data-testid="button-fit"><Scan className="size-5" />Fit</button>
        <DropdownMenu>
          <DropdownMenuTrigger className={btn} data-testid="button-phone-more"><MoreHorizontal className="size-5" />More</DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="end" className="min-w-56">
            <DropdownMenuItem onSelect={onDetails}><Info /> Plan details</DropdownMenuItem>
            {!readOnly && <DropdownMenuItem disabled={!canRedo} onSelect={() => ed.redo()}><Redo2 /> Redo</DropdownMenuItem>}
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-small text-ink-muted">Show on the plan</DropdownMenuLabel>
            <LayerItems />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

/** What is selected, with the quick actions a thumb needs; Details opens everything else. */
function SelectionCard({ onDetails }: { onDetails: () => void }) {
  const doc = useEditor((s) => s.doc)!;
  const sel = useEditor((s) => s.sel);
  const readOnly = useEditor((s) => s.readOnly);
  const devices = doc.devices.filter((d) => sel.devices.includes(d.id));
  const room = sel.room ? doc.rooms.find((r) => r.id === sel.room) : null;
  const cable = sel.cable ? doc.cables.find((c) => c.id === sel.cable) : null;
  if (!devices.length && !room && !cable) return null;
  const first = devices[0];
  const def = first ? DEVICE_MAP[first.type] : null;
  const floor = first ? doc.floors.find((f) => f.id === first.floorId) : null;
  const title = first ? (devices.length === 1 ? def?.name : plural(devices.length, 'device')) : room ? room.name : cable?.label || 'Cable run';
  const meta = first && devices.length === 1
    ? [first.label, roomOf(first, doc.rooms)?.name ?? 'Not in a room', first.status === 'done' ? 'Installed' : null].filter(Boolean).join(' · ')
    : room ? 'Room' : cable ? 'Cable run' : '';
  const ids = devices.map((d) => d.id);
  const act = 'text-ink active:bg-surface-sunk [&_svg]:size-[18px]';
  return (
    <div className="absolute inset-x-2 bottom-2 z-10 mx-auto flex max-w-lg items-center gap-2 rounded-2xl border border-line bg-surface p-2 shadow-sheet" data-glass-off="" data-testid="card-selection">
      {def && <IconPreview def={def} size={26} />}
      <button type="button" className="min-w-0 flex-1 text-left" onClick={onDetails}>
        <span className="block truncate text-[15px] font-semibold leading-5">{title}</span>
        {meta && <span className="block truncate text-small text-ink-muted">{meta}</span>}
        {first && devices.length === 1 && first.note && readOnly && <span className="block truncate text-small">{first.note}</span>}
      </button>
      {!readOnly && first && (
        <>
          <Button type="button" variant="ghost" size="icon" className={act} aria-label="Rotate 90°" onClick={() => ed.updateDevices(ids, (d) => { d.rot = (d.rot + 90) % 360; })} data-testid="button-card-rotate"><RotateCw /></Button>
          <Button type="button" variant="ghost" size="icon" className={act} aria-label="Duplicate" onClick={() => ed.duplicateSelection(floor ? baseIconPt(floor.widthPt, doc.iconScale) * 0.7 : 12)}><Copy /></Button>
        </>
      )}
      {!readOnly && <Button type="button" variant="ghost" size="icon" className={cn(act, 'text-danger')} aria-label="Delete" onClick={() => ed.deleteSelection()} data-testid="button-card-delete"><Trash2 /></Button>}
      <Button type="button" variant="ghost" size="icon" className={act} aria-label="Details" onClick={onDetails} data-testid="button-card-details"><Info /></Button>
    </div>
  );
}

// ------------------------------------------------------------ keyboard shortcuts (LAY-42)

function useKeyboard() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || (e.target as HTMLElement)?.closest('input,textarea,select,[contenteditable],[role="dialog"],[role="menu"],[role="listbox"]')) return;
      const st = getState();
      if (!st.doc) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (k === 'f' && !mod) return fitPlan();
      if (k === 'h' && !mod) return ed.setTool({ kind: 'pan' });
      if (k === 'v' && !mod) return ed.setTool({ kind: 'select' });
      if (k === 'escape') { ed.setTool({ kind: st.readOnly ? 'pan' : 'select' }); ed.clearSel(); return; }
      if (st.readOnly) return;
      if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) ed.redo(); else ed.undo(); return; }
      if (mod && k === 'y') { e.preventDefault(); ed.redo(); return; }
      if (mod && k === 'd') {
        e.preventDefault();
        const f = st.doc.floors.find((x) => x.id === st.floorId);
        ed.duplicateSelection(f ? baseIconPt(f.widthPt, st.doc.iconScale) * 0.7 : 12);
        return;
      }
      if (mod && k === 'a') {
        e.preventDefault();
        ed.setSel({ devices: st.doc.devices.filter((d) => d.floorId === st.floorId).map((d) => d.id) });
        return;
      }
      if (mod) return;
      if (k === 'delete' || k === 'backspace') { e.preventDefault(); ed.deleteSelection(); return; }
      const ids = st.sel.devices;
      if (!ids.length) return;
      if (k === 'r') {
        const delta = e.shiftKey ? -90 : 90;
        ed.updateDevices(ids, (d) => { d.rot = (((d.rot + delta) % 360) + 360) % 360; });
      }
      if (k === '[' || k === ']') {
        const f = k === ']' ? 1.1 : 1 / 1.1;
        ed.updateDevices(ids, (d) => { d.size = Math.min(6, Math.max(0.2, +(d.size * f).toFixed(3))); });
      }
      const arrows: Record<string, [number, number]> = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] };
      const a = arrows[k];
      if (a) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        ed.updateDevices(ids, (d) => { d.x += a[0] * step; d.y += a[1] * step; });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
