import { LayoutRow } from '@/components/ui/layout-stack';
import { deviceHours, PROGRAMMING_RATE_CENTS, wireStock, wireTotal } from '@shared/proposals/crew-plan';
import { ArrowDown, ArrowUp, ChevronDown, Copy, Ellipsis, Replace, Trash2 } from 'lucide-react';
import { useRef, type ReactNode } from 'react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { EditIcon } from '@/components/ds/edit-icon';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { usesDeviceLabor, type LineTotals } from '@shared/proposals/calc';
import { LIMITS } from '@shared/proposals/constants';
import { formatCents, formatHundredthsHours } from '@shared/proposals/money';
import { activeItems } from '@shared/proposals/proposalLibrary';
import type { QuoteLine } from '@shared/proposals/schemas';
import { editLineCost, editLineMarkup, editLinePrice, lineMarkupBps, maxLineCostCents, maxMarkupBps } from '../../lib/quoteView';
import { useWorkspace } from '../../lib/workspace';
import { Button, Checkbox, Input, Menu, ProductThumb, Select, Textarea } from '../ui';
import { CommitText, DecimalInput, MoneyInput, PercentInput } from './inputs';
import './quote-item-drawer.css';

interface QuoteItemDrawerProps {
  line: QuoteLine;
  separateWiring?: boolean;
  lt?: LineTotals;
  disabled: boolean;
  showCosts: boolean;
  first: boolean;
  last: boolean;
  listIds: string;
  rates: { laborRateCents: number; laborCostCents: number };
  onUpdate: (id: string, patch: Partial<QuoteLine>) => void;
  onMove: (dir: -1 | 1) => void;
  canCopy?: boolean;
  sellUnit?: string;
  onCopy: () => void;
  onReplace: () => void;
  onRemove: () => void;
  onClose: () => void;
}

function ItemSection({ title, value, open, id, children }: { title: string; id?: string; value?: ReactNode; open?: boolean; children: ReactNode }) {
  return (
    <details id={id} open={open}>
      <summary>
        <ChevronDown aria-hidden size={16} />
        {title}
        {value && <span className="ml-auto text-right tabular-nums">{value}</span>}
      </summary>
      <div className="qi-fields">{children}</div>
    </details>
  );
}

function Rate({ label, value, fallback, onCommit }: { label: string; value: number | null; fallback: number; onCommit: (v: number | null) => void }) {
  return (
    <div className="qi-rate">
      <span>{label}</span>
      {value === null ? (
        <span className="ml-auto tabular-nums">{formatCents(fallback)}/hr</span>
      ) : (
        <MoneyInput small cents={value} onCommit={onCommit} aria-label={label} />
      )}
      <Button
        size="s"
        variant="ghost"
        onClick={() => onCommit(value === null ? fallback : null)}
        aria-label={value === null ? `Override ${label}` : `Use quote default ${label}`}
      >
        {value === null ? 'Override' : 'Default'}
      </Button>
    </div>
  );
}

export function QuoteItemDrawer({
  line: l,
  separateWiring,
  lt,
  disabled,
  showCosts,
  first,
  last,
  listIds,
  rates,
  onUpdate,
  onMove,
  canCopy = true,
  sellUnit,
  onCopy,
  onReplace,
  onRemove,
  onClose,
}: QuoteItemDrawerProps) {
  const title = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const libraryRates = activeItems(useWorkspace().data?.library ?? [], 'labor_rate');
  const isLabor = l.kind === 'labor';
  const stock = wireStock(l);
  const set = (patch: Partial<QuoteLine>) => onUpdate(l.id, patch);
  const split = usesDeviceLabor(l) ? l.deviceLabor : undefined;
  const editMinutes = (field: 'installMinutes' | 'programmingMinutes', minutes: number) => {
    if (!split) return;
    // An installation change alone must preserve automatic programming for connected devices.
    const deviceLabor = { ...split, [field]: minutes, ...(field === 'programmingMinutes' && { fixed: true }) };
    set({ deviceLabor, laborHours: deviceHours(deviceLabor), laborRateCents: null });
  };
  const margin = showCosts && l.priceCents ? (((l.priceCents - l.costCents) * 100) / l.priceCents).toFixed(1) + '%' : '—';
  const jumpTo = useRef<string | null>(null);
  const sectionId = (section: string) => `${listIds}-item-${section}`;
  const showSection = (section: string) => {
    const details = document.getElementById(sectionId(section)) as HTMLDetailsElement | null;
    if (!details) return;
    details.open = true;
    details.querySelector('summary')?.focus({ preventScroll: true });
    details.scrollIntoView({ block: 'start' });
  };

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        className="qi-panel flex w-full max-w-[448px] flex-col gap-0"
        id={`${l.id}-details`}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (document.activeElement instanceof HTMLButtonElement) opener.current = document.activeElement;
          title.current?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          opener.current?.focus({ preventScroll: true });
        }}
        onPointerDownOutside={() => {
          // Draft inputs commit on blur. The backdrop can otherwise unmount the input before blur fires.
          if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
        }}
      >
        {!disabled && (
          <Menu
            trigger={<Button size="s" className="qi-actions" iconOnly aria-label="Item actions" icon={<Ellipsis />} />}
            items={[
              { label: 'Move up', icon: <ArrowUp />, disabled: first, onSelect: () => onMove(-1) },
              { label: 'Move down', icon: <ArrowDown />, disabled: last, onSelect: () => onMove(1) },
              { label: 'Remove item', icon: <Trash2 />, separatorBefore: true, onSelect: onRemove },
            ]}
          />
        )}
        <div className="qi-scroll">
          {!isLabor && l.imageUrl && (
            <div className="fl-root fl-pane-body qi-photo">
              <ProductThumb key={l.imageUrl} src={l.imageUrl} size="l" alt={l.name} />
            </div>
          )}
          <SheetHeader className="pr-0">
            <LayoutRow wrap={false}>
              <SheetTitle ref={title} tabIndex={-1} className="line-clamp-2 outline-none">
                {l.name}
              </SheetTitle>
              {!disabled && (
                <Button size="s" variant="ghost" iconOnly aria-label="Edit item details" icon={<EditIcon />} onClick={() => showSection('description')} />
              )}
            </LayoutRow>
            <SheetDescription className="line-clamp-2">
              {l.description || [l.manufacturer, l.model || l.sku].filter(Boolean).join(' · ') || (!l.productId && l.kind === 'equipment' && !l.ruleKey ? 'One-time item · Only on this proposal' : 'Quote item')}
            </SheetDescription>
          </SheetHeader>
          <div className="fl-root fl-pane-body qi-body">
            <div className="qi-tags">
              <span>
                {isLabor ? 'Hours' : 'Qty'} {l.quantity}
              </span>
              {l.sku && <span>SKU {l.sku}</span>}
              {disabled && <span>Read only</span>}
              {l.optional && <span>{l.selected ? 'Included' : 'Excluded'}</span>}
            </div>
            {lt && (
              <div className="qi-total">
                <strong>{formatCents(lt.extendedCents + (isLabor ? 0 : lt.laborCents))}</strong>
                <span>{!isLabor && lt.laborCents ? 'With labor, excluding taxes' : 'Excluding taxes'}</span>
              </div>
            )}
            {!disabled && (
              <div className="qi-quick">
                <Button size="s" inset="compact" disabled={!canCopy} onClick={onCopy} icon={<Copy />}>
                  Copy item
                </Button>
                {l.kind === 'equipment' && (
                  <Button size="s" inset="compact" onClick={onReplace} icon={<Replace />}>
                    Replace
                  </Button>
                )}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="s" inset="compact" icon={<ChevronDown />}>
                      More
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    onCloseAutoFocus={(event) => {
                      // Let dismissals return to More, but don't scroll a selected section back out of view.
                      if (jumpTo.current) {
                        event.preventDefault();
                        showSection(jumpTo.current);
                        jumpTo.current = null;
                      }
                    }}
                  >
                    {Object.entries({ labor: 'Labor', description: 'Description', options: 'Alternate items', group: 'Location and system' }).map(
                      ([id, label]) => (
                        <DropdownMenuItem
                          key={id}
                          onSelect={() => {
                            jumpTo.current = id;
                          }}
                        >
                          {label}
                        </DropdownMenuItem>
                      ),
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )}
            <fieldset disabled={disabled}>
              <legend className="sr-only">All fields for {l.name}</legend>
              <div className="qi-fields">
                <label className="field">
                  <span className="field-label">{isLabor ? 'Hours' : 'Quantity'}</span>
                  <DecimalInput
                    small
                    aria-label={`${isLabor ? 'Hours' : 'Quantity'} for ${l.name}`}
                    value={l.quantity}
                    places={4}
                    min={LIMITS.quantityMin}
                    max={LIMITS.quantityMax}
                    onCommit={(quantity) => set({ quantity })}
                  />
                </label>
                <div className="qi-row">
                  <span>Sell unit</span>
                  <span>{isLabor ? 'Hour' : sellUnit || '—'}</span>
                </div>
                <Checkbox
                  label="Client selectable option"
                  checked={l.optional}
                  onChange={(e) => set({ optional: e.target.checked, selected: !e.target.checked })}
                />
              </div>
              <ItemSection title="Price summary" open>
                <label className="field">
                  <span className="field-label">{isLabor ? 'Rate / hr' : 'Unit price'}</span>
                  <MoneyInput
                    small
                    aria-label={`${isLabor ? 'Hourly rate' : 'Unit price'} for ${l.name}`}
                    cents={l.priceCents}
                    onCommit={(v) => set(editLinePrice(l, v))}
                  />
                </label>
                <div className="qi-row">
                  <span>{isLabor ? 'Labor' : 'Extended price'}</span>
                  <span>{lt ? formatCents(lt.extendedCents) : '—'}</span>
                </div>
                {!isLabor && lt && (
                  <div className="qi-row">
                    <span>Labor</span>
                    <span>{formatCents(lt.laborCents)}</span>
                  </div>
                )}
              </ItemSection>
              <ItemSection title="Price details" open>
                {showCosts && (
                  <label className="field">
                    <span className="field-label">{isLabor ? 'Internal cost / hr' : 'Unit cost'}</span>
                    <MoneyInput small cents={l.costCents} max={maxLineCostCents(l)} onCommit={(v) => set(editLineCost(l, v))} />
                  </label>
                )}
                {showCosts && l.kind === 'equipment' && (
                  <label className="field">
                    <span className="field-label">Markup</span>
                    {l.costCents > 0 ? (
                      <PercentInput
                        small
                        aria-label={`Markup (%) for ${l.name}`}
                        bps={lineMarkupBps(l) ?? 0}
                        maxBps={maxMarkupBps(l.costCents)}
                        onCommit={(v) => set(editLineMarkup(l, v))}
                      />
                    ) : (
                      <Input sizeVariant="s" disabled placeholder="Enter cost first" />
                    )}
                  </label>
                )}
                {showCosts && (
                  <div className="qi-row">
                    <span>Margin</span>
                    <span>{margin}</span>
                  </div>
                )}
                <Checkbox label="Taxable" checked={l.taxable} onChange={(e) => set({ taxable: e.target.checked })} />
                {lt && showCosts && (
                  <div className="qi-row">
                    <span>Extended cost</span>
                    <span>{formatCents(lt.extendedCostCents)}</span>
                  </div>
                )}
              </ItemSection>
              <ItemSection
                id={sectionId('labor')}
                title="Labor"
                open
                value={
                  lt &&
                  (isLabor ? formatHundredthsHours(lt.laborHundredths) : `${formatHundredthsHours(lt.laborHundredths)} · ${formatCents(lt.laborCents)}`)
                }
              >
                {split ? (
                  <>
                    <div className="grid grid-cols-2 gap-3">
                      {(['installMinutes', 'programmingMinutes'] as const).map((key) => {
                        const label = key === 'installMinutes' ? 'Install' : 'Program';
                        const rate = key === 'installMinutes' ? rates.laborRateCents : PROGRAMMING_RATE_CENTS;
                        return (
                          <label key={key} className="flex min-w-0 flex-col gap-1">
                            <span className="field-label">{label} per unit</span>
                            <DecimalInput
                              small
                              aria-label={`${label} minutes per unit`}
                              value={split[key]}
                              places={0}
                              suffix="min"
                              className="pr-10! max-md:text-base!"
                              max={6000}
                              onCommit={(minutes) => editMinutes(key, minutes)}
                            />
                            <span className="text-small text-muted-foreground tabular-nums">{formatCents(rate)}/hr</span>
                          </label>
                        );
                      })}
                    </div>
                    {!!lt?.hubMinutes && (
                      <span className="text-small text-muted-foreground">+{lt.hubMinutes} min for connected devices. Set programming manually to replace this adjustment.</span>
                    )}
                  </>
                ) : (
                  <label className="field">
                    <span className="field-label">Labor type</span>
                    <CommitText
                      small
                      value={l.laborType}
                      onCommit={(v) => set({ laborType: v.trim() })}
                      maxLength={LIMITS.group}
                      placeholder="Installation"
                    />
                  </label>
                )}
                {!isLabor && !split && (
                  <label className="field">
                    <span className="field-label">{stock ? 'Total cable hours' : 'Install hours per unit'}</span>
                    {stock && separateWiring && !l.laborHours ? (
                      <span className="text-small text-muted-foreground">Edit the wiring labor line</span>
                    ) : (
                      <DecimalInput small value={stock ? wireTotal(l) : l.laborHours} places={stock ? 2 : 3}
                        max={LIMITS.hoursMax} suffix="hr"
                        onCommit={(laborHours) => set({ laborHours, deviceLabor: undefined, ...(stock && { laborBasis: 'total' as const }) })} />
                    )}
                  </label>
                )}
                {!isLabor && !lt?.hubMinutes && libraryRates.length > 0 && (
                  <label className="field qi-wide">
                    <span className="field-label">{split ? 'Use one rate for all labor' : 'Labor rate from library'}</span>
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
                      <option value="">{l.deviceLabor ? 'Separate rates' : 'Proposal rate'}</option>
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
                    {split ? (
                      !lt?.hubMinutes && (
                        <div className="qi-rate">
                          <span>Separate rates</span>
                          <Button size="s" variant="ghost" className="ml-auto" onClick={() => set({ laborRateCents: rates.laborRateCents })}>
                            Use one rate
                          </Button>
                        </div>
                      )
                    ) : (
                      <Rate
                        label="Labor sell rate"
                        value={l.laborRateCents}
                        fallback={rates.laborRateCents}
                        onCommit={(laborRateCents) => set({ laborRateCents })}
                      />
                    )}
                    {showCosts && (
                      <Rate
                        label="Labor cost rate"
                        value={l.laborCostCents}
                        fallback={rates.laborCostCents}
                        onCommit={(laborCostCents) => set({ laborCostCents })}
                      />
                    )}
                  </>
                )}
              </ItemSection>
              <ItemSection id={sectionId('description')} title="Description">
                <label className="field qi-wide">
                  <span className="field-label">Customer description</span>
                  <Textarea rows={3} value={l.description} onChange={(e) => set({ description: e.target.value })} maxLength={LIMITS.description} />
                </label>
                <label className="field qi-wide">
                  <span className="field-label">Item name</span>
                  <CommitText small value={l.name} onCommit={(v) => set({ name: v.trim() || l.name })} maxLength={LIMITS.name} />
                </label>
                <label className="field">
                  <span className="field-label">Type</span>
                  <Select
                    sizeVariant="s"
                    value={l.kind}
                    onChange={(e) => set({ kind: e.target.value as QuoteLine['kind'], deviceLabor: undefined, markupBps: undefined, priceOverride: undefined })}
                  >
                    <option value="equipment">Equipment</option>
                    <option value="allowance">Allowance</option>
                    <option value="labor">Standalone labor</option>
                  </Select>
                </label>
                <label className="field">
                  <span className="field-label">Manufacturer</span>
                  <CommitText small value={l.manufacturer} onCommit={(v) => set({ manufacturer: v.trim() })} maxLength={LIMITS.name} />
                </label>
                <label className="field qi-wide">
                  <span className="field-label">Photo URL</span>
                  <CommitText small value={l.imageUrl} onCommit={(v) => set({ imageUrl: v.trim() })} maxLength={2000} placeholder="https://…" />
                </label>
                {l.productId && <span className="qi-wide muted">Changes apply to this proposal only.</span>}
              </ItemSection>
              <ItemSection
                id={sectionId('options')}
                title="Alternate items"
                open={l.optional || !!l.optionGroup}
                value={l.optional ? (l.selected ? 'Included' : 'Excluded') : undefined}
              >
                {l.optional && <Checkbox label="Included in totals" checked={l.selected} onChange={(e) => set({ selected: e.target.checked })} />}
                <label className="field qi-wide">
                  <span className="field-label">Option group</span>
                  <CommitText
                    small
                    list={`${listIds}-optgroups`}
                    value={l.optionGroup}
                    onCommit={(v) => set({ optionGroup: v.trim() })}
                    maxLength={LIMITS.group}
                    placeholder="Only one included per group"
                  />
                </label>
              </ItemSection>
              <ItemSection id={sectionId('group')} title="Group" open>
                <label className="field">
                  <span className="field-label">Location</span>
                  <CommitText small list={`${listIds}-rooms`} value={l.location} onCommit={(v) => set({ location: v.trim() })} maxLength={LIMITS.group} />
                </label>
                <label className="field">
                  <span className="field-label">System</span>
                  <CommitText small list={`${listIds}-systems`} value={l.system} onCommit={(v) => set({ system: v.trim() })} maxLength={LIMITS.group} />
                </label>
              </ItemSection>
            </fieldset>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
