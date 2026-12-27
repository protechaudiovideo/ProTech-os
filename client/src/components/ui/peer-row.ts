/**
 * Peer controls use equal tracks, not a width determined by each label.
 * Apply the gap on the host. "fit" sizes all columns to the longest label
 * (use a scrollable parent if necessary). "fill" divides a bounded row.
 * "wrap" keeps a short final row aligned to the preceding rows, while
 * "columns" leaves the number of columns to the caller's breakpoints.
 */
const peerLayouts = {
  fit: 'grid grid-flow-col auto-cols-fr w-max items-stretch',
  rail: 'grid grid-flow-col auto-cols-[minmax(calc(var(--spacing)*19),1fr)] w-min min-w-full items-stretch',
  fill: 'grid grid-flow-col auto-cols-fr w-full items-stretch',
  wrap: 'grid grid-cols-[repeat(auto-fill,minmax(min(100%,calc(var(--spacing)*24)),1fr))] auto-rows-fr items-stretch',
  directory: 'grid grid-cols-[repeat(auto-fit,minmax(min(100%,calc(var(--spacing)*28)),1fr))] items-stretch',
  commands: 'grid grid-cols-[repeat(auto-fill,minmax(min(100%,calc(var(--spacing)*36)),1fr))] items-stretch',
  columns: 'grid auto-rows-fr items-stretch',
} as const;

export function peerRow(layout: keyof typeof peerLayouts) {
  return peerLayouts[layout];
}

/** Keep a two-line choice readable inside the standard compact row. */
export const peerLabel = 'whitespace-normal text-balance [overflow-wrap:anywhere] [--control-leading:var(--text-label--line-height)]';
