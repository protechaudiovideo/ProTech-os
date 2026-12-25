import { cardSurfaces } from './surfaces';
// Shared by the list, table and directory adapters, including screens with
// custom row markup. Keep layout and interactions in the calling component.
export const listSurface = 'overflow-hidden ' + cardSurfaces.standard;
export const rowDividers = 'divide-y divide-line';
export const rowTitle = 'text-[14px] font-semibold leading-[18px] text-ink';
export const rowMeta = 'text-xs leading-4 text-ink-muted';
export const rowPad = 'px-3 py-2';
// Tabs and segmented filters share one track and one stationary set of labels.
// Only the highlighted surface travels. The neutral rim remains legible over
// solid cards, so these controls don't require a backdrop filter or canvas.
export const choiceTrack = 'gap-0.5 rounded-[20px] bg-foreground/[.075] p-0.5';
export const choiceMarker = 'bg-white shadow-[0_1px_3px_rgb(0_0_0/0.12),inset_0_0_0_1px_rgb(0_0_0/0.035)] dark:bg-white/[.15] dark:shadow-[inset_0_1px_1px_rgb(255_255_255/0.12),inset_0_0_0_1px_rgb(255_255_255/0.055)] forced-colors:outline forced-colors:outline-1';
export const choiceLabel = 'whitespace-nowrap rounded-full text-sm font-medium leading-[18px] motion-safe:transition-colors data-[state=active]:text-ink';
export const groupedRows = [listSurface, rowDividers].join(' ');
