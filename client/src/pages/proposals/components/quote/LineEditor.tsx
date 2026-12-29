import { Button as KitButton } from '@/components/ui/button';
import { DisclosureButton } from '@/components/ui/disclosure';
import { Checkbox } from '@/components/ui/checkbox';
import { stockEdit, wireStock, wiringWork } from '@shared/proposals/crew-plan';
import { SearchField } from '@/components/ui/search-field';
import { EmptyState } from '@/components/ds/empty-state';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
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
import { memo, type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { QuoteTotals } from '@shared/proposals/calc';
import { calculateQuote, isLineIncluded } from '@shared/proposals/calc';
import { formatCents, formatHundredthsHours } from '@shared/proposals/money';
import type { Product, QuoteLine } from '@shared/proposals/schemas';
import { LIMITS } from '@shared/proposals/constants';
import {
  baseLine,
  batchMove,
  batchRemove,
  checkStateOf,
  distinctValues,
  editLinePrice,
  filterLines,
  groupKeyOf,
  groupLines,
  laborLine,
  lineFromProduct,
  moveLine,
  newLineId,
  pruneSelection,
  reorderLines,
  selectionSummary,
  toggleInSet,
  toggleMany,
} from '../../lib/quoteView';
import { Badge, Banner, Button, ConfirmDialog, Input, Menu, ProductThumb } from '../ui';
import { DecimalInput, MoneyInput } from './inputs';
import { ProductPicker } from './ProductPicker';
import './quote.css';
import { QuoteItemDrawer } from './QuoteItemDrawer';
import { QuoteViewMenu, groupChoices, grouping, type GroupChoice } from './QuoteViewMenu';
import { cellValue, columns, displayKey, orderRows, readDisplay, type Display, type Group, type Stock } from './quoteDisplay';
import { useQuoteStock } from './useQuoteStock';
import { CatalogBar } from './CatalogBar';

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
  pendingReview?: ReactNode;
}

interface ViewState {
  groupBy: Group;
  nested: boolean;
  query: string;
  groupKey: string | null;
  paneOpen: boolean;
}

function loadView(key?: string): ViewState {
  const d: ViewState = { groupBy: 'location', nested: true, query: '', groupKey: null, paneOpen: true };
  if (!key) return d;
  try {
    const raw = sessionStorage.getItem(`fl-lines-${key}`);
    if (raw) {
      const p = JSON.parse(raw);
      const groupBy = p.groupBy === 'system' || p.groupBy === 'none' ? p.groupBy : 'location';
      return { ...d, groupBy, nested: groupBy !== 'none' && p.nested !== false, paneOpen: p.paneOpen !== false };
    }
  } catch {
    /* storage unavailable */
  }
  return d;
}

function Indeterminate({
  state,
  onChange,
  label,
  disabled,
}: {
  state: 'none' | 'some' | 'all';
  onChange: () => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <Checkbox checked={state === 'some' ? 'indeterminate' : state === 'all'} onChange={onChange} aria-label={label} disabled={disabled} />
  );
}

const facets = { location: 'Locations', system: 'Systems' } as const;
type Facet = keyof typeof facets;
const facetKeys = Object.keys(facets) as Facet[];

const KIND_LABEL: Record<QuoteLine['kind'], string> = { equipment: 'Equipment', labor: 'Labor', allowance: 'Allowance' };

/**
 * Reusable proposal line editor: grouping pane, search, filter, selection with
 * batch move/remove, drag-and-drop reordering with keyboard + explicit move
 * buttons, inline edits and a details panel for every line field.
 */
export function LineEditor({ lines, onChange, totals, rates, disabled, showCosts = true, viewKey, pendingReview }: LineEditorProps) {
  const [view, setView] = useState<ViewState>(() => loadView(viewKey));
  const hasLines = lines.length > 0;
  const [searchOpen, setSearchOpen] = useState(false);
  const searchButton = useRef<HTMLButtonElement>(null);
  const closeSearch = (clearGroup = false) => {
    setSearchOpen(false);
    setView(v => ({ ...v, query: '', groupKey: clearGroup ? null : v.groupKey }));
    searchButton.current?.focus();
  };
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [itemId, setItemId] = useState<string | null>(null);
  const [replacement, setReplacement] = useState<string | null>(null);
  const [display, setDisplay] = useState<Display>(() => readDisplay(showCosts));
  const main = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    if (main.current) observer.observe(main.current);
    return () => observer.disconnect();
  }, []);
  const stacked =
    width < Math.max(520, 320 + display.columns.length * 83) || (display.columns.length > 5 && width < 346 + display.columns.length * 130);
  const manual = display.order === 'manual';
  const changeDisplay = (next: Display) => {
    setDisplay(next);
    try {
      localStorage.setItem(displayKey, JSON.stringify(next));
    } catch {
      /* Optional preferences */
    }
  };
  const item = lines.find((l) => l.id === itemId);
  const replacing = lines.find((l) => l.id === replacement);
  const stockColumns = display.columns.some((c) => c === 'available' || c === 'length' || c === 'unit');
  const stock = useQuoteStock(stockColumns ? lines : item ? [item] : [], stockColumns || !!item, display.columns.includes('available'));
  const secondary = view.nested && view.groupBy !== 'none' ? (view.groupBy === 'location' ? 'system' : 'location') : 'none';
  const [openGroups, setOpenGroups] = useState<Set<string>>(() => new Set([view.groupBy]));
  const [pickerOpen, setPickerOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState('');
  const [confirmRemove, setConfirmRemove] = useState<null | { ids: Set<string>; label: string }>(null);
  const [announce, setAnnounce] = useState('');
  const ids = useId();

  useEffect(() => {
    if (!viewKey) return;
    try {
      sessionStorage.setItem(`fl-lines-${viewKey}`, JSON.stringify({ groupBy: view.groupBy, nested: view.nested, paneOpen: view.paneOpen }));
    } catch {
      /* ignore */
    }
  }, [view.groupBy, view.nested, view.paneOpen, viewKey]);

  useEffect(() => {
    setSelected(s => !s.size ? s : disabled ? new Set() : pruneSelection(s, lines));
  }, [lines, disabled]);

  // Removing the last line must not leave a hidden filter for the next item.
  useEffect(() => {
    if (hasLines) return;
    setSearchOpen(false);
    setView(v => v.query ? { ...v, query: '' } : v);
  }, [hasLines]);

  // The navigator includes installation. Use the same per-rate rounding as the proposal,
  // independent of the display options for individual item prices.
  const withLabor = useCallback(
    (items: QuoteLine[]) =>
      calculateQuote({
        lines: items,
        laborRateCents: rates.laborRateCents,
        laborCostCents: rates.laborCostCents,
        discountBps: 0,
        taxBps: 0,
        laborTaxBps: 0,
        adjustments: [],
      }, lines).subtotalCents,
    [lines, rates.laborRateCents, rates.laborCostCents],
  );
  const allGroups = useMemo(() => groupLines(lines, view.groupBy, totals), [lines, view.groupBy, totals]);
  const filtered = useMemo(() => filterLines(lines, view), [lines, view]);
  const visibleGroups = useMemo(() => groupLines(filtered, view.groupBy, totals), [filtered, view.groupBy, totals]);
  const visibleIds = useMemo(() => filtered.map((l) => l.id), [filtered]);
  const summary = selectionSummary(selected, visibleIds);
  const locations = useMemo(() => distinctValues(lines, 'location'), [lines]);
  const systems = useMemo(() => distinctValues(lines, 'system'), [lines]);
  const optionGroups = useMemo(() => distinctValues(lines, 'optionGroup'), [lines]);
  const sections = useMemo(
    () =>
      visibleGroups.map((g) => ({
        ...g,
        tables: groupLines(g.lines, secondary).map((t) => ({ ...t, lines: orderRows(t.lines, display.order, totals) })),
      })),
    [visibleGroups, secondary, display.order, totals],
  );
  const sequence = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const g of sections)
      for (const t of g.tables) {
        const ids = t.lines.map((l) => l.id);
        for (const id of ids) map.set(id, ids);
      }
    return map;
  }, [sections]);
  const itemSequence = item && manual ? (sequence.get(item.id) ?? []) : [];

  const atLimit = Object.keys(totals?.lines ?? lines).length >= LIMITS.quoteLines;
  const standaloneHours = lines.reduce((sum, l) =>
    sum + (l.kind === 'labor' && totals?.lines[l.id]?.included ? totals.lines[l.id].laborHundredths : 0), 0);
  const browse = useMemo(() => facetKeys.map((by) => ({ by, groups: groupLines(lines, by, totals) })), [lines, totals]);
  const activeGroup = allGroups.find((g) => g.key === view.groupKey);
  const chooseGroup = (groupBy: Group, groupKey: string | null, nested = view.nested) => {
    setView((v) => ({ ...v, groupBy, groupKey, nested }));
    setOpenGroups((prev) => new Set(prev).add(groupBy));
    setCollapsed(new Set());
  };
  useEffect(() => {
    if (view.groupKey !== null && !activeGroup) setView((v) => ({ ...v, groupKey: null }));
  }, [view.groupKey, activeGroup]);
  const selectGrouping = (key: GroupChoice) => {
    if (key === 'locationSystem' || key === 'systemLocation') chooseGroup(key === 'locationSystem' ? 'location' : 'system', null, true);
    else chooseGroup(key, null, false);
  };
  const group = grouping(view.groupBy, view.nested);
  const filterActive = view.query.trim() !== '' || view.groupKey !== null;
  const defaultRoom = view.groupBy === 'location' && view.groupKey !== null ? view.groupKey : (locations[locations.length - 1] ?? '');

  const update = useCallback(
    (id: string, patch: Partial<QuoteLine>) => {
      onChange(lines.map((l) => (l.id === id ? stockEdit({ ...l, ...patch }, l) : l)));
    },
    [lines, onChange],
  );

  const add = (newLines: QuoteLine[]) => {
    const contextualLines = newLines.map((l) => {
      if (view.groupKey !== null && view.groupBy === 'system') return { ...l, [view.groupBy]: view.groupKey };
      return l;
    });
    const space = LIMITS.quoteLines - Object.keys(totals?.lines ?? lines).length;
    const accepted = contextualLines.slice(0, Math.max(0, space));
    onChange([...lines, ...accepted]);
    if (accepted.length < newLines.length)
      setAnnounce(`Only ${accepted.length} of ${newLines.length} lines were added: a proposal can have at most ${LIMITS.quoteLines} lines.`);
    else setAnnounce(`Added ${accepted.length} ${accepted.length === 1 ? 'line' : 'lines'}.`);
    if (accepted.length) {
      setSearchOpen(false);
      setCollapsed((c) => new Set([...c].filter((key) => !accepted.some((l) => groupKeyOf(l, view.groupBy) === key))));
      setView((v) => ({
        ...v,
        query: '',
        groupKey: v.groupKey !== null && accepted.every((l) => groupKeyOf(l, v.groupBy) === v.groupKey) ? v.groupKey : null,
      }));
    }
    if (accepted.length === 1 && !accepted[0].productId) {
      setItemId(accepted[0].id);
    }
  };

  const addOneTime = (name: string) => add([baseLine({ name, location: defaultRoom })]);

  const onPick = (products: Product[], location: string) => {
    if (replacement) {
      if (!replacing || disabled || products.length !== 1) return;
      const { id, quantity, system, phase, optional, selected, optionGroup } = replacing;
      const next = { ...lineFromProduct(products[0], location), id, quantity, system, phase, optional, selected, optionGroup };
      onChange(lines.map((l) => (l.id === id ? next : l)));
      setItemId(id);
      return;
    }
    add(products.map((p) => lineFromProduct(p, location)));
  };

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = (e: DragEndEvent) => {
    const from = String(e.active.id);
    const to = e.over ? String(e.over.id) : null;
    if (disabled || !manual || !to || from === to) return;
    if (!sequence.get(from)?.includes(to)) {
      setAnnounce('Lines can be reordered within their group. Use “Move to room” to change rooms.');
      return;
    }
    onChange(reorderLines(lines, from, to));
  };

  return (
    <div className={`le ${hasLines ? 'le-with-lines' : ''} ${hasLines && view.paneOpen ? 'le-with-pane' : ''} ${display.compact ? 'le-compact' : ''}`}>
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
      <datalist id={`${ids}-optgroups`}>
        {optionGroups.map((l) => (
          <option key={l} value={l} />
        ))}
      </datalist>
      <div className="sr-only" aria-live="polite">
        {disabled && filterActive ? `Showing ${visibleIds.length} of ${lines.length} lines` : announce}
      </div>

      <div className="le-body">
        {hasLines && view.paneOpen && (
          <nav className="le-pane" aria-label="View by">
            <div className="le-pane-title mb-1.5">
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
            <KitButton surface="result" className="le-pane-item justify-between" type="button" aria-pressed={!activeGroup} data-state={!activeGroup ? "checked" : "unchecked"} onClick={() => chooseGroup(view.groupBy, null)}>
              All Items <span>{formatCents(withLabor(lines))}</span>
            </KitButton>
            {browse.map(({ by, groups }) => (
              <div key={by} className="le-facet">
                <DisclosureButton
                  className="le-facet-toggle w-full py-1.5"
                  expanded={openGroups.has(by)}
                  onClick={() => {
                    if (!openGroups.has(by)) chooseGroup(by, null);
                    else setOpenGroups((o) => toggleInSet(o, by));
                  }}
                >
                  {facets[by]}
                </DisclosureButton>
                {openGroups.has(by) &&
                  (groups.length ? (
                    groups.map((g) => (
                      <KitButton surface="result"
                        key={g.key}
                        data-state={view.groupBy === by && view.groupKey === g.key ? "checked" : "unchecked"}
                        type="button"
                        className="le-pane-item justify-between"
                        aria-pressed={view.groupBy === by && view.groupKey === g.key}
                        onClick={() => chooseGroup(by, view.groupBy === by && view.groupKey === g.key ? null : g.key)}
                      >
                        <span className="min-w-0 [overflow-wrap:anywhere]">{g.label}</span>
                        <span>{formatCents(withLabor(g.lines))}</span>
                      </KitButton>
                    ))
                  ) : (
                    <small className="muted">No items yet</small>
                  ))}
              </div>
            ))}
          </nav>
        )}
        <LayoutStack className="le-main" space="related" ref={main}>
          {hasLines ? (
            <LayoutRow className="le-title">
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
              <Select value={group} onValueChange={key => selectGrouping(key as GroupChoice)}>
                <SelectTrigger density="compact" inset="compact" className="le-group-picker" aria-label="Group lines by">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="start">
                  {Object.entries(groupChoices).map(([key, label]) => (
                    <SelectItem key={key} value={key}>
                      {key === 'locationSystem' ? 'Location → system' : key === 'systemLocation' ? 'System → location' : label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select
                value={String(activeGroup ? allGroups.indexOf(activeGroup) : -1)}
                onValueChange={value => chooseGroup(view.groupBy, allGroups[Number(value)]?.key ?? null)}
              >
                <SelectTrigger density="compact" inset="compact" className="le-group-picker le-mobile-filter" aria-label="Filter group">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end">
                  <SelectItem value="-1">All items</SelectItem>
                  {view.groupBy !== 'none' &&
                    allGroups.map((g, i) => (
                      <SelectItem value={String(i)} key={g.key}>
                        {g.label} · {formatCents(withLabor(g.lines))}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
              {pendingReview}
            </LayoutRow>
          ) : pendingReview}
          {(hasLines || !disabled) && (
            <LayoutRow className="le-toolbar">
              <h3>Items &amp; Labor</h3>
              {hasLines && view.groupBy !== 'none' && (
                <div className="le-disclosure inline-flex gap-1">
                  <Button
                    size="s"
                    iconOnly
                    icon={<ChevronsDown />}
                    aria-label="Expand all"
                    title="Expand all"
                    onClick={() => setCollapsed(new Set())}
                  />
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
              {hasLines && !manual && (
                <Button
                  size="s"
                  variant="ghost"
                  onClick={() => changeDisplay({ ...display, order: 'manual' })}
                  className="le-unsort"
                  aria-label="Restore display order"
                  inset="compact"
                  title="Restore display order"
                  icon={<X />}
                >
                  <span>Sorted</span>
                </Button>
              )}
              <LayoutRow className="ml-auto justify-end" space="tight">
                {hasLines && (
                  <Button
                    ref={searchButton}
                    size="s"
                    variant={searchOpen ? 'signal' : 'ghost'}
                    inset="compact"
                    aria-label={searchOpen ? 'Close quote search' : 'Search quote items'}
                    aria-expanded={searchOpen}
                    icon={searchOpen ? <X aria-hidden /> : <Search aria-hidden />}
                    onClick={() => searchOpen ? closeSearch() : setSearchOpen(true)}
                  >
                    {searchOpen ? 'Close' : 'Search items'}
                  </Button>
                )}
                {!disabled && (
                  <Menu
                    trigger={
                      <Button size="s" variant="ghost" inset="compact" icon={<Plus aria-hidden />} disabled={atLimit}>
                        New item
                      </Button>
                    }
                    items={[
                      { label: 'Standalone labor (hours)', icon: <Hammer aria-hidden />, onSelect: () => add([laborLine(rates, defaultRoom)]) },
                      {
                        label: 'One-time item',
                        icon: <PackagePlus aria-hidden />,
                        onSelect: () => addOneTime('Custom item'),
                      },
                      {
                        label: 'Allowance',
                        icon: <Wallet aria-hidden />,
                        onSelect: () => add([baseLine({ name: 'Allowance', kind: 'allowance', location: defaultRoom })]),
                      },
                    ]}
                  />
                )}
                {hasLines && <QuoteViewMenu display={display} onChange={changeDisplay} group={group} onGroup={selectGrouping} showCosts={showCosts} />}
              </LayoutRow>
            </LayoutRow>
          )}
          {hasLines && searchOpen && (
            <SearchField
              autoFocus
              label="Search lines"
              placeholder="Search quote items"
              value={view.query}
              onChange={e => {
                const query = e.target.value;
                setView(v => ({ ...v, query }));
              }}
              onKeyDown={e => {
                if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
                e.preventDefault();
                closeSearch();
              }}
            />
          )}
          {!disabled && (
            <CatalogBar onOneTime={addOneTime} hidden={searchOpen && hasLines} disabled={atLimit} room={defaultRoom} onBrowse={() => setPickerOpen(true)} onAdd={(p) => onPick([p], defaultRoom)} />
          )}
          {/* --------------------------------------------------------- selection bar */}
          {!disabled && (visibleIds.length > 0 || summary.selected > 0) && (
            <LayoutRow className={summary.selected || filterActive ? 'le-selbar active' : 'le-selbar'} role="region" aria-label="Line selection">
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
              {summary.selected > 0 && (
                <div className="le-batch">
                  <Input
                    sizeVariant="s"
                    list={`${ids}-rooms`}
                    placeholder="Room name"
                    aria-label="Move selected lines to room"
                    value={moveTarget}
                    onChange={(e) => setMoveTarget(e.target.value)}
                    maxLength={100}
                    className="w-36 max-w-full"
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
            </LayoutRow>
          )}
          {!hasLines ? (
            <EmptyState
              density="compact"
              className="le-empty rounded-surface border border-line"
              icon={PackagePlus}
              title="No lines yet."
              description={disabled ? undefined : 'Search above or choose New item.'}
            />
          ) : filtered.length === 0 ? (
            <EmptyState
              density="compact"
              className="le-empty rounded-surface border border-line"
              title="No lines match this filter."
              onClearFilter={() => closeSearch(true)}
            />
          ) : (
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
              {sections.map((g) => {
                const isCollapsed = collapsed.has(g.key);
                const gIds = g.lines.map((l) => l.id);
                return (
                  <section key={g.key} className="le-group" aria-label={view.groupBy === 'none' ? 'All lines' : `${g.label} lines`}>
                    {view.groupBy !== 'none' && (
                      <div className="le-group-head">
                        {!disabled && (
                          <label className="le-hit">
                            <Indeterminate
                              state={checkStateOf(selected, gIds)}
                              onChange={() => setSelected((s) => toggleMany(s, gIds))}
                              label={`Select all shown lines in ${g.label}`}
                            />
                          </label>
                        )}
                        <DisclosureButton
                          expanded={!isCollapsed}
                          onClick={() => setCollapsed((c) => toggleInSet(c, g.key))}
                        >
                          <span className="le-group-label">{g.label}</span>
                          {' '}<span className="le-group-meta">
                            {g.count} {g.count === 1 ? 'line' : 'lines'}
                          </span>
                        </DisclosureButton>
                        <span className="le-group-total">
                          {g.hundredths > 0 && <span className="muted small">{formatHundredthsHours(g.hundredths)} · </span>}
                          <span className="money">{formatCents(withLabor(g.lines))}</span>
                        </span>
                      </div>
                    )}
                    {!isCollapsed &&
                      g.tables.map((table) => {
                        const rowIds = table.lines.map((l) => l.id);
                        return (
                          <SortableContext key={table.key} items={rowIds} strategy={verticalListSortingStrategy}>
                            {secondary !== 'none' && <div className="le-system">{table.label}</div>}
                            <div
                              className={stacked ? 'le-table stacked' : 'le-table'}
                              data-count={display.columns.length}
                              style={{ '--optional': display.columns.length } as React.CSSProperties}
                            >
                              <div className="le-columns" aria-hidden>
                                <span>Item</span>
                                <span>Qty</span>
                                {display.columns.map((k) => (
                                  <span key={k}>
                                    {columns[k]}
                                    {(k === 'total' && display.priceWithLabor) || (k === 'totalCost' && display.costWithLabor) ? ' + labor' : ''}
                                  </span>
                                ))}
                              </div>
                              <ul className="le-rows">
                                {table.lines.map((l) => (
                                  <LineRow
                                    key={l.id}
                                    line={l}
                                    lt={totals?.lines[l.id]}
                                    disabled={!!disabled}
                                    display={display}
                                    stock={stock.get(l.id)}
                                    checked={selected.has(l.id)}
                                    costRate={rates.laborCostCents}
                                    onToggleCheck={() => setSelected((s) => toggleInSet(s, l.id))}
                                    onOpen={() => setItemId(l.id)}
                                    onUpdate={update}
                                  />
                                ))}
                              </ul>
                            </div>
                          </SortableContext>
                        );
                      })}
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
                // Reuse the full total so minute-level allowances are rounded once across devices.
                const hundredths = k === 'standaloneLaborCents' ? standaloneHours : totals.laborHundredths - standaloneHours;
                return hundredths || totals[k] ? (
                  <div key={k}>
                    <span>{k === 'attachedLaborCents' ? 'Equipment labor' : 'Standalone labor'}</span>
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
        </LayoutStack>
      </div>

      {item && (
        <QuoteItemDrawer
          key={item.id}
          line={item}
          separateWiring={lines.some((line) => wiringWork(line) && (!line.optional || line.selected))}
          lt={totals?.lines[item.id]}
          disabled={!!disabled}
          showCosts={showCosts}
          listIds={ids}
          sellUnit={stock.get(item.id)?.unit}
          rates={rates}
          first={itemSequence[0] === item.id || !itemSequence.length}
          last={itemSequence.at(-1) === item.id || !itemSequence.length}
          onUpdate={update}
          onMove={(dir) => {
            const next = moveLine(lines, item.id, dir, itemSequence);
            if (next !== lines) {
              onChange(next);
              setAnnounce(`Moved ${item.name} ${dir < 0 ? 'up' : 'down'}.`);
            }
          }}
          canCopy={!atLimit}
          onCopy={() => {
            if (disabled || atLimit) return;
            const copy = { ...item, ...(wireStock(item) && { laborBasis: 'total' as const, laborHours: 0 }),
              id: newLineId(), selected: item.optional ? false : item.selected };
            const next = lines.slice();
            next.splice(lines.indexOf(item) + 1, 0, copy);
            onChange(next);
            setItemId(copy.id);
            setAnnounce('Copied ' + item.name);
          }}
          onReplace={() => {
            setReplacement(item.id);
            setItemId(null);
            setPickerOpen(true);
          }}
          onRemove={() => {
            setItemId(null);
            setConfirmRemove({ ids: new Set([item.id]), label: item.name });
          }}
          onClose={() => setItemId(null)}
        />
      )}
      <ProductPicker
        open={pickerOpen}
        onOpenChange={(open) => {
          setPickerOpen(open);
          if (!open) setReplacement(null);
        }}
        onPick={onPick}
        replacing={replacing?.name}
        defaultLocation={replacing?.location ?? defaultRoom}
        locations={locations}
      />
      <ConfirmDialog
        open={!!confirmRemove}
        onOpenChange={(o) => !o && setConfirmRemove(null)}
        title="Remove lines from this draft?"
        body={
          <>
            Remove <strong>{confirmRemove?.label}</strong> from this proposal draft? This only changes the unsaved draft; catalog products are not
            affected.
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
  lt?: QuoteTotals['lines'][string];
  disabled: boolean;
  checked: boolean;
  display: Display;
  stock?: Stock;
  costRate: number;
  onToggleCheck: () => void;
  onOpen: () => void;
  onUpdate: (id: string, patch: Partial<QuoteLine>) => void;
}

const LineRow = memo(function LineRow({ line: l, lt, disabled, checked, display, stock, costRate, onToggleCheck, onOpen, onUpdate }: LineRowProps) {
  const draggable = !disabled && display.order === 'manual';
  const { attributes, listeners, setNodeRef, transform, transition, isDragging, setActivatorNodeRef } = useSortable({
    id: l.id,
    disabled: !draggable,
  });
  const style = { transform: CSS.Transform.toString(transform), transition };
  const set = (patch: Partial<QuoteLine>) => onUpdate(l.id, patch);
  const included = isLineIncluded(l);
  const isLabor = l.kind === 'labor';
  return (
    <li
      ref={setNodeRef}
      style={style}
      className={`le-row ${isDragging ? 'is-dragging' : ''} ${checked ? 'is-checked' : ''} ${included ? '' : 'is-excluded'}`}
    >
      <div
        className="le-row-main"
        onClick={(e) => {
          if (!(e.target as Element).closest('button,input,label,select,a')) onOpen();
        }}
      >
        <div className="le-product">
          <div className="le-row-lead">
            {draggable && (
              <KitButton
                surface="drag-handle"
                type="button"
                className="le-handle"
                ref={setActivatorNodeRef}
                {...attributes}
                {...listeners}
                aria-label={`Drag to reorder ${l.name} (Space to pick up, arrows to move)`}
              >
                <GripVertical size={16} aria-hidden />
              </KitButton>
            )}
            {!disabled && (
              <label className="le-hit">
                <Checkbox checked={checked} onChange={onToggleCheck} aria-label={`Select ${l.name}`} />
              </label>
            )}
            {isLabor ? (
              <div className="thumb le-labor-icon" aria-hidden>
                <Hammer size={18} />
              </div>
            ) : (
              <ProductThumb key={l.imageUrl} src={l.imageUrl} alt={l.name} />
            )}
          </div>
          <div className="le-row-info">
            <KitButton surface="line" type="button" data-tap="inline" className="le-name truncate" aria-haspopup="dialog" aria-label={`Show all fields for ${l.name}`} onClick={onOpen}>
              <strong>{l.name}</strong>
            </KitButton>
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
          {display.columns.map((k) => {
            const amount = cellValue(k, l, lt, costRate, display, stock);
            const label = columns[k] + ((k === 'total' && display.priceWithLabor) || (k === 'totalCost' && display.costWithLabor) ? ' + labor' : '');
            if (k === 'price' && !disabled)
              return (
                <label key={k} className="le-cell le-cell-price">
                  <span className="le-price-read" aria-hidden>
                    {amount}
                  </span>
                  <span className="le-cell-label">{isLabor ? 'Rate / hr' : label}</span>
                  <MoneyInput
                    small
                    aria-label={`${isLabor ? 'Hourly rate' : 'Unit price'} for ${l.name}`}
                    cents={l.priceCents}
                    onCommit={(v) => set(editLinePrice(l, v))}
                  />
                </label>
              );
            return (
              <div key={k} className="le-cell" title={label}>
                <span className="le-cell-label">{label}</span>
                <span className={k === 'total' ? 'money le-ext' : ''}>{amount}</span>
              </div>
            );
          })}
        </div>
        <div className="le-row-actions">
          {l.optional && !disabled && (
            <label className="check le-include">
              <Checkbox checked={l.selected} onChange={(e) => set({ selected: e.target.checked })} />
              <span className="xs">Include</span>
            </label>
          )}
          <ChevronRight size={16} aria-hidden />
        </div>
      </div>
    </li>
  );
});
