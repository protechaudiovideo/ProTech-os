import type { QuoteLine } from '@shared/proposals/schemas';
import type { LineTotals, QuoteTotals } from '@shared/proposals/calc';
import { formatCents, mulDivRound } from '@shared/proposals/money';

export const columns = {
  length: 'Length',
  laborCost: 'Labor cost',
  labor: 'Labor',
  unitCost: 'Unit cost',
  margin: 'Margin',
  markup: 'Markup',
  price: 'Unit price',
  totalCost: 'Total cost',
  total: 'Total price',
  taxable: 'Taxable',
  available: 'Avl inventory',
  unit: 'Sell unit',
};
export type Column = keyof typeof columns;
const privateFields = new Set(['laborCost', 'unitCost', 'margin', 'markup', 'totalCost']);
export function allowedColumns(costs: boolean) {
  return (Object.keys(columns) as Column[]).filter((key) => costs || !privateFields.has(key));
}
export const orders = {
  name: 'Name (A-Z)',
  nameDesc: 'Name (Z-A)',
  price: 'Unit price ($-$$$)',
  priceDesc: 'Unit price ($$$-$)',
  cost: 'Unit cost ($-$$$)',
  costDesc: 'Unit cost ($$$-$)',
  labor: 'Labor price ($-$$$)',
  laborDesc: 'Labor price ($$$-$)',
  qty: 'Quantity',
  qtyDesc: 'Quantity DESC',
  manual: 'Display order',
};
export type Order = keyof typeof orders;
export type Group = 'location' | 'system' | 'none';
export interface Display {
  columns: Column[];
  order: Order;
  compact: boolean;
  labor: 'hours' | 'days' | 'amount';
  priceWithLabor: boolean;
  costWithLabor: boolean;
}
export const defaults: Display = {
  columns: ['laborCost', 'labor', 'totalCost', 'total'],
  order: 'manual',
  compact: false,
  labor: 'hours',
  costWithLabor: false,
  priceWithLabor: false,
};
export const displayKey = 'proposals.itemDisplay.v1';

export function readDisplay(showCosts: boolean): Display {
  let data: Partial<Display> = {};
  try {
    data = JSON.parse(localStorage.getItem(displayKey) || '{}') ?? {};
  } catch {
    /* optional */
  }
  const saved = Array.isArray(data.columns) ? data.columns : defaults.columns;
  const order = data.order;
  return {
    columns: allowedColumns(showCosts).filter((key) => saved.includes(key)),
    order: typeof order === 'string' && Object.hasOwn(orders, order) && (showCosts || !order.startsWith('cost')) ? order : 'manual',
    compact: data.compact === true,
    labor: data.labor === 'days' || data.labor === 'amount' ? data.labor : 'hours',
    costWithLabor: showCosts && data.costWithLabor === true,
    priceWithLabor: data.priceWithLabor === true,
  };
}
const names = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
export function orderRows(lines: QuoteLine[], order: Order, totals: QuoteTotals | null) {
  if (order === 'manual') return lines;
  const value = (line: QuoteLine) => {
    switch (order) {
      case 'cost':
      case 'costDesc':
        return line.costCents;
      case 'price':
      case 'priceDesc':
        return line.priceCents;
      case 'labor':
      case 'laborDesc':
        return totals?.lines[line.id]?.laborCents ?? 0;
      default:
        return line.quantity;
    }
  };
  const dir = order.endsWith('Desc') ? -1 : 1;
  return [...lines].sort((a, b) => dir * (order.startsWith('name') ? names.compare(a.name, b.name) : value(a) - value(b)));
}
export interface Stock {
  unit?: string;
  length?: string;
  available?: number;
}
export function cellValue(key: Column, l: QuoteLine, lt: LineTotals | undefined, costRate: number, display: Display, stock?: Stock) {
  const standalone = l.kind === 'labor';
  const profit = l.priceCents - l.costCents;
  switch (key) {
    case 'length':
      return stock?.length || '—';
    case 'available':
      return stock?.available ?? '—';
    case 'unit':
      return standalone ? 'Hour' : stock?.unit || '—';
    case 'taxable':
      return l.taxable ? 'Yes' : 'No';
    case 'unitCost':
      return formatCents(l.costCents);
    case 'price':
      return formatCents(l.priceCents);
    case 'margin':
      return l.priceCents ? ((profit * 100) / l.priceCents).toFixed(1) + '%' : '—';
    case 'markup':
      return l.costCents ? ((profit * 100) / l.costCents).toFixed(1) + '%' : '—';
  }
  if (!lt) return '—';
  const cost = standalone ? lt.extendedCostCents : lt.laborCostCents ?? mulDivRound(lt.laborHundredths, l.laborCostCents ?? costRate, 100);
  switch (key) {
    case 'laborCost':
      return formatCents(cost);
    case 'labor': {
      if (display.labor === 'amount') return formatCents(lt.laborCents);
      if (display.labor === 'days') return +(lt.laborHundredths / 800).toFixed(3) + ' d';
      const minutes = Math.round(lt.laborHundredths * 0.6);
      return [minutes >= 60 ? Math.floor(minutes / 60) + ' h' : '', minutes % 60 || !minutes ? (minutes % 60) + ' m' : ''].filter(Boolean).join(' ');
    }
    case 'totalCost':
      return formatCents(lt.extendedCostCents + (display.costWithLabor && !standalone ? cost : 0));
    case 'total':
      return formatCents(lt.extendedCents + (display.priceWithLabor && !standalone ? lt.laborCents : 0));
  }
}
