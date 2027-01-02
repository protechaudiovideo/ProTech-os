// Strong FS DC package contents. Each frame includes the same number
// of standard 2U shelves and 2U vents. Never infer a bundle from height.
// https://www.snapav.com/shop/en/snapav/sr-fs-system-dc-27u
export const strongFrames = [[15, 2], [21, 3], [27, 5], [35, 6], [42, 8]].map(([u, included]) => ({
  u, included, sku: 'SR-FS-SYSTEM-DC-' + u + 'U',
}));

// A planning allowance only. Neither the quote nor a saved rack is modified.
export type ProposalRack = {
  room: string;
  size: string;
  spare: string;
  vents: { one: number; two: number };
  included: number;
  parts: string[];
  review: string[];
};
