// Mission Control: the app's `artifacts/mission-control/src/lib/paginate-cards.ts`, copied unchanged.
/** Column count sized to TV and phone viewports. */
export function getColumnCount(viewportWidth: number): number {
  if (viewportWidth >= 1536) return 3;
  if (viewportWidth >= 1024) return 2;
  return 1;
}

/**
 * Packs card indices into pages of whole rows (`cols` cards per row) so that
 * no card is partially visible or clipped inside `availableHeight`.
 * Always keeps at least one row per page when items exist.
 */
export function packPages(
  itemHeights: number[],
  cols: number,
  availableHeight: number,
  rowGap: number,
): number[][] {
  if (itemHeights.length === 0) return [];
  const safeCols = Math.max(1, cols);
  const rows: { indices: number[]; height: number }[] = [];

  for (let i = 0; i < itemHeights.length; i += safeCols) {
    const indices: number[] = [];
    let maxH = 0;
    for (let j = i; j < Math.min(i + safeCols, itemHeights.length); j++) {
      indices.push(j);
      if (itemHeights[j] > maxH) maxH = itemHeights[j];
    }
    rows.push({ indices, height: maxH });
  }

  const pages: number[][] = [];
  let current: number[] = [];
  let usedHeight = 0;

  for (const row of rows) {
    const nextHeight = current.length === 0 ? row.height : usedHeight + rowGap + row.height;
    if (current.length > 0 && availableHeight > 0 && nextHeight > availableHeight) {
      pages.push(current);
      current = [...row.indices];
      usedHeight = row.height;
    } else {
      current.push(...row.indices);
      usedHeight = nextHeight;
    }
  }

  if (current.length > 0) pages.push(current);
  return pages;
}
