import { useId, useState, type ReactNode } from 'react';
import { DisclosureButton } from '@/components/ui/disclosure';
import { PROTECH_PRESENTATION, resolvePresentation } from '@shared/proposals/presentation';
import type { Presentation } from '@shared/proposals/schemas';
import { Checkbox, Field, Select } from '../../../components/ui';

const presets = [
  { label: 'ProTech', settings: PROTECH_PRESENTATION },
  { label: 'Full pricing', settings: {
    ...PROTECH_PRESENTATION, showItemPrices: true, showLaborHours: true, discountAsPercent: true,
  } },
  { label: 'Totals only', settings: {
    ...PROTECH_PRESENTATION, showGroupTotals: false, showSystemTotals: false, showOptionalPrices: false,
    showSubtotal: false, separateLabor: false, showDiscount: false,
  } },
].map(({ label, settings }) => ({ label, settings, resolved: resolvePresentation(settings) }));

type Flag = Exclude<keyof Presentation, 'groupBy'>;

export function PresentationSettings({ value, disabled, onChange, children }: {
  children: ReactNode;
  value: Presentation;
  disabled: boolean;
  onChange: (value: Presentation) => void;
}) {
  const detailsId = useId();
  const [expanded, setExpanded] = useState(false);
  const visible = resolvePresentation(value);
  const preset = presets.find(({ resolved }) =>
    (Object.keys(resolved) as (keyof Presentation)[]).every(key => key === 'allowPdfDownload' || resolved[key] === visible[key]));
  const itemPrices = visible.showUnitPrices
    ? visible.showExtendedPrices ? 'both' : 'unit'
    : visible.showExtendedPrices ? 'extended' : 'hidden';

  // Older quotes derive these choices from item prices. Pin their current
  // values before an edit so one change can't reveal unrelated prices.
  const update = (patch: Partial<Presentation>) => onChange({
    showGroupTotals: visible.showGroupTotals,
    showOptionalPrices: visible.showOptionalPrices,
    showSystemTotals: value.showSystemTotals ?? visible.showGroupTotals,
    ...value,
    ...patch,
  });
  const choice = (key: Flag, label: string) => (
    <Checkbox label={label} checked={visible[key]} disabled={disabled}
      onChange={event => update({ [key]: event.target.checked })} />
  );

  return (
    <div className="@container grid gap-2">
      <div className="grid grid-cols-2 items-end gap-2">
        <Field label="Preset">
          {props => (
            <Select {...props} value={preset?.label ?? ''} disabled={disabled} onChange={event => {
              const selected = presets.find(p => p.label === event.target.value);
              if (selected) onChange({ ...selected.settings, allowPdfDownload: visible.allowPdfDownload });
            }}>
              {!preset && <option value="" disabled>Custom</option>}
              {presets.map(p => <option key={p.label}>{p.label}</option>)}
            </Select>
          )}
        </Field>
        <Field label="Item prices">
          {props => (
            <Select {...props} value={itemPrices} disabled={disabled} onChange={event => {
              const mode = event.target.value;
              update({
                showItemPrices: mode !== 'hidden',
                showUnitPrices: mode !== 'extended',
                showExtendedPrices: mode !== 'unit',
              });
            }}>
              <option value="hidden">Hidden</option>
              <option value="unit">Unit price</option>
              <option value="extended">Line total</option>
              <option value="both">Unit + total</option>
            </Select>
          )}
        </Field>
        <Field label="Group by" className="@max-xs:col-span-2">
          {props => (
            <Select {...props} value={visible.groupBySystem ? 'nested' : visible.groupBy} disabled={disabled}
              onChange={event => {
                const grouping = event.target.value;
                const groupBy = grouping === 'system' || grouping === 'phase' ? grouping : 'location';
                update({ groupBy, groupBySystem: grouping === 'nested' });
              }}>
              <option value="nested">Room + system</option>
              <option value="location">Room</option>
              <option value="system">System</option>
              <option value="phase">Phase</option>
            </Select>
          )}
        </Field>
        <div className="grid gap-x-2 @max-xs:col-span-2 @max-xs:grid-cols-2">
          {choice('showOptionalPrices', 'Option prices')}
          {choice('showLaborHours', 'Labor hours')}
        </div>
      </div>
      <div className="grid grid-cols-2 items-center gap-x-2 border-t border-line">
          <DisclosureButton expanded={expanded} aria-controls={detailsId} onClick={() => setExpanded(!expanded)}
            className="py-1.5 text-control font-medium">Customize details</DisclosureButton>
          <Checkbox label="Client PDF download" checked={visible.allowPdfDownload} disabled={disabled}
            onChange={event => onChange({ ...value, allowPdfDownload: event.target.checked })} />
      </div>
      <div id={detailsId} hidden={!expanded}>
        <div className="grid gap-2 pb-2">
          <fieldset>
            <legend className="text-small font-medium text-ink-muted">Equipment details</legend>
            <div className="grid grid-cols-2 gap-x-2">
              {choice('showQuantity', 'Quantities')}
              {choice('showModelNumbers', 'Model numbers')}
              {choice('showImages', 'Images')}
              {choice('showDescriptions', 'Descriptions')}
            </div>
          </fieldset>
          <fieldset>
            <legend className="text-small font-medium text-ink-muted">Pricing summary</legend>
            <div className="grid grid-cols-2 gap-x-2">
              {choice('showGroupTotals', { location: 'Room', system: 'System', phase: 'Phase' }[visible.groupBy] + ' totals')}
              {visible.groupBySystem && choice('showSystemTotals', 'System totals')}
              {choice('showSubtotal', 'Subtotal')}
              {choice('separateLabor', 'Separate labor')}
            </div>
            <div className="grid grid-cols-2 gap-x-2">
              {choice('showDiscount', 'Discount')}
              {visible.showDiscount && choice('discountAsPercent', 'Discount %')}
            </div>
          </fieldset>
          {children}
        </div>
      </div>
    </div>
  );
}
