// The Layout editor (ported from the standalone app, same layout): a top bar (plan, save state, tools, undo/redo,
// zoom, layers, export), floors and rooms on the left, the plan in the middle, details and the device palette on the
// right. Desktop docks both panels; an iPad slides them over the plan; a phone gets a compact top bar, a dedicated
// tool bar, a card for the selection and bottom sheets for floors, devices and details.
import { LayoutRow } from '@/components/ui/layout-stack';
import { Input } from '@/components/ui/input';
import { useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { Link } from 'wouter';
import {
  Bug, ChevronDown, ChevronLeft, Download, Eye, Hand, Layers as LayersIcon, Minus, MousePointer2, MoreHorizontal, PanelLeft, PanelRight, PenLine, Plus, Redo2,
  RotateCw, Ruler, Save, Scan, Spline, SquareDashed, Tag, Trash2, Undo2, Copy, Info, Maximize2, Minimize2, Grid2X2, X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTouchTablet } from '@/hooks/use-touch-tablet';
import { useSidebar } from '@/components/ui/sidebar';
import { NoGlass } from '@/components/ui/glass';
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { BottomSheet, useIsPhone } from '@/components/ds';
import { cn } from '@/lib/utils';
import { DEVICE_MAP, baseIconPt } from '@shared/layout/devices';
import { roomOf } from '@shared/layout/geometry';
import { IconPreview } from '../Prims';
import { plural, useLayoutAccess } from '../api';
import { planStatus, usePlanVersions, type EditorRevision } from '../PlanVersions';
import { reportBug } from '@/shell/ReportBugButton';
import { ed, getState, useEditor, type Layers, type SaveState, type Tool } from './store';
import { DeviceFilter, FilterWarning } from './DeviceFilter';
import PlanCanvas, { fitPlan, zoomPlan } from './PlanCanvas';
import FloorsPanel, { useUploader } from './FloorsPanel';
import InspectorPanel, { Inspector, Palette } from './InspectorPanel';
import AutoGenerate from './AutoGenerate';
import ExportDialog from './ExportDialog';

// On phones only the sheet body should scroll. A Vaul drawer extends below
// its visible bounds, so making the outer dialog scrollable moves the header too.
const phoneSheet = 'max-md:overflow-hidden! md:touch-pan-y';

const LAYERS: [Exclude<keyof Layers, 'labels'>, string][] = [
  ['rooms', 'Room outlines'], ['roomNames', 'Room names'], ['cables', 'Cable runs'], ['legend', 'Legend and title block'],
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

const rackReturn = (href: string) => href.startsWith('~/rack-builder/');

export default function Editor({ plan, autosave, backHref, jobName, onReload, onKeepMine }: EditorRevision & { backHref: string; jobName: string | null; onReload: () => void; onKeepMine: () => void }) {
  const { canEdit } = useLayoutAccess();
  const revisions = usePlanVersions(plan, autosave);
  const conflict = useEditor((s) => s.conflict);
  const status = conflict ? 'draft' : plan.status ?? 'current';
  const titlePrefix = status === 'current' ? plan.issued ? 'Issued · ' : '' : planStatus[status] + ' · ';
  const doc = useEditor((s) => s.doc);
  const floorId = useEditor((s) => s.floorId);
  const planName = useEditor((s) => s.planName);
  const tool = useEditor((s) => s.tool);
  const saveState = useEditor((s) => s.saveState);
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
    const details = () => {
      if (phone || tablet) {
        setSheet('details');
        setFullScreen(false);
      } else if (!mid) setRightOpen(true);
    };
    if (getState().sel.devices.length && new URLSearchParams(window.location.search).has('deviceId')) details();
    const placePlate = () => {
      setSheet(null);
      setRightOpen(false);
    };
    window.addEventListener('layout-device-details', details);
    window.addEventListener('layout-place-plate', placePlate);
    return () => {
      window.removeEventListener('layout-device-details', details);
      window.removeEventListener('layout-place-plate', placePlate);
    };
  }, [phone, tablet, mid]);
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
      <Button surface="tool" type="button" title={title} aria-pressed={active} onClick={() => set(t)} data-testid={`tool-${t.kind}`}
        className={t.kind === 'select' || t.kind === 'pan' ? undefined : '@max-2xl:hidden'}>
        <Icon className="size-4" />
        <span className="hidden 2xl:@7xl:inline">{label}</span>
        {key && <span className="hidden text-label font-normal text-ink-muted 2xl:@7xl:inline">{key}</span>}
      </Button>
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
          <Link href={backHref} className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-ink-muted hover:bg-surface-sunk" aria-label={rackReturn(backHref) ? 'Back to wiring' : 'Back to plans'} data-testid="link-editor-back">
            <ChevronLeft className="size-5" />
          </Link>
          <Button surface="item" type="button" className="flex flex-col items-start" onClick={() => setSheet('floors')} data-testid="button-phone-floor">
            <span className="w-full truncate text-[15px] font-semibold leading-5 text-ink">{titlePrefix}{planName}</span>
            <span className="flex max-w-full items-center gap-1 text-small leading-4 text-ink-muted">
              <span className="truncate">{floor?.name ?? 'No floors yet'}</span><ChevronDown className="size-3 shrink-0" />
            </span>
          </Button>
          <SaveBadge state={saveState} readOnly={readOnly} compact />
          {floor && <><DeviceFilter /><LabelMenu /></>}
          <Button type="button" variant="ghost" size="icon" tone="brand" aria-label="Export PDF"
            disabled={!doc.floors.length} onClick={() => setExportOpen(true)} data-testid="button-export">
            <Download />
          </Button>
        </header>
        {floor && <FilterWarning />}
        {conflict && <ConflictBar message={conflict.message} onCopy={revisions.copy} onReload={onReload} onKeepMine={conflict.issued ? undefined : onKeepMine} />}
        <main className="relative min-h-0 flex-1">
          {floor ? <PlanCanvas key={floor.id} floor={floor} /> : <EmptyPlan readOnly={readOnly} />}
          {tool.kind !== 'place' && <SelectionCard onDetails={() => setSheet('details')} />}
        </main>
        <PhoneToolbar versions={canEdit ? revisions : undefined} onFloors={() => setSheet('floors')} onAdd={() => setSheet('add')} onDetails={() => setSheet('details')} />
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
        {revisions.dialog}
        {exportOpen && <ExportDialog status={status} open={exportOpen} onOpenChange={setExportOpen} />}
      </div>
    );
  }

  // A tablet keeps the drawing mounted at full width. Neither panel resizes it.
  if (tablet) {
    const close = () => setSheet(null);
    const drawing = ['room', 'cable', 'calibrate'].includes(tool.kind);
    const panelContent = 'mt-0 min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-b-2xl [&_input]:text-base! [&_textarea]:text-base!';
    const right = sheet === 'add' || sheet === 'details';
    return (
      <div className="@container relative flex h-full min-w-0 flex-col bg-surface-sunk" data-testid="layout-editor" data-layout="tablet">
        {!fullScreen && (
          <header className="flex h-14 shrink-0 items-center gap-1 border-b border-line bg-surface px-3" data-glass-off="" data-testid="tablet-toolbar">
            <Button size="row" variant="secondary" type="button" className={cn('max-w-[25%] shrink-0 gap-2 text-left', !readOnly && '@max-5xl:max-w-36 @max-3xl:aspect-square')}
              title={floor?.name ?? 'Add a floor'}
              aria-expanded={sheet === 'floors'} onClick={() => setSheet(sheet === 'floors' ? null : 'floors')} data-testid="button-toggle-floors">
              <LayersIcon />
              <span className={cn('min-w-0', !readOnly && '@max-3xl:sr-only')}>
                <span className="block text-label leading-4">Floors</span>
                <span className="block truncate text-[15px] font-semibold leading-5">{floor?.name ?? 'Add a floor'}</span>
              </span>
              <ChevronDown className={readOnly ? undefined : '@max-3xl:hidden'} />
            </Button>
            <div className="min-w-24 flex-1 pl-2">
              <div className="truncate text-[14px] font-semibold text-ink" title={planName} data-testid="text-plan-name">{titlePrefix}{planName}</div>
              <SaveBadge state={saveState} readOnly={readOnly} />
            </div>
            {/* The filter and Labels share this row with the drawing tools. Fit the
                controls to the available text scale without reducing canvas height. */}
            <nav className={cn('-mx-1 flex min-w-0 items-center gap-0.5 overflow-x-auto p-1',
              !readOnly && '@max-5xl:[&>[data-action-surface=tool-icon]]:size-control-standard @max-3xl:[&>[data-action-surface=tool-icon]]:size-control-compact',
            )} aria-label="Plan tools">
              {!readOnly && <>
                <Button type="button" surface="tool-icon" title="Select" aria-label="Select" aria-pressed={tool.kind === 'select'} onClick={() => set({ kind: 'select' })} data-testid="tool-select"><MousePointer2 /></Button>
                <Button type="button" surface="tool-icon" title="Pan" aria-label="Pan" aria-pressed={tool.kind === 'pan'} onClick={() => set({ kind: 'pan' })} data-testid="tool-pan"><Hand /></Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button type="button" surface="tool-icon" aria-pressed={drawing} aria-label="Draw" data-testid="button-tablet-draw"><PenLine /></Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="center" className="min-w-44">
                    <DrawItems />
                  </DropdownMenuContent>
                </DropdownMenu>
                <div className="mx-1 h-5 w-px bg-line" />
                <Button type="button" surface="tool-icon" title="Undo" aria-label="Undo" disabled={!canUndo} onClick={() => ed.undo()} data-testid="button-undo"><Undo2 /></Button>
                <Button type="button" surface="tool-icon" title="Redo" aria-label="Redo" disabled={!canRedo} onClick={() => ed.redo()} data-testid="button-redo"><Redo2 /></Button>
                <div className="mx-1 h-5 w-px bg-line" />
              </>}
              <Button type="button" surface="tool-icon" title="Fit the plan" aria-label="Fit the plan" onClick={fitPlan} data-testid="button-fit"><Scan /></Button>
              {floor && <><DeviceFilter /><LabelMenu compact={!mid} /></>}
              {layersMenu(<Button type="button" surface="tool-icon" aria-label="Layers" data-testid="button-layers"><Eye /></Button>)}
              <Button type="button" surface="tool-icon" title="Details and devices" aria-label="Details and devices" aria-pressed={right} onClick={() => setSheet(right ? null : 'details')} data-testid="button-toggle-details"><PanelRight /></Button>
              <Button type="button" surface="tool-icon" title="Full screen" aria-label="Full screen" onClick={() => { close(); setFullScreen(true); }} data-testid="button-fullscreen"><Maximize2 /></Button>
              <TabletMore versions={canEdit ? revisions : undefined} backHref={backHref} onExport={() => { close(); setExportOpen(true); }} canExport={!!floor} />
            </nav>
          </header>
        )}
        {floor && <FilterWarning />}
        {conflict && <ConflictBar message={conflict.message} onCopy={revisions.copy} onReload={onReload} onKeepMine={conflict.issued ? undefined : onKeepMine} />}
        <main className="relative min-h-0 flex-1" data-glass-off="">
          {floor ? <PlanCanvas key={floor.id} floor={floor} reserveDrawerEdge /> : <EmptyPlan readOnly={readOnly} />}
          {fullScreen ? (
            <div className="absolute right-3 top-3 z-20 flex items-center rounded-surface border border-line bg-surface shadow-sheet">
              {floor && <><DeviceFilter /><LabelMenu /></>}
              <Button type="button" surface="tool-icon" aria-label="Report a bug" title="Report a bug" data-testid="button-report-bug" onClick={reportBug}><Bug aria-hidden /></Button>
              <Button type="button" surface="tool-icon" aria-label="Show tools" onClick={() => setFullScreen(false)} data-testid="button-show-tools"><Minimize2 /></Button>
            </div>
          ) : (
            <>
              {sheet === 'floors' && (
                <>
                  <Button surface="cell" type="button" aria-label="Close floors" className="absolute inset-0 z-10" onClick={close} />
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
                      <Button type="button" surface="tool-icon" aria-label="Close panel" onClick={close}><X /></Button>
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
                <Button type="button" size="action" className="absolute bottom-5 right-5 z-10 active:scale-95"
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
        {revisions.dialog}
        {exportOpen && <ExportDialog status={status} open={exportOpen} onOpenChange={setExportOpen} />}
      </div>
    );
  }

  // ------------------------------------------------------------ desktop
  return (
    <div className="@container flex h-full min-w-0 flex-col" data-testid="layout-editor" data-layout={leftDocked ? 'desktop' : 'tablet'}>
      {/* Leave the drawing height unchanged. Use the space inside the rail and
          the current text scale when sizing the desktop toolbar. */}
      <header className={cn(
        'flex h-12 shrink-0 items-center gap-0.5 border-b border-line bg-surface px-2 @4xl:gap-1',
        '@max-4xl:[&_[data-action-surface=tool]]:px-1.5 @max-4xl:[&_[data-action-surface=tool-icon]]:size-control-compact',
        '@max-3xl:gap-0 @max-3xl:[&_[data-action-surface=tool]]:px-1 @max-3xl:[&>div.bg-line]:mx-0.5',
      )} data-glass-off="">
        <Link href={backHref} className="inline-flex h-8 shrink-0 items-center gap-0.5 rounded-lg pl-1 pr-2 text-small text-ink-muted hover:bg-surface-sunk hover:text-ink" data-testid="link-editor-back">
          <ChevronLeft className="size-4" /><span className="@max-4xl:sr-only">{rackReturn(backHref) ? 'Wiring' : 'Plans'}</span>
        </Link>
        {!leftDocked && (
          <Button type="button" surface="tool" title="Floors and rooms" aria-label="Floors and rooms" aria-pressed={leftOpen} onClick={() => setLeftOpen((o) => !o)} data-testid="button-toggle-floors"><PanelLeft /></Button>
        )}
        <div className="mx-1 min-w-0 max-w-64 shrink">
          <div className="truncate text-[14px] font-semibold leading-5 text-ink" title={planName} data-testid="text-plan-name">{titlePrefix}{planName}</div>
          {saveState !== 'saved' && !readOnly
            ? <SaveBadge state={saveState} readOnly={false} />
            : jobName && <div className="truncate text-label text-ink-muted">{jobName}</div>}
        </div>
        {canEdit && (
          <DropdownMenu onOpenChange={revisions.onMenuChange}>
            <DropdownMenuTrigger asChild>
              <Button type="button" surface="tool" aria-label="Plan versions" data-testid="button-plan-versions">
                <Save className="@6xl:hidden" />
                <span className="hidden @6xl:inline">{plan.issued ? 'Edit a copy' : 'Save as'}</span>
                <ChevronDown className="hidden @6xl:block" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">{revisions.items}</DropdownMenuContent>
          </DropdownMenu>
        )}
        {(saveState === 'saved' || readOnly) && <SaveBadge state={saveState} readOnly={readOnly} compact={!mid && !readOnly} />}
        <div className="mx-1 h-5 w-px shrink-0 bg-line" />
        <nav className="flex shrink-0 items-center gap-0.5" aria-label="Tools">
          {toolBtn({ kind: 'select' }, 'Select', MousePointer2, 'V', readOnly ? 'Look at a device (V)' : 'Select (V) · Drag the background to pan · Shift-drag to select multiple devices')}
          {toolBtn({ kind: 'pan' }, 'Pan', Hand, 'H', 'Pan the plan (H, or hold Space)')}
          {!readOnly && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button surface="tool" type="button" className="@2xl:hidden" aria-label="Draw" title="Draw"
                  aria-pressed={['room', 'cable', 'calibrate'].includes(tool.kind)}><PenLine /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="center"><DrawItems /></DropdownMenuContent>
            </DropdownMenu>
          )}
          {!readOnly && toolBtn({ kind: 'room' }, 'Room', SquareDashed, '', 'Draw a room outline')}
          {!readOnly && toolBtn({ kind: 'cable' }, 'Cable', Spline, '', 'Draw a cable run')}
          {!readOnly && toolBtn({ kind: 'calibrate' }, 'Scale', Ruler, '', 'Set the drawing scale from a known length')}
        </nav>
        {!readOnly && (
          <>
            <div className="mx-1 h-5 w-px shrink-0 bg-line" />
            <Button type="button" surface="tool" title="Undo (Ctrl+Z)" aria-label="Undo (Ctrl+Z)" disabled={!canUndo} onClick={() => ed.undo()} data-testid="button-undo"><Undo2 /></Button>
            <Button type="button" surface="tool" title="Redo (Ctrl+Shift+Z)" aria-label="Redo (Ctrl+Shift+Z)" disabled={!canRedo} onClick={() => ed.redo()} data-testid="button-redo"><Redo2 /></Button>
          </>
        )}
        <div className="flex-1" />
        <Button type="button" surface="tool" title="Zoom out" aria-label="Zoom out" onClick={() => zoomPlan(1 / 1.25)}><Minus /></Button>
        <Button type="button" surface="tool" title="Fit the plan (F)" aria-label="Fit the plan (F)" onClick={fitPlan} data-testid="button-fit"><Scan /></Button>
        <Button type="button" surface="tool" title="Zoom in" aria-label="Zoom in" onClick={() => zoomPlan(1.25)}><Plus /></Button>
        {floor && <><DeviceFilter /><LabelMenu /></>}
        {layersMenu(
          <Button surface="tool" type="button" aria-label="Layers" className="gap-1" data-testid="button-layers">
            <LayersIcon className="size-4" /><span className="hidden @6xl:inline">Layers</span>
          </Button>,
        )}
        {!rightDocked && (
          <Button type="button" surface="tool" title="Details and devices" aria-label="Details and devices" aria-pressed={rightOpen} onClick={() => setRightOpen((o) => !o)} data-testid="button-toggle-details"><PanelRight /></Button>
        )}
        <Button size={mid ? 'sm' : 'icon'} aria-label="Export PDF" className="ml-1" disabled={!doc.floors.length} onClick={() => setExportOpen(true)} data-testid="button-export"><Download />{mid && <span className="@max-4xl:hidden">Export PDF</span>}</Button>
      </header>
      {floor && <FilterWarning />}
      {conflict && <ConflictBar message={conflict.message} onCopy={revisions.copy} onReload={onReload} onKeepMine={conflict.issued ? undefined : onKeepMine} />}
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
      {revisions.dialog}
      {exportOpen && <ExportDialog status={status} open={exportOpen} onOpenChange={setExportOpen} />}
    </div>
  );
}

type VersionProps = { versions?: ReturnType<typeof usePlanVersions> };

function TabletMore({ versions, backHref, onExport, canExport }: VersionProps & { backHref: string; onExport: () => void; canExport: boolean }) {
  const { setOpenMobile } = useSidebar();
  return (
    <DropdownMenu onOpenChange={versions?.onMenuChange}>
      <DropdownMenuTrigger asChild>
        <Button type="button" surface="tool-icon" aria-label="More" data-testid="button-tablet-more"><MoreHorizontal /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        {versions?.items}
        <DropdownMenuItem disabled={!canExport} onSelect={onExport} data-testid="button-export"><Download /> Export PDF</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => zoomPlan(1.25)}><Plus /> Zoom in</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => zoomPlan(1 / 1.25)}><Minus /> Zoom out</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => reportBug()}>Report a bug</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => setOpenMobile(true)}><Grid2X2 /> Open apps</DropdownMenuItem>
        <DropdownMenuItem asChild><Link href={backHref} data-testid="link-editor-back"><ChevronLeft /> {rackReturn(backHref) ? 'Back to wiring' : 'Back to plans'}</Link></DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const LABEL_MODES = { off: 'Off', full: 'Full names', wire: 'Wire codes' } as const;

function LabelMenu({ compact = false }: { compact?: boolean }) {
  const mode = useEditor(s => s.layers.labels);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" surface={compact ? 'tool-icon' : 'tool'} className="shrink-0 gap-1" data-testid="button-labels"
          aria-label={`Labels, ${LABEL_MODES[mode]}`} aria-pressed={mode !== 'off'}>
          {compact ? <Tag /> : <><Tag className="hidden lg:block" /> Labels <ChevronDown /></>}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        <DropdownMenuRadioGroup aria-label="Device labels" value={mode}
          onValueChange={value => ed.setLayers({ labels: value as Layers['labels'] })}>
          {Object.entries(LABEL_MODES).map(([value, caption]) => (
            <DropdownMenuRadioItem key={value} value={value} data-testid={`labels-${value}`}>
              {caption}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function LayerItems() {
  const layers = useEditor((s) => s.layers);
  return LAYERS.map(([k, label]) => (
    <DropdownMenuCheckboxItem key={k} checked={layers[k]} onSelect={(e) => e.preventDefault()} onCheckedChange={(v) => ed.setLayers({ [k]: v === true })} data-testid={`layer-${k}`}>
      {label}
    </DropdownMenuCheckboxItem>
  ));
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
  return <span className={cn('block shrink-0 truncate text-label', c, compact && state === 'saved' && 'sr-only')} title={t} data-testid="text-save-state" data-state={state}>{t}</span>;
}

function ConflictBar({ message, onCopy, onReload, onKeepMine }: { message: string; onCopy: () => void; onReload: () => void; onKeepMine?: () => void }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-warn-soft px-3 py-2 text-small text-ink" role="alert" data-testid="bar-conflict">
      <span className="min-w-0 flex-[1_1_9rem] [overflow-wrap:anywhere]">{message} Your latest changes are not saved yet.</span>
      <div className="ml-auto flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="outline" onClick={onCopy} data-testid="button-conflict-copy">Save as draft</Button>
        <LayoutRow wrap={false} className="shrink-0">
          <Button size="sm" variant="outline" onClick={onReload} data-testid="button-conflict-reload">Load theirs</Button>
          {onKeepMine && <Button size="sm" variant="secondary" onClick={onKeepMine} data-testid="button-conflict-keep">Keep mine</Button>}
        </LayoutRow>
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
            <Input type="file" accept="application/pdf,.pdf" multiple variant="file-trigger" data-testid="input-plan-pdf-empty"
              onChange={(e) => { void up.onFiles(e.target.files ? Array.from(e.target.files) : null); e.target.value = ''; }} />
            <Button asChild><span className="cursor-pointer">{up.busy ? 'Uploading…' : 'Choose plan PDFs'}</span></Button>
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

function PhoneToolbar({ versions, onFloors, onAdd, onDetails }: VersionProps & { onFloors: () => void; onAdd: () => void; onDetails: () => void }) {
  const tool = useEditor((s) => s.tool);
  const readOnly = useEditor((s) => s.readOnly);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  return (
    <div data-phone-tools="" className="flex shrink-0 flex-col items-center gap-1 bg-surface-sunk px-2 pb-2" data-glass-off="">
      <PlacementBar />
      <div role="group" aria-label="Plan tools" className={cn('grid w-full gap-0.5 rounded-2xl border border-line bg-surface p-1 shadow-sheet', readOnly ? 'max-w-48 grid-cols-3' : 'max-w-sm grid-cols-6')} data-tool-captions="" data-testid="phone-toolbar">
        <Button surface="caption" type="button" onClick={onFloors} data-testid="button-phone-floors"><PanelLeft />Floors</Button>
        {!readOnly && <Button surface="caption" type="button" onClick={onAdd} data-testid="button-phone-add"><Plus />Add</Button>}
        {!readOnly && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" surface="caption" aria-pressed={['room', 'cable', 'calibrate'].includes(tool.kind)} data-testid="button-phone-draw"><PenLine />Draw</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="center">
              <DrawItems />
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {!readOnly && <Button surface="caption" type="button" disabled={!canUndo} onClick={() => ed.undo()} data-testid="button-undo"><Undo2 />Undo</Button>}
        <Button surface="caption" type="button" onClick={fitPlan} data-testid="button-fit"><Scan />Fit</Button>
        <DropdownMenu onOpenChange={versions?.onMenuChange}>
          <DropdownMenuTrigger asChild>
            <Button type="button" surface="caption" data-testid="button-phone-more"><MoreHorizontal />More</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="end" className="min-w-56">
            {versions?.items}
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
  return (
    <div className="absolute inset-x-2 bottom-2 z-10 mx-auto flex max-w-lg items-center gap-2 rounded-2xl border border-line bg-surface p-2 shadow-sheet" data-glass-off="" data-testid="card-selection">
      {def && <IconPreview def={def} size={26} />}
      <Button surface="item" type="button" onClick={onDetails}>
        <span className="block truncate text-[15px] font-semibold leading-5">{title}</span>
        {meta && <span className="block truncate text-small text-ink-muted">{meta}</span>}
        {first && devices.length === 1 && first.note && readOnly && <span className="block truncate text-small">{first.note}</span>}
      </Button>
      {!readOnly && first && (
        <>
          <Button type="button" variant="ghost" size="icon" aria-label="Rotate 90°" onClick={() => ed.updateDevices(ids, (d) => { d.rot = (d.rot + 90) % 360; })} data-testid="button-card-rotate"><RotateCw /></Button>
          <Button type="button" variant="ghost" size="icon" aria-label="Duplicate" onClick={() => ed.duplicateSelection(floor ? baseIconPt(floor.widthPt, doc.iconScale) * 0.7 : 12)}><Copy /></Button>
        </>
      )}
      {!readOnly && <Button type="button" variant="ghost" size="icon" tone="destructive" aria-label="Delete" onClick={() => ed.deleteSelection()} data-testid="button-card-delete"><Trash2 /></Button>}
      <Button type="button" variant="ghost" size="icon" aria-label="Details" onClick={onDetails} data-testid="button-card-details"><Info /></Button>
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
        ed.setSel({ devices: st.doc.devices.filter((d) => d.floorId === st.floorId && !st.hiddenTypes.includes(d.type)).map((d) => d.id) });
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
