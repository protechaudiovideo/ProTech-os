// Shared by Card, grouped rows, and pages that render a native list/table.
// This module has no React dependency, so layout styles can be used on any tag.
const standard = 'rounded-lg border border-line bg-card text-card-foreground';
export const cardSurfaces = {
  standard,
  highlight: standard + ' border-primary/40',
  selected: standard + ' border-primary/40 bg-primary/5',
  inset: 'rounded-lg bg-surface-sunk text-card-foreground',
  quiet: 'bg-transparent text-card-foreground',
} as const;
export type CardVariant = keyof typeof cardSurfaces;
