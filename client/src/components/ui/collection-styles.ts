// Shared by the list, table and directory adapters, including screens with
// custom row markup. Keep layout and interactions in the calling component.
export const listSurface = 'overflow-hidden rounded-lg border border-line bg-surface';
export const rowDividers = 'divide-y divide-line';
export const rowTitle = 'text-[14px] font-semibold leading-[18px] text-ink';
export const rowMeta = 'text-xs leading-4 text-ink-muted';
export const rowPad = 'px-3 py-2';
export const choiceTrack = 'gap-0.5 rounded-lg bg-surface-sunk p-0.5';
export const choiceMarker = 'bg-brand-soft';
export const choiceLabel = 'whitespace-nowrap rounded-sm text-[13px] font-medium leading-[18px]';
export const groupedRows = [listSurface, rowDividers].join(' ');
