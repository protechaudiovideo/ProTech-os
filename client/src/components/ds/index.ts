// The ProTech OS design-system components (D-45, docs/design-system/). Module screens are rebuilt on these; the
// /design page shows each one in its states, light and dark. Buttons, inputs, dialogs and menus stay in
// components/ui (already restyled to the system); this folder holds the patterns built on top of them.
export { StatusBadge, STATUS_TONE_MEANING, toneClasses, toneText, type StatusTone, type StatusBadgeProps } from './status-badge';
export { IconButton, type IconButtonProps } from './icon-button';
export { ListGroup, ListRow, Figure, type ListGroupProps, type ListRowProps } from './list';
export { BandStack, SectionBand, type BandStackProps, type SectionBandProps } from './section-band';
export { PageHeader, type PageHeaderProps, type HeadlineNumber, type PageAction } from './page-header';
export { JobHeader, StageStrip, directionsUrl, stageTone, type JobHeaderProps, type JobMenuItem } from './job-header';
export { BottomSheet, type BottomSheetProps } from './bottom-sheet';
export { Segmented, type SegmentedProps, type SegmentedOption } from './segmented';
export { EmptyState, type EmptyStateProps } from './empty-state';
export { Timeline, type TimelineProps, type TimelineStep, type TimelineState } from './timeline';
export { Fab, FabProvider, FabOutlet, useFab, type FabOptions } from './fab';
export { useIsPhone, PHONE_QUERY } from './use-phone';
