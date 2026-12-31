import { choiceLabel } from './collection-styles';
import { menuItemClass } from './kit-styles';

// A row, a data cell and a tool act like buttons but their shape belongs to the surrounding content.
// Keep tab order, forwarded refs and native button behavior in Button. Reserve variant/size for standalone commands.
const row = 'flex min-w-0 w-full items-center gap-2 text-left transition-colors hover:bg-surface-sunk/60';
const tool = 'inline-flex shrink-0 items-center justify-center rounded-pill';
const caption = 'inline-flex h-control-row min-w-0 flex-col items-center justify-center gap-0.5 rounded-surface font-medium disabled:opacity-35 [&>svg]:size-icon-tool [&>svg]:shrink-0';
const photo = 'kit-photo-target relative overflow-hidden';
const iconPicker = 'flex shrink-0 items-center justify-center rounded-md transition-shadow enabled:hover:ring-2 enabled:hover:ring-primary/50 [&>svg]:size-icon';
const surfaces = {
  back: 'inline-grid size-6.5 place-items-center border-0 bg-transparent p-0 text-brand touch-manipulation focus-visible:rounded-md focus-visible:outline-2! focus-visible:outline-current!',
  row,
  // A printed proposal defines its own typography, color and geometry. Keep the
  // keyboard cue visible on both the dark cover and the white document.
  document: 'focus-visible:outline-current motion-reduce:transition-none [&>svg]:pointer-events-none',
  // The inverse action inside the client proposal's dark floating total.
  'proposal-review': tool + ' relative min-h-control-action max-w-full whitespace-normal bg-[var(--review-paper)] px-3.5 py-3 text-body-strong text-[color:var(--review-ink)] sm:px-5 sm:text-heading lg:px-7 enabled:hover:bg-[var(--review-hover)] motion-safe:transition motion-safe:active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:cursor-wait disabled:opacity-70',
  statistic: 'min-w-0 px-1 py-1.5 transition-colors',
  // Separate status totals stack the value over its label when the content column is narrow.
  'count-filter': 'flex min-w-0 flex-col items-center justify-center rounded-surface bg-surface-sunk px-0.5 py-1.5 gap-0.5 text-center @max-xs:px-0 @2xl:py-1 text-ink-muted transition-colors enabled:hover:text-ink aria-pressed:bg-brand-soft aria-pressed:text-brand-ink @2xl:min-h-control-compact @2xl:flex-row @2xl:gap-1 @2xl:rounded-pill @2xl:px-1 @6xl:px-2.5',
  'icon-picker': iconPicker + ' size-7 max-md:size-control-prominent',
  'row-icon-picker': iconPicker + ' size-6',
  'tab-card': 'flex min-h-control-prominent items-center gap-2 rounded-lg border bg-card px-2 py-1 text-left text-label font-medium aria-pressed:border-primary/50 aria-pressed:bg-accent aria-pressed:text-accent-foreground',
  record: 'min-w-0 max-w-full text-left font-semibold hover:text-brand-ink hover:underline focus-visible:text-brand-ink [overflow-wrap:anywhere]',
  'section-tab': choiceLabel + ' relative inline-flex min-h-control-compact items-center justify-center gap-1 px-1.5 text-ink-muted hover:text-ink aria-[current=page]:text-ink max-md:px-1',
  'filter-tab': choiceLabel + ' relative inline-flex min-h-control-compact items-center justify-center gap-1 px-1.5 max-md:px-1 rounded-none border-b-2 border-transparent text-small text-ink-muted hover:text-ink aria-[current=page]:border-brand aria-[current=page]:text-brand-ink',
  'index-row': row + ' min-h-control-compact rounded-lg px-2 py-1 text-small font-medium aria-pressed:bg-brand-soft aria-pressed:text-brand-ink',
  'group-heading': row + ' min-h-control-compact px-1 text-sm font-semibold text-brand-ink',
  'directory-row': row + ' min-h-control-row gap-3 px-4 py-2.5 text-inherit active:bg-surface-sunk',
  'section-step': 'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-small text-ink-muted hover:bg-surface-sunk aria-[current=step]:bg-brand-soft aria-[current=step]:text-brand-ink max-[880px]:min-h-control-row', // design-exception: Intake switches to the phone section menu at the existing 880px breakpoint.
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
  tool: 'inline-flex disabled:opacity-35 h-control-compact items-center gap-1.5 rounded-lg px-2 text-small font-semibold text-ink hover:bg-surface-sunk aria-pressed:bg-brand-soft aria-pressed:text-brand-ink [&>svg]:size-icon',
  caption: caption + ' text-label leading-3 text-ink active:bg-surface-sunk aria-pressed:bg-brand-soft aria-pressed:text-brand-ink',
  'tool-icon': 'inline-flex disabled:opacity-35 shrink-0 size-control-row items-center justify-center rounded-surface text-ink hover:bg-surface-sunk aria-pressed:bg-brand-soft aria-pressed:text-brand-ink [&>svg]:size-icon-tool',
  'drag-handle': 'inline-flex shrink-0 w-7 h-control-standard items-center justify-center rounded-lg touch-none cursor-grab select-none text-muted-foreground hover:bg-muted hover:text-foreground active:cursor-grabbing',
  // Width must match the translation of the overlying swipe row.
  'swipe-delete': 'w-20 bg-destructive text-destructive-foreground text-control font-medium',
  'media-command': tool + ' gap-2 min-h-control-row min-w-control-row text-control text-white hover:bg-white/10 focus-visible:outline-white [&>svg]:size-icon-tool',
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
// Intrinsic rows stay unsized unless the caller requests a specific compact or touch layout.
function rowSize(surface: ActionSurface, size?: string | null) {
  if (surface === 'line' && size === 'tile') return ' focus-visible:rounded-surface';
  if (surface === 'item') {
    if (size === 'sm') return ' min-h-control-compact max-md:min-h-control-prominent! rounded hover:text-primary hover:underline';
    if (size === 'lg') return ' min-h-control-prominent max-md:min-h-control-prominent!';
  }
  if (surface === 'cell' && size === 'step') {
    return ' inline-flex items-center justify-center rounded-md max-md:h-control-prominent max-md:min-w-control-prominent';
  }
  return '';
}

export function actionSurfaceClass(surface: ActionSurface, size?: string | null) {
  // Inside clipped cards the focus cue must stay within the target.
  return 'enabled:cursor-pointer disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand forced-colors:focus-visible:outline-auto ' + surfaces[surface] + rowSize(surface, size);
}
