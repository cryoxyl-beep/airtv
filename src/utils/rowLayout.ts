export const DESKTOP_SIDEBAR_WIDTH = 88;
export const ROW_HORIZONTAL_INSET = 48; // Matches heading pl-12 / pr-12 (3rem)
export const ROW_GAP_DESKTOP = 14;
export const ROW_GAP_TABLET = 12;
export const ROW_GAP_MOBILE = 10;

export interface LandscapeRowMetrics {
  /** Exact visible cards per viewport on tablet/desktop (4 on >=1280, 3 on 1024-1279, 2 on 768-1023), 0 on mobile (<768) */
  columns: number;
  /** Gap in px between cards in the horizontal track */
  gap: number;
  /** Width in px of each 16:9 landscape card */
  cardWidth: number;
  /** Scroll distance in px for one full aligned card-set page */
  pageStride: number;
}

/**
 * Returns the target number of complete visible landscape cards for a given viewport width.
 * - Wide desktop (>= 1280px): exactly 4 complete cards
 * - Laptop / compact desktop (1024px - 1279px): 3 complete cards
 * - Tablet (768px - 1023px): 2 complete cards
 * - Mobile (< 768px): 0 (uses compact intrinsic mobile card sizing)
 */
export function getLandscapeRowColumns(viewportWidth: number): number {
  if (viewportWidth >= 1280) return 4;
  if (viewportWidth >= 1024) return 3;
  if (viewportWidth >= 768) return 2;
  return 0;
}

export function getLandscapeRowGap(viewportWidth: number): number {
  if (viewportWidth >= 1024) return ROW_GAP_DESKTOP;
  if (viewportWidth >= 768) return ROW_GAP_TABLET;
  return viewportWidth >= 640 ? 12 : ROW_GAP_MOBILE;
}

/**
 * Estimates the usable horizontal row width after subtracting the permanent desktop left sidebar (88px)
 * and symmetric heading-aligned horizontal margins (48px left + 48px right).
 * Used before ResizeObserver reports the exact live clientWidth of the row track.
 */
export function estimateAvailableRowWidth(viewportWidth: number): number {
  if (viewportWidth >= 768) {
    return Math.max(320, viewportWidth - DESKTOP_SIDEBAR_WIDTH - ROW_HORIZONTAL_INSET * 2);
  }
  return Math.max(240, viewportWidth);
}

/**
 * Computes exact card width and full-page scroll stride for a landscape row:
 *   cardWidth = (availableRowWidth - totalGaps) / columns
 * Because the desktop/tablet scroll track is bounded to availableRowWidth (aligned with pl-12 / pr-12),
 * card N ends flush at availableRowWidth and card N+1 begins at availableRowWidth + gap (0px peeking).
 */
export function computeLandscapeRowMetrics(
  availableRowWidth: number,
  viewportWidth: number
): LandscapeRowMetrics {
  const columns = getLandscapeRowColumns(viewportWidth);
  const gap = getLandscapeRowGap(viewportWidth);

  if (columns === 0) {
    const cardWidth = viewportWidth >= 640 ? 240 : 220;
    const safeAvailable = availableRowWidth > 0 ? availableRowWidth : Math.max(240, viewportWidth);
    return {
      columns: 0,
      gap,
      cardWidth,
      pageStride: Math.max(Math.round(safeAvailable * 0.85), cardWidth + gap),
    };
  }

  const effectiveWidth =
    availableRowWidth > 0 ? availableRowWidth : estimateAvailableRowWidth(viewportWidth);
  const totalGaps = (columns - 1) * gap;
  const rawCardWidth = (effectiveWidth - totalGaps) / columns;
  const cardWidth = Math.max(160, Number(rawCardWidth.toFixed(3)));
  const pageStride = Number((columns * (cardWidth + gap)).toFixed(3));

  return {
    columns,
    gap,
    cardWidth,
    pageStride,
  };
}

/**
 * Computes the next aligned horizontal scrollLeft target when clicking Left/Right row arrows.
 * Snaps cleanly to full page boundaries (4-card sets on >=1280px) and clamps the final page
 * so the end of the row still shows a complete set of cards without awkward partial overhangs.
 */
export function computeAlignedRowScrollTarget(
  direction: 'left' | 'right',
  currentScrollLeft: number,
  clientWidth: number,
  scrollWidth: number,
  metrics: LandscapeRowMetrics
): number {
  const maxScrollLeft = Math.max(0, scrollWidth - clientWidth);
  if (maxScrollLeft <= 0) return 0;

  if (metrics.columns === 0 || metrics.pageStride <= 0) {
    const step = Math.max(clientWidth * 0.78, 320);
    return direction === 'left'
      ? Math.max(0, currentScrollLeft - step)
      : Math.min(maxScrollLeft, currentScrollLeft + step);
  }

  const stride = metrics.pageStride;
  const tolerance = 12;

  if (direction === 'right') {
    const currentPage = Math.floor((currentScrollLeft + tolerance) / stride);
    const nextTarget = (currentPage + 1) * stride;
    return Math.min(maxScrollLeft, Math.round(nextTarget));
  }

  const currentPage = Math.ceil((currentScrollLeft - tolerance) / stride);
  const prevTarget = Math.max(0, (currentPage - 1) * stride);
  return Math.round(prevTarget);
}
