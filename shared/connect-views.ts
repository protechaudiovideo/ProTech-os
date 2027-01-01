import type { PlanDoc } from './layout/types';

/** Version is the immutable saved revision for a proposal or Layout plan.
 * A proposal's separate customer-facing version is included in its label. */
export interface ViewSource {
  kind: 'layout' | 'proposal';
  id: string;
  version: number;
  name: string;
  label: string;
  canSave: boolean;
  readOnly?: boolean;
}
export type ViewRef = Pick<ViewSource, 'kind' | 'id' | 'version'>;
export type ViewKey = ViewRef & { pageId: string };
export interface ViewPage {
  id: string;
  name: string;
  rooms: { id: string; name: string }[];
}
export interface ViewPerson {
  userId: string;
  name: string;
  /** Stable palette and line-style index, starting at 0 for the host. */
  style: number;
}
export interface ViewIndex {
  sources: (ViewSource & { pages: ViewPage[] })[];
  userId: string;
  me: ViewPerson;
  live: boolean;
  copies: ViewCopy[];
  /** A previously selected revision is no longer available to this viewer. */
  stale: boolean;
}
export type ViewContent =
  | { kind: 'layout'; doc: PlanDoc }
  | { kind: 'proposal'; scope: string; items: { model: string; description: string; quantity: number }[] };

/** Positions are fractions of the upright page, regardless of PDF rotation or display density. */
export interface ViewPoint { x: number; y: number }
export type Viewport = ViewKey & ViewPoint & { zoom: number; roomId: string | null };
export interface ViewPeer extends ViewPerson {
  view: Viewport;
  pointer: ViewPoint | null;
  followingId: string | null;
  showId: string | null;
  showView: Viewport | null;
}
export interface ViewStroke extends ViewPerson {
  id: string;
  points: ViewPoint[];
}
export interface ViewCopy extends ViewPerson {
  id: string;
  key: ViewKey;
  createdAt: string;
  version: number;
}
export type SavedView = ViewCopy & { strokes: ViewStroke[] };
export interface ViewSyncInput {
  view: Viewport;
  pointer: ViewPoint | null;
  followingId?: string | null;
  showId?: string;
  /** Omit on first open or after a page change. */
  knownVersion?: number;
}
export interface ViewSync {
  peers: ViewPeer[];
  version: number;
  strokes?: ViewStroke[];
  copies: ViewCopy[];
}
