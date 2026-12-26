import { menuItemClass } from './kit-styles';

// A row, a data cell and a tool act like buttons but their shape belongs to the surrounding content.
// Keep tab order, forwarded refs and native button behavior in Button. Reserve variant/size for standalone commands.
const row = 'flex min-w-0 w-full items-center gap-2 text-left transition-colors hover:bg-surface-sunk/60';
const tool = 'inline-flex shrink-0 items-center justify-center rounded-pill';
const caption = 'inline-flex h-control-row min-w-0 flex-col items-center justify-center gap-0.5 rounded-surface font-medium disabled:opacity-35 [&>svg]:size-icon-tool [&>svg]:shrink-0';
const photo = 'kit-photo-target relative overflow-hidden';
const iconPicker = 'flex shrink-0 items-center justify-center rounded-md transition-shadow enabled:hover:ring-2 enabled:hover:ring-primary/50 [&>svg]:size-icon';
const surfaces = {
  row,
  // A printed proposal defines its own typography, color and geometry. Keep the
  // keyboard cue visible on both the dark cover and the white document.
  document: 'focus-visible:outline-current motion-reduce:transition-none [&>svg]:pointer-events-none',
  statistic: 'min-w-0 px-1 py-1.5 transition-colors',
  'icon-picker': iconPicker + ' size-7 max-md:size-control-prominent',
  'row-icon-picker': iconPicker + ' size-6',
  'tab-card': 'flex min-h-control-prominent items-center gap-2 rounded-lg border bg-card px-2 py-1 text-left text-label font-medium aria-pressed:border-primary/50 aria-pressed:bg-accent aria-pressed:text-accent-foreground',
  'detail-row': row + ' min-h-control-prominent px-3 py-2 md:min-h-control-row md:gap-3 md:px-4 hover:bg-muted/40 active:bg-muted/60',
  'picker-row': row + ' min-h-control-row gap-3 rounded-lg p-2 text-control font-medium hover:bg-muted/50',
  line: 'block w-full min-w-0 text-left',
  // An inset action within a split row, including a long name next to trailing actions.
  item: 'min-w-0 flex-1 text-left',
  'dialog-row': 'flex w-full items-center gap-3 rounded-surface p-3 text-left text-control font-medium hover:bg-muted disabled:opacity-50',
  result: menuItemClass + ' w-full enabled:hover:bg-accent enabled:hover:text-accent-foreground',
  sort: 'inline-flex items-center gap-1 transition-colors hover:text-foreground',
  cell: 'min-w-0 focus-visible:text-brand-ink',
  thumbnail: photo + ' rounded-lg',
  'photo-tile': photo,
  // Icons inside an existing badge or token take no extra space from its label.
  remove: 'inline-flex shrink-0 items-center justify-center rounded-pill',
  status: 'inline-flex min-w-0 items-center gap-0.5 disabled:opacity-50',
  'choice-row': 'flex min-w-0 w-full items-start gap-2 border-b border-line px-3 py-2 text-left last:border-b-0 enabled:hover:bg-surface-sunk disabled:opacity-50',
  swatch: 'shrink-0 rounded-pill',
  tool: 'inline-flex h-control-compact items-center gap-1.5 rounded-lg px-2 text-small font-semibold text-ink hover:bg-surface-sunk aria-pressed:bg-brand-soft aria-pressed:text-brand-ink [&>svg]:size-icon',
  caption: caption + ' text-label leading-3 text-ink active:bg-surface-sunk',
  // White foreground remains readable on media, independent of the OS theme.
  'crop-caption': 'flex flex-col items-center gap-0.5 text-[11px] text-white/85 disabled:opacity-40 [&>span]:inline-flex [&>span]:size-control-prominent [&>span]:items-center [&>span]:justify-center [&>span]:rounded-pill [&>span]:bg-white/10 [&_svg]:size-icon-tool', // design-exception: Preserve the crop tool caption over the photo.
  'media-option': 'inline-flex w-[10%] items-center justify-center rounded-pill', // design-exception: Across the photo palette each option gets a tenth of the row.
  'media-tool': tool + ' size-control-prominent text-white/90 hover:bg-white/15 active:bg-white/25 disabled:opacity-35 [&_svg]:size-icon-tool',
  'camera-tool': tool + ' size-control-row bg-white/10 text-white hover:bg-white/20 active:bg-white/30 disabled:opacity-40 [&_svg]:size-5.5',
  // Preserve six action names across the narrow photo toolbar. The selected action uses the shared brand accent.
  'media-caption': caption + ' min-w-control-row px-2 text-[10px] leading-3 text-white/90 transition-colors hover:bg-white/10 active:bg-white/20 aria-pressed:text-brand', // design-exception: Six photo tool captions must fit a narrow screen.
  'rail-icon': tool + ' size-control-row text-ink-muted hover:bg-surface-sunk',
} as const;

export type ActionSurface = keyof typeof surfaces;
export function actionSurfaceClass(surface: ActionSurface) {
  // Inside clipped cards the focus cue must stay within the target.
  return 'enabled:cursor-pointer disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand forced-colors:focus-visible:outline-auto ' + surfaces[surface];
}
