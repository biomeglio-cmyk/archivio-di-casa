// The arithmetic of the "Visualizza" zoom, without React Native: tested in Node (npm run test:zoom).
// On Android the zoom changes the size of the pages (the scroll view there has no zoom): the pages,
// their gaps and the side margins grow with it, the room for the top and bottom bars does not.

export const ZOOM_MIN = 1;
export const ZOOM_MAX = 2;
export const ZOOM_STEP = 0.25;
export const MOUNTED_AROUND = 2; // zoomed in: the page in the middle and two on each side are drawn

// A wanted zoom inside 100–200% (anything not a number: 100%)
export function clampZoom(target: number): number {
  if (!Number.isFinite(target)) return ZOOM_MIN;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, target));
}

// Height of the stacked pages at 100%, gaps included
export function stackHeight(heights: readonly number[], gap: number): number {
  if (heights.length === 0) return 0;
  return heights.reduce((sum, height) => sum + height, 0) + gap * (heights.length - 1);
}

// "Pag. X": the page under the middle of the screen (1-based). At 100% the same arithmetic as
// before the Android zoom; past the last page, the last one
export function pageAt(
  offsetY: number,
  screenHeight: number,
  heights: readonly number[],
  zoom: number,
  topBar: number,
  gap: number,
): number {
  if (heights.length === 0) return 1;
  const middle = offsetY + screenHeight / 2;
  let top = topBar;
  for (let index = 0; index < heights.length; index++) {
    top += (heights[index] + gap) * zoom;
    if (middle < top) return index + 1;
  }
  return heights.length;
}

export type ZoomLayout = {
  screenWidth: number;
  screenHeight: number;
  topBar: number;
  bottomBar: number;
  stackHeight: number; // the pages at 100% (stackHeight())
};

// The scroll position after a zoom from `from` to `to` that keeps the point in the middle of the
// screen where it was, never past the edges of the content at the new size
export function centreOffset(
  offset: { x: number; y: number },
  from: number,
  to: number,
  layout: ZoomLayout,
): { x: number; y: number } {
  const { screenWidth, screenHeight, topBar, bottomBar } = layout;
  const centreX = (offset.x + screenWidth / 2) / from;
  const centreY = (offset.y + screenHeight / 2 - topBar) / from;
  const maxX = Math.max(0, screenWidth * to - screenWidth);
  const maxY = Math.max(0, topBar + layout.stackHeight * to + bottomBar - screenHeight);
  return {
    x: clamp(centreX * to - screenWidth / 2, 0, maxX),
    y: clamp(centreY * to + topBar - screenHeight / 2, 0, maxY),
  };
}

// Zoomed in, only these pages are drawn (the others keep their place as blank pages), so a long
// PDF at 200% never holds every page as a large bitmap at once
export function mountedWindow(page: number, count: number): { first: number; last: number } {
  return { first: Math.max(1, page - MOUNTED_AROUND), last: Math.min(count, page + MOUNTED_AROUND) };
}

export function isMounted(page: number, window: { first: number; last: number } | null): boolean {
  return window === null || (page >= window.first && page <= window.last);
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}
