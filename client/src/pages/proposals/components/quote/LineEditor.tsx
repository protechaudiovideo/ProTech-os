import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  GripVertical,
  Hammer,
  PackagePlus,
  PanelLeftOpen,
  Plus,
  Search,
  ChevronsLeft,
  Trash2,
  Wallet,
  X,
  ChevronsDown,
  ChevronsUp,
  MoveRight,
} from 'lucide-react';
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { QuoteTotals } from '@shared/proposals/calc';
import { isLineIncluded } from '@shared/proposals/calc';
import { formatCents, formatHundredthsHours, mulDivRound } from '@shared/proposals/money';
import type { Product, QuoteLine } from '@shared/proposals/schemas';
import { LIMITS } from '@shared/proposals/constants';
import {
  GROUP_BY_LABELS,
  baseLine,
  batchMove,
  batchRemove,
  checkStateOf,
  distinctValues,
  editLineCost,
  editLineMarkup,
  editLinePrice,
  filterLines,
  groupKeyOf,
  groupLines,
  laborLine,
  lineFromProduct,
  lineMarkupBps,
  maxLineCostCents,
  maxMarkupBps,
  moveLine,
  pruneSelection,
  reorderLines,
  selectionSummary,
  toggleInSet,
  toggleMany,
  type LineGroupBy,
} from '../../lib/quoteView';
import { Badge, Banner, Button, ConfirmDialog, Input, Menu, ProductThumb, Select } from '../ui';
import { CommitText, DecimalInput, MoneyInput, PercentInput } from './inputs';
import { ProductPicker } from './ProductPicker';
import './quote.css';
import { activeItems } from '@shared/proposals/proposalLibrary';
import { CatalogBar } from './CatalogBar';
import { useWorkspace } from '../../lib/workspace';

export interface LineEditorProps {
  lines: QuoteLine[];
  onChange: (lines: QuoteLine[]) => void;
  totals: QuoteTotals | null;
  rates: { laborRateCents: number; laborCostCents: number };
  disabled?: boolean;
  /** Show internal unit cost fields (owner workspace only). Default true. */
  showCosts?: boolean;
  /** Persist view preferences under this key (sessionStorage). */
  viewKey?: string;
}

interface ViewState {
  groupBy: LineGroupBy;
  query: string;
  groupKey: string | null;
  paneOpen: boolean;
}

function loadView(key?: string): ViewState {
  const d: ViewState = { groupBy: 'location', query: '', groupKey: null, paneOpen: true };
  if (!key) return d;
  try {
    const raw = sessionStorage.getItem(`fl-lines-${key}`);
    if (raw) return { ...d, ...JSON.parse(raw), query: '', groupKey: null };
  } catch {
    /* storage unavailable */
  }
  return d;
}

function Indeterminate({ state, onChange, label, disabled }: { state: 'none' | 'some' | 'all'; onChange: () => void; label: string; disabled?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some';
  }, [state]);
  return <input ref={ref} type="checkbox" className="le-check" checked={state === 'all'} onChange={onChange} aria-label={label} disabled={disabled} />;
}

const facets = { location: 'Locations', system: 'Systems', phase: 'Phases', category: 'Categories' } as const;
type Facet = keyof typeof facets;
const facetKeys = Object.keys(facets) as Facet[];

const KIND_LABEL: Record<QuoteLine['kind'], string> = { equipment: 'Equipment', labor: 'Labor', allowance: 'Allowance' };

/**
 * Reusable proposal line editor: grouping pane, search, filter, selection with
 * batch move/remove, drag-and-drop reordering with keyboard + explicit move
 * buttons, inline edits and a details panel for every line field.
 */
export function LineEditor({ lines, onChange, totals, rates, disabled, showCosts = true, viewKey }: LineEditorProps) {
  const [view, setView] = useState<ViewState>(() => loadView(viewKey));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [openGroups, setOpenGroups] = useState<Set<string>>(() => new Set([view.groupBy]));
  const [pickerOpen, setPickerOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState('');
  const [confirmRemove, setConfirmRemove] = useState<null | { ids: Set<string>; label: string }>(null);
  const [announce, setAnnounce] = useState('');
  const ids = useId();

  useEffect(() => {
    if (!viewKey) return;
    try {
      sessionStorage.setItem(`fl-lines-${viewKey}`, JSON.stringify({ groupBy: view.groupBy, paneOpen: view.paneOpen }));
    } catch {
      /* ignore */
    }
  }, [view.groupBy, view.paneOpen, viewKey]);

  useEffect(() => {
    setSelected((s) => (s.size ? pruneSelection(s, lines) : s));
  }, [lines]);

  const allGroups = useMemo(() => groupLines(lines, view.groupBy, totals), [lines, view.groupBy, totals]);
  const filtered = useMemo(() => filterLines(lines, view), [lines, view]);
  const visibleGroups = useMemo(() => groupLines(filtered, view.groupBy, totals), [filtered, view.groupBy, totals]);
  const visibleIds = useMemo(() => filtered.map((l) => l.id), [filtered]);
  const summary = selectionSummary(selected, visibleIds);
  const locations = useMemo(() => distinctValues(lines, 'location'), [lines]);
  const systems = useMemo(() => distinctValues(lines, 'system'), [lines]);
  const phases = useMemo(() => distinctValues(lines, 'phase'), [lines]);
  const categories = useMemo(() => distinctValues(lines, 'category'), [lines]);
  const optionGroups = useMemo(() => distinctValues(lines, 'optionGroup'), [lines]);
  const groupOfId = useMemo(() => {
    const m = new Map<string, string>();
    for (const l of lines) m.set(l.id, groupKeyOf(l, view.groupBy));
    return m;
  }, [lines, view.groupBy]);

  const atLimit = Object.keys(totals?.lines ?? lines).length >= LIMITS.quoteLines;
  const browse = useMemo(() => facetKeys.map((by) => ({ by, groups: groupLines(lines, by, totals) })), [lines, totals]);
  const activeGroup = allGroups.find((g) => g.key === view.groupKey);
  const chooseGroup = (groupBy: LineGroupBy, groupKey: string | null) => {
    setView((v) => ({ ...v, groupBy, groupKey }));
    setOpenGroups((prev) => new Set(prev).add(groupBy));
    setCollapsed(new Set());
  };
  useEffect(() => {
    if (view.groupKey !== null && !activeGroup) setView((v) => ({ ...v, groupKey: null }));
  }, [view.groupKey, activeGroup]);
  const filterActive = view.query.trim() !== '' || view.groupKey !== null;
  const defaultRoom = view.groupBy === 'location' && view.groupKey !== null ? view.groupKey : (locations[locations.length - 1] ?? '');

  const update = useCallback(
    (id: string, patch: Partial<QuoteLine>) => {
      onChange(lines.map((l) => (l.id === id ? { ...l, ...patch } : l)));
    },
    [lines, onChange],
  );

  const add = (newLines: QuoteLine[]) => {
    const contextualLines = newLines.map((l) => {
      if (view.groupKey !== null && (view.groupBy === 'system' || view.groupBy === 'phase')) return { ...l, [view.groupBy]: view.groupKey };
      return l;
    });
    const space = LIMITS.quoteLines - Object.keys(totals?.lines ?? lines).length;
    const accepted = contextualLines.slice(0, Math.max(0, space));
    onChange([...lines, ...accepted]);
    if (accepted.length < newLines.length)
      setAnnounce(`Only ${accepted.length} of ${newLines.length} lines were added: a proposal can have at most ${LIMITS.quoteLines} lines.`);
    else setAnnounce(`Added ${accepted.length} ${accepted.length === 1 ? 'line' : 'lines'}.`);
    if (accepted.length) {
      setCollapsed((c) => new Set([...c].filter((key) => !accepted.some((l) => groupKeyOf(l, view.groupBy) === key))));
      setView((v) => ({
        ...v,
        query: '',
        groupKey: v.groupKey !== null && accepted.every((l) => groupKeyOf(l, v.groupBy) === v.groupKey) ? v.groupKey : null,
      }));
    }
    if (accepted.length === 1 && !accepted[0].productId) {
      const lineId = accepted[0].id;
      setExpanded((s) => new Set(s).add(lineId));
      requestAnimationFrame(() => document.getElementById(lineId + '-details')?.scrollIntoView({ block: 'center' }));
    }
  };

  const onPick = (products: Product[], location: string) => add(products.map((p) => lineFromProduct(p, location)));

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = (e: DragEndEvent) => {
    const from = String(e.active.id);
    const to = e.over ? String(e.over.id) : null;
    if (!to || from === to) return;
    if (groupOfId.get(from) !== groupOfId.get(to)) {
      setAnnounce('Lines can be reordered within their group. Use “Move to room” to change rooms.');
      return;
    }
    onChange(reorderLines(lines, from, to));
  };

  const groupSeq = (key: string) => visibleGroups.find((g) => g.key === key)?.lines.map((l) => l.id) ?? [];

  return (
    <div className={`le ${view.paneOpen ? 'le-with-pane' : ''}`}>
      {atLimit && !disabled && <Banner kind="warn">This proposal has reached the {LIMITS.quoteLines}-line limit.</Banner>}
      <datalist id={`${ids}-rooms`}>
        {locations.map((l) => (
          <option key={l} value={l} />
        ))}
      </datalist>
      <datalist id={`${ids}-systems`}>
        {systems.map((l) => (
          <option key={l} value={l} />
        ))}
      </datalist>
      <datalist id={`${ids}-phases`}>
        {phases.map((l) => (
          <option key={l} value={l} />
        ))}
      </datalist>
      <datalist id={`${ids}-categories`}>
        {categories.map((l) => (
          <option key={l} value={l} />
        ))}
      </datalist>
      <datalist id={`${ids}-optgroups`}>
        {optionGroups.map((l) => (
          <option key={l} value={l} />
        ))}
      </datalist>
      <div className="sr-only" aria-live="polite">
        {announce}
      </div>

      <div className="le-body">
        {view.paneOpen && (
          <nav className="le-pane" aria-label="View by">
            <div className="le-pane-title">
              <span>View by</span>
              <Button
                size="s"
                variant="ghost"
                iconOnly
                icon={<ChevronsLeft />}
                aria-label="Hide groups"
                onClick={() => setView((v) => ({ ...v, paneOpen: false }))}
              />
            </div>
            <button className="le-pane-item" type="button" aria-pressed={!activeGroup} onClick={() => chooseGroup('location', null)}>
              All Items <span>{formatCents(allGroups.reduce((n, g) => n + g.subtotalCents, 0))}</span>
            </button>
            {browse.map(({ by, groups }) => (
              <div key={by} className="le-facet">
                <button
                  type="button"
                  className="le-facet-toggle"
                  aria-expanded={openGroups.has(by)}
                  onClick={() => {
                    if (!openGroups.has(by)) chooseGroup(by, null);
                    else setOpenGroups((o) => toggleInSet(o, by));
                  }}
                >
                  {facets[by]} {openGroups.has(by) ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                </button>
                {openGroups.has(by) &&
                  (groups.length ? (
                    groups.map((g) => (
                      <button
                        key={g.key}
                        type="button"
                        className="le-pane-item"
                        aria-pressed={view.groupBy === by && view.groupKey === g.key}
                        onClick={() => chooseGroup(by, view.groupBy === by && view.groupKey === g.key ? null : g.key)}
                      >
                        <span>{g.label}</span>
                        <span>{formatCents(g.subtotalCents)}</span>
                      </button>
                    ))
                  ) : (
                    <small className="muted">No items yet</small>
                  ))}
              </div>
            ))}
          </nav>
        )}
        <div className="le-main">
          <div className="le-title">
            {!view.paneOpen && (
              <Button
                size="s"
                variant="ghost"
                iconOnly
                icon={<PanelLeftOpen />}
                aria-label="Show groups"
                onClick={() => setView((v) => ({ ...v, paneOpen: true }))}
              />
            )}
            <h2>{activeGroup?.label ?? 'All Items'}</h2>
            <Select sizeVariant="s" aria-label="Group lines by" value={view.groupBy} onChange={(e) => chooseGroup(e.target.value as LineGroupBy, null)}>
              {(Object.keys(GROUP_BY_LABELS) as LineGroupBy[]).map((key) => (
                <option key={key} value={key}>
                  {key === 'none' ? 'Ungrouped' : 'By ' + (key === 'location' ? 'location' : key)}
                </option>
              ))}
            </Select>
            <Select
              sizeVariant="s"
              className="le-mobile-filter"
              aria-label="Filter group"
              value={activeGroup ? allGroups.indexOf(activeGroup) : -1}
              onChange={(e) => chooseGroup(view.groupBy, allGroups[Number(e.target.value)]?.key ?? null)}
            >
              <option value={-1}>All items</option>
              {view.groupBy !== 'none' &&
                allGroups.map((g, i) => (
                  <option value={i} key={g.key}>
                    {g.label} · {formatCents(g.subtotalCents)}
                  </option>
                ))}
            </Select>
          </div>
          <div className="le-toolbar">
            <h3>Items &amp; Labor</h3>
            {view.groupBy !== 'none' && !!lines.length && (
              <div className="le-disclosure">
                <Button size="s" iconOnly icon={<ChevronsDown />} aria-label="Expand all" title="Expand all" onClick={() => setCollapsed(new Set())} />
                <Button
                  size="s"
                  iconOnly
                  icon={<ChevronsUp />}
                  aria-label="Collapse all"
                  title="Collapse all"
                  onClick={() => setCollapsed(new Set(allGroups.map((g) => g.key)))}
                />
              </div>
            )}
            <div className="le-search input-affix">
              <span className="affix" aria-hidden>
                <Search size={14} />
              </span>
              <Input
                aria-label="Search lines"
                placeholder="Search quote items"
                value={view.query}
                onChange={(e) => setView((v) => ({ ...v, query: e.target.value }))}
              />
            </div>
            {!disabled && (
              <Menu
                trigger={
                  <Button size="s" variant="ghost" icon={<Plus aria-hidden />} disabled={atLimit}>
                    New item
                  </Button>
                }
                items={[
                  { label: 'Standalone labor (hours)', icon: <Hammer aria-hidden />, onSelect: () => add([laborLine(rates, defaultRoom)]) },
                  {
                    label: 'Custom equipment item',
                    icon: <PackagePlus aria-hidden />,
                    onSelect: () => add([baseLine({ name: 'Custom item', location: defaultRoom })]),
                  },
                  {
                    label: 'Allowance',
                    icon: <Wallet aria-hidden />,
                    onSelect: () => add([baseLine({ name: 'Allowance', kind: 'allowance', location: defaultRoom })]),
                  },
                ]}
              />
            )}
          </div>
          {!disabled && <CatalogBar disabled={atLimit} room={defaultRoom} onBrowse={() => setPickerOpen(true)} onAdd={(p) => onPick([p], defaultRoom)} />}
          {/* --------------------------------------------------------- selection bar */}
          <div className={summary.selected || filterActive ? 'le-selbar active' : 'le-selbar'} role="region" aria-label="Line selection">
            <label className="check">
              <Indeterminate
                state={checkStateOf(selected, visibleIds)}
                onChange={() => setSelected((s) => toggleMany(s, visibleIds))}
                label={filterActive ? 'Select all lines matching the current filter' : 'Select all lines'}
                disabled={!visibleIds.length}
              />
              <span>{filterActive ? `Select all ${visibleIds.length} shown` : `Select all ${visibleIds.length}`}</span>
            </label>
            <span className="small muted" aria-live="polite">
              {summary.selected ? (
                <>
                  {summary.selected} selected
                  {summary.hiddenSelected > 0 && ` (${summary.hiddenSelected} hidden by the current filter — batch actions still apply to them)`}
                </>
              ) : filterActive ? (
                `Showing ${visibleIds.length} of ${lines.length} lines`
              ) : (
                `${lines.length} ${lines.length === 1 ? 'line' : 'lines'}`
              )}
            </span>
            {summary.selected > 0 && !disabled && (
              <div className="le-batch">
                <Input
                  sizeVariant="s"
                  list={`${ids}-rooms`}
                  placeholder="Room name"
                  aria-label="Move selected lines to room"
                  value={moveTarget}
                  onChange={(e) => setMoveTarget(e.target.value)}
                  maxLength={100}
                  style={{ width: 150 }}
                />
                <Button
                  size="s"
                  icon={<MoveRight aria-hidden />}
                  disabled={!moveTarget.trim()}
                  onClick={() => {
                    onChange(batchMove(lines, selected, moveTarget.trim()));
                    setAnnounce(`Moved ${selected.size} lines to ${moveTarget.trim()}.`);
                  }}
                >
                  Move to room
                </Button>
                <Button
                  size="s"
                  variant="danger"
                  icon={<Trash2 aria-hidden />}
                  onClick={() => setConfirmRemove({ ids: new Set(selected), label: `${selected.size} selected lines` })}
                >
                  Remove
                </Button>
                <Button size="s" variant="ghost" icon={<X aria-hidden />} onClick={() => setSelected(new Set())}>
                  Clear
                </Button>
              </div>
            )}
          </div>
          {lines.length === 0 ? (
            <div className="le-empty">
              <PackagePlus size={26} aria-hidden />
              <div>
                <strong>No lines yet.</strong> Add products from your catalog, standalone labor, custom items or allowances.
              </div>
            </div>
          ) : filtered.length === 0 ? (
            <div className="le-empty">
              <Search size={22} aria-hidden />
              <div>No lines match this filter.</div>
              <Button size="s" onClick={() => setView((v) => ({ ...v, query: '', groupKey: null }))}>
                Clear filter
              </Button>
            </div>
          ) : (
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
              {visibleGroups.map((g) => {
                const isCollapsed = collapsed.has(g.key);
                const gIds = g.lines.map((l) => l.id);
                return (
                  <section key={g.key} className="le-group" aria-label={view.groupBy === 'none' ? 'All lines' : `${g.label} lines`}>
                    {view.groupBy !== 'none' && (
                      <div className="le-group-head">
                        <label className="le-hit">
                          <Indeterminate
                            state={checkStateOf(selected, gIds)}
                            onChange={() => setSelected((s) => toggleMany(s, gIds))}
                            label={`Select all shown lines in ${g.label}`}
                          />
                        </label>
                        <button
                          type="button"
                          className="le-group-toggle"
                          aria-expanded={!isCollapsed}
                          onClick={() => setCollapsed((c) => toggleInSet(c, g.key))}
                        >
                          {isCollapsed ? <ChevronRight size={16} aria-hidden /> : <ChevronDown size={16} aria-hidden />}
                          <span className="le-group-label">{g.label}</span>
                          <span className="le-group-meta">
                            {g.count} {g.count === 1 ? 'line' : 'lines'}
                          </span>
                        </button>
                        <span className="le-group-total">
                          {g.hundredths > 0 && <span className="muted small">{formatHundredthsHours(g.hundredths)} · </span>}
                          <span className="money">{formatCents(g.subtotalCents)}</span>
                        </span>
                      </div>
                    )}
                    {!isCollapsed && (
                      <SortableContext items={gIds} strategy={verticalListSortingStrategy}>
                        <div className={showCosts ? 'le-table' : 'le-table no-costs'}>
                          <div className="le-columns" aria-hidden>
                            <span>Item</span>
                            <span>Qty</span>
                            {showCosts && <span className="le-labor-cost">Labor Cost</span>}
                            <span className="le-labor">Labor</span>
                            {showCosts && <span className="le-unit-cost">Unit Cost</span>}
                            <span>Unit Price</span>
                            <span>Extended</span>
                          </div>
                          <ul className="le-rows">
                            {g.lines.map((l, i) => (
                              <LineRow
                                key={l.id}
                                systemLabel={view.groupBy === 'location' && (i === 0 || g.lines[i - 1].system !== l.system) ? l.system : ''}
                                line={l}
                                lt={totals?.lines[l.id]}
                                disabled={!!disabled}
                                showCosts={showCosts}
                                checked={selected.has(l.id)}
                                expanded={expanded.has(l.id)}
                                first={i === 0}
                                last={i === g.lines.length - 1}
                                listIds={ids}
                                rates={rates}
                                onToggleCheck={() => setSelected((s) => toggleInSet(s, l.id))}
                                onToggleExpand={() => setExpanded((s) => toggleInSet(s, l.id))}
                                onUpdate={update}
                                onMove={(dir) => {
                                  const next = moveLine(lines, l.id, dir, groupSeq(g.key));
                                  if (next !== lines) {
                                    onChange(next);
                                    setAnnounce(`Moved ${l.name} ${dir < 0 ? 'up' : 'down'}.`);
                                  }
                                }}
                                onRemove={() => setConfirmRemove({ ids: new Set([l.id]), label: l.name })}
                              />
                            ))}
                          </ul>
                        </div>
                      </SortableContext>
                    )}
                  </section>
                );
              })}
            </DndContext>
          )}
          {totals && !!lines.length && (
            <section className="le-summary" aria-label="Labor summary">
              <h3>
                Labor Summary <span>Entire proposal</span>
              </h3>
              {(['attachedLaborCents', 'standaloneLaborCents'] as const).map((k) => {
                const hundredths = lines.reduce(
                  (n, l) =>
                    n + ((k === 'standaloneLaborCents') === (l.kind === 'labor') && totals.lines[l.id]?.included ? totals.lines[l.id].laborHundredths : 0),
                  0,
                );
                return hundredths || totals[k] ? (
                  <div key={k}>
                    <span>{k === 'attachedLaborCents' ? 'Installation' : 'Standalone labor'}</span>
                    <span>{formatHundredthsHours(hundredths)}</span>
                    <span>{formatCents(totals[k])}</span>
                  </div>
                ) : null;
              })}
              <div>
                <strong>Total</strong>
                <strong>{formatHundredthsHours(totals.laborHundredths)}</strong>
                <strong>{formatCents(totals.laborCents)}</strong>
              </div>
            </section>
          )}
        </div>
      </div>

      <ProductPicker open={pickerOpen} onOpenChange={setPickerOpen} onPick={onPick} defaultLocation={defaultRoom} locations={locations} />
      <ConfirmDialog
        open={!!confirmRemove}
        onOpenChange={(o) => !o && setConfirmRemove(null)}
        title="Remove lines from this draft?"
        body={
          <>
            Remove <strong>{confirmRemove?.label}</strong> from this proposal draft? This only changes the unsaved draft; catalog products are not affected.
          </>
        }
        confirmLabel="Remove"
        danger
        onConfirm={() => {
          if (!confirmRemove) return;
          onChange(batchRemove(lines, confirmRemove.ids));
          setSelected((s) => new Set([...s].filter((id) => !confirmRemove.ids.has(id))));
          setAnnounce(`Removed ${confirmRemove.ids.size} ${confirmRemove.ids.size === 1 ? 'line' : 'lines'}.`);
        }}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Row
// ---------------------------------------------------------------------------

interface LineRowProps {
  line: QuoteLine;
  systemLabel: string;
  lt?: QuoteTotals['lines'][string];
  disabled: boolean;
  showCosts: boolean;
  checked: boolean;
  expanded: boolean;
  first: boolean;
  last: boolean;
  listIds: string;
  rates: { laborRateCents: number; laborCostCents: number };
  onToggleCheck: () => void;
  onToggleExpand: () => void;
  onUpdate: (id: string, patch: Partial<QuoteLine>) => void;
  onMove: (dir: -1 | 1) => void;
  onRemove: () => void;
}

const LineRow = memo(function LineRow({
  line: l,
  systemLabel,
  lt,
  disabled,
  showCosts,
  checked,
  expanded,
  first,
  last,
  listIds,
  rates,
  onToggleCheck,
  onToggleExpand,
  onUpdate,
  onMove,
  onRemove,
}: LineRowProps) {
  // D-01: a line can use one of the library's labor rates.
  const libraryRates = activeItems(useWorkspace().data?.library ?? [], 'labor_rate');
  const { attributes, listeners, setNodeRef, transform, transition, isDragging, setActivatorNodeRef } = useSortable({ id: l.id, disabled });
  const style = { transform: CSS.Transform.toString(transform), transition };
  const set = (patch: Partial<QuoteLine>) => onUpdate(l.id, patch);
  const included = isLineIncluded(l);
  const isLabor = l.kind === 'labor';
  const detailsId = `${l.id}-details`;

  return (
    <li ref={setNodeRef} style={style} className={`le-row ${isDragging ? 'is-dragging' : ''} ${checked ? 'is-checked' : ''} ${included ? '' : 'is-excluded'}`}>
      {systemLabel && <div className="le-system">{systemLabel}</div>}
      <div className="le-row-main">
        <div className="le-product">
          <div className="le-row-lead">
            {!disabled && (
              <button
                type="button"
                className="le-handle"
                ref={setActivatorNodeRef}
                {...attributes}
                {...listeners}
                aria-label={`Drag to reorder ${l.name} (Space to pick up, arrows to move)`}
              >
                <GripVertical size={16} aria-hidden />
              </button>
            )}
            <label className="le-hit">
              <input type="checkbox" className="le-check" checked={checked} onChange={onToggleCheck} aria-label={`Select ${l.name}`} />
            </label>
            {isLabor ? (
              <div className="thumb le-labor-icon" aria-hidden>
                <Hammer size={18} />
              </div>
            ) : (
              <ProductThumb key={l.imageUrl} src={l.imageUrl} alt={l.name} />
            )}
          </div>
          <div className="le-row-info">
            {disabled ? (
              <div className="le-name">{l.name}</div>
            ) : (
              <CommitText
                small
                className="le-name-input"
                value={l.name}
                onCommit={(v) => set({ name: v.trim() || l.name })}
                aria-label="Line name"
                maxLength={180}
              />
            )}
            <div className="le-sub">
              <span className="le-desc" title={l.description}>
                {l.description || [l.manufacturer, l.model || l.sku].filter(Boolean).join(' ') || l.location || l.system}
              </span>
              {l.kind !== 'equipment' && (
                <Badge tone={isLabor ? 'info' : 'signal'} plain>
                  {KIND_LABEL[l.kind]}
                </Badge>
              )}
              {l.optional && (
                <Badge tone={included ? 'primary' : 'neutral'} plain>
                  {included ? 'Option · included' : 'Option · not included'}
                </Badge>
              )}
              {l.optionGroup && <span className="muted xs">Group: {l.optionGroup}</span>}
              {!l.taxable && <span className="muted xs">Tax-exempt</span>}
            </div>
          </div>
        </div>
        <div className="le-row-fields">
          <label className="le-cell le-cell-qty">
            <span className="le-cell-label">{isLabor ? 'Hours' : 'Qty'}</span>
            {disabled ? (
              <span className="le-ro num">{l.quantity}</span>
            ) : (
              <DecimalInput
                small
                aria-label={`${isLabor ? 'Hours' : 'Quantity'} for ${l.name}`}
                value={l.quantity}
                places={4}
                min={0.01}
                max={10_000}
                onCommit={(v) => set({ quantity: v })}
              />
            )}
          </label>
          {showCosts && (
            <span className="le-labor-cost" title="Labor cost for this quantity">
              {lt ? formatCents(isLabor ? lt.extendedCostCents : mulDivRound(lt.laborHundredths, l.laborCostCents ?? rates.laborCostCents, 100)) : '—'}
            </span>
          )}
          <span className="le-labor" title="Total labor">
            {lt ? formatHundredthsHours(lt.laborHundredths) : '—'}
          </span>
          {showCosts && (
            <span className="le-unit-cost" title="Unit cost">
              {formatCents(l.costCents)}
            </span>
          )}
          <label className="le-cell le-cell-price">
            {!disabled && (
              <span className="le-price-read" aria-hidden>
                {formatCents(l.priceCents)}
              </span>
            )}
            <span className="le-cell-label">{isLabor ? 'Rate / hr' : 'Unit price'}</span>
            {disabled ? (
              <span className="le-ro num">{formatCents(l.priceCents)}</span>
            ) : (
              <MoneyInput
                small
                aria-label={`${isLabor ? 'Hourly rate' : 'Unit price'} for ${l.name}`}
                cents={l.priceCents}
                onCommit={(v) => set(editLinePrice(l, v))}
              />
            )}
          </label>
          <div className="le-cell le-cell-ext">
            <span className="le-cell-label">Extended</span>
            <span className={`money le-ext ${included ? '' : 'muted'}`}>{formatCents(lt?.extendedCents ?? 0)}</span>
          </div>
        </div>
        <div className="le-row-actions">
          {l.optional && !disabled && (
            <label className="check le-include" title="Include this optional line in the totals">
              <input type="checkbox" checked={l.selected} onChange={(e) => set({ selected: e.target.checked })} />
              <span className="xs">Include</span>
            </label>
          )}
          <Button
            size="s"
            variant="ghost"
            iconOnly
            aria-label={`${expanded ? 'Hide' : 'Show'} all fields for ${l.name}`}
            aria-expanded={expanded}
            aria-controls={detailsId}
            onClick={onToggleExpand}
            icon={expanded ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
          />
        </div>
      </div>
      {expanded && (
        <div className="le-details" id={detailsId}>
          <div className="le-detail-controls">
            {' '}
            <div className="le-reorder">
              {' '}
              {!disabled && (
                <>
                  <Button
                    size="s"
                    variant="ghost"
                    iconOnly
                    aria-label={`Move ${l.name} up`}
                    disabled={first}
                    onClick={() => onMove(-1)}
                    icon={<ArrowUp aria-hidden />}
                  />
                  <Button
                    size="s"
                    variant="ghost"
                    iconOnly
                    aria-label={`Move ${l.name} down`}
                    disabled={last}
                    onClick={() => onMove(1)}
                    icon={<ArrowDown aria-hidden />}
                  />
                </>
              )}
            </div>
            {!disabled && (
              <Button
                size="s"
                variant="ghost"
                iconOnly
                className="ml-2 text-danger"
                aria-label={`Remove ${l.name}`}
                onClick={onRemove}
                icon={<Trash2 aria-hidden />}
              />
            )}
          </div>
          <strong className="mb-2 block [overflow-wrap:anywhere]">{l.name}</strong>
          <fieldset disabled={disabled} className="le-details-grid">
            <legend className="sr-only">All fields for {l.name}</legend>
            <label className="field">
              <span className="field-label">Room</span>
              {disabled ? (
                <span className="le-ro">{l.location || '—'}</span>
              ) : (
                <CommitText
                  small
                  aria-label={`Room for ${l.name}`}
                  list={`${listIds}-rooms`}
                  value={l.location}
                  onCommit={(v) => set({ location: v.trim() })}
                  maxLength={100}
                />
              )}
            </label>
            <label className="field">
              <span className="field-label">Category</span>
              <CommitText small list={`${listIds}-categories`} value={l.category} onCommit={(v) => set({ category: v.trim() })} maxLength={100} />
            </label>
            <label className="field le-span-2">
              <span className="field-label">Customer description</span>
              <CommitText small value={l.description} onCommit={(v) => set({ description: v })} maxLength={3000} />
            </label>
            <label className="field">
              <span className="field-label">Type</span>
              <select
                className="select input input-s"
                value={l.kind}
                onChange={(e) => set({ kind: e.target.value as QuoteLine['kind'], markupBps: undefined, priceOverride: undefined })}
              >
                <option value="equipment">Equipment</option>
                <option value="allowance">Allowance</option>
                <option value="labor">Standalone labor (qty = hours)</option>
              </select>
            </label>
            <label className="field">
              <span className="field-label">Manufacturer</span>
              <CommitText small value={l.manufacturer} onCommit={(v) => set({ manufacturer: v.trim() })} maxLength={180} />
            </label>
            <label className="field">
              <span className="field-label">System</span>
              <CommitText small list={`${listIds}-systems`} value={l.system} onCommit={(v) => set({ system: v.trim() })} maxLength={100} />
            </label>
            <label className="field">
              <span className="field-label">Phase</span>
              <CommitText small list={`${listIds}-phases`} value={l.phase} onCommit={(v) => set({ phase: v.trim() })} maxLength={100} />
            </label>
            {showCosts && (
              <label className="field">
                <span className="field-label">{isLabor ? 'Internal cost / hr' : 'Internal unit cost'}</span>
                <MoneyInput small cents={l.costCents} max={maxLineCostCents(l)} onCommit={(v) => set(editLineCost(l, v))} />
              </label>
            )}
            {showCosts && l.kind === 'equipment' && (
              <label className="field">
                <span className="field-label">Markup (%)</span>
                {l.costCents > 0 ? (
                  <PercentInput
                    small
                    aria-label={`Markup (%) for ${l.name}`}
                    bps={lineMarkupBps(l) ?? 0}
                    maxBps={maxMarkupBps(l.costCents)}
                    onCommit={(v) => set(editLineMarkup(l, v))}
                  />
                ) : (
                  <input className="input input-s" disabled placeholder="Enter unit cost first" />
                )}
              </label>
            )}
            <label className="field">
              <span className="field-label">Category</span>
              <CommitText small list={`${listIds}-categories`} value={l.category} onCommit={(v) => set({ category: v.trim() })} maxLength={100} />
            </label>
            {!isLabor && (
              <label className="field">
                <span className="field-label">Install hours per unit</span>
                <DecimalInput small value={l.laborHours} places={3} min={0} max={1000} suffix="hr" onCommit={(v) => set({ laborHours: v })} />
              </label>
            )}
            <label className="field">
              <span className="field-label">Labor type</span>
              <CommitText small value={l.laborType} onCommit={(v) => set({ laborType: v.trim() })} maxLength={100} placeholder="e.g. Programming" />
            </label>
            {libraryRates.length > 0 && (
              <label className="field">
                <span className="field-label">Labor rate from library</span>
                <Select
                  sizeVariant="s"
                  aria-label={`Labor rate for ${l.name}`}
                  value={libraryRates.find((r) => r.name === l.laborType && r.data.rateCents === l.laborRateCents)?.id ?? ''}
                  onChange={(e) => {
                    const r = libraryRates.find((x) => x.id === e.target.value);
                    set(
                      r
                        ? { laborType: r.name, laborRateCents: r.data.rateCents, laborCostCents: r.data.costCents }
                        : { laborRateCents: null, laborCostCents: null },
                    );
                  }}
                >
                  <option value="">Proposal rate</option>
                  {libraryRates.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} · {formatCents(r.data.rateCents)}/h
                    </option>
                  ))}
                </Select>
              </label>
            )}
            {!isLabor && (
              <>
                <div className="field">
                  <span className="field-label">Labor sell rate override</span>
                  <OverrideMoney
                    value={l.laborRateCents}
                    fallback={rates.laborRateCents}
                    onCommit={(v) => set({ laborRateCents: v })}
                    label="labor sell rate"
                  />
                </div>
                {showCosts && (
                  <div className="field">
                    <span className="field-label">Labor cost rate override</span>
                    <OverrideMoney
                      value={l.laborCostCents}
                      fallback={rates.laborCostCents}
                      onCommit={(v) => set({ laborCostCents: v })}
                      label="labor cost rate"
                    />
                  </div>
                )}
              </>
            )}
            <label className="field">
              <span className="field-label">Option group</span>
              <CommitText
                small
                list={`${listIds}-optgroups`}
                value={l.optionGroup}
                onCommit={(v) => set({ optionGroup: v.trim() })}
                maxLength={100}
                placeholder="Only one included per group"
              />
            </label>
            <label className="field le-span-2">
              <span className="field-label">Photo URL</span>
              <CommitText small value={l.imageUrl} onCommit={(v) => set({ imageUrl: v.trim() })} maxLength={2000} placeholder="https://… or /api/assets/…" />
            </label>
            <div className="le-flags le-span-2">
              <label className="check">
                <input type="checkbox" checked={l.taxable} onChange={(e) => set({ taxable: e.target.checked })} />
                <span>Taxable</span>
              </label>
              <label className="check">
                <input type="checkbox" checked={l.optional} onChange={(e) => set({ optional: e.target.checked, selected: e.target.checked ? false : true })} />
                <span>Optional item</span>
              </label>
              {l.optional && (
                <label className="check">
                  <input type="checkbox" checked={l.selected} onChange={(e) => set({ selected: e.target.checked })} />
                  <span>Included in totals</span>
                </label>
              )}
            </div>
            {lt && showCosts && (
              <div className="le-span-2 xs muted">
                Extended cost {formatCents(lt.extendedCostCents)}
                {!isLabor && lt.laborHundredths > 0 && (
                  <>
                    {' '}
                    · attached labor {formatHundredthsHours(lt.laborHundredths)} ≈ {formatCents(lt.laborCents)} (totals group labor by rate)
                  </>
                )}
                {l.productId && <> · copied from catalog; later catalog edits do not change this line</>}
              </div>
            )}
          </fieldset>
        </div>
      )}
    </li>
  );
});

function OverrideMoney({ value, fallback, onCommit, label }: { value: number | null; fallback: number; onCommit: (v: number | null) => void; label: string }) {
  if (value === null) {
    return (
      <div className="row" style={{ gap: 6 }}>
        <span className="small muted">Quote default {formatCents(fallback)}/hr</span>
        <Button size="s" variant="ghost" onClick={() => onCommit(fallback)} aria-label={`Override ${label}`}>
          Override
        </Button>
      </div>
    );
  }
  return (
    <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
      <MoneyInput small cents={value} onCommit={(v) => onCommit(v)} aria-label={label} />
      <Button size="s" variant="ghost" onClick={() => onCommit(null)} aria-label={`Use quote default ${label}`}>
        Default
      </Button>
    </div>
  );
}
