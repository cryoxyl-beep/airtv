import React, { useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useLocation } from 'react-router-dom';
import { Play, Plus, Check, ThumbsUp, ChevronDown } from 'lucide-react';
import {
  IMAGE_BASE_URL,
  IMAGE_BASE_URL_W500,
  fetchDetails,
  resolveLogo,
  getCachedLogo,
} from '../api/tmdb';
import { fetchAnimeDetails } from '../api/anilist';
import { buildAnimeEpisodeList } from '../api/animeResolver';
import {
  isInLibrary,
  toggleLibraryItem,
  getItemRating,
  setItemRating,
  getWatchProgress,
} from '../utils/preferences';
import RatingRing from './MiyoroRatingRing';
import {
  getLandscapeImageCandidates,
  resolveNextFallbackIndex,
  sanitizeAnimeArtworkFields,
} from '../utils/artwork';

// Hover-intent & Netflix-style same-card transformation timings
export const HOVER_DELAY_MS = 380;
export const CLOSE_DELAY_MS = 95;
export const EXPAND_DURATION_MS = 380;
export const COLLAPSE_DURATION_MS = 340;
export const SCROLL_HOVER_SETTLE_MS = 100;
export const HOVER_ANCHOR_ATTR = 'data-hover-preview-anchor';

const TMDB_GENRE_MAP: Record<number, string> = {
  28: 'Action',
  12: 'Adventure',
  16: 'Animation',
  35: 'Comedy',
  80: 'Crime',
  99: 'Documentary',
  18: 'Drama',
  10751: 'Family',
  14: 'Fantasy',
  36: 'History',
  27: 'Horror',
  10402: 'Music',
  9648: 'Mystery',
  10749: 'Romance',
  878: 'Sci-Fi',
  10770: 'TV Movie',
  53: 'Thriller',
  10752: 'War',
  37: 'Western',
  10759: 'Action & Adventure',
  10762: 'Kids',
  10763: 'News',
  10764: 'Reality',
  10765: 'Sci-Fi & Fantasy',
  10766: 'Soap',
  10767: 'Talk',
  10768: 'War & Politics',
};

export interface ActiveHoverTarget {
  id: string;
  item: any;
  anchorEl: HTMLElement;
  onNavigate?: () => void;
}

export interface RegisteredHoverCard {
  id: string;
  item: any;
  anchorEl: HTMLElement;
  onNavigate?: () => void;
  disabled?: boolean;
}

export interface PointerSnapshot {
  x: number;
  y: number;
  hasPosition: boolean;
  isInsideViewport: boolean;
  buttons: number;
  pointerType: string;
}

type Listener = (target: ActiveHoverTarget | null, immediate?: boolean) => void;
type ActiveCardSubscriptionListener = (
  activeAnchorEl: HTMLElement | null,
  activeId: string | null
) => void;

let currentTarget: ActiveHoverTarget | null = null;
let pendingTarget: ActiveHoverTarget | null = null;
let pendingSource: 'pointer' | 'focus' = 'pointer';
let transformingAnchorEl: HTMLElement | null = null;
let transformingId: string | null = null;
let hoveredAnchorEl: HTMLElement | null = null;
let hoveredId: string | null = null;
let hoverTimer: ReturnType<typeof setTimeout> | null = null;
let closeTimer: ReturnType<typeof setTimeout> | null = null;
let scrollSettleTimer: ReturnType<typeof setTimeout> | null = null;
let scrollSettleRaf: number | null = null;
let isPointerOverCard = false;
let isPointerOverOverlay = false;
let scrolledWhileButtonDown = false;

const pointerState: PointerSnapshot = {
  x: 0,
  y: 0,
  hasPosition: false,
  isInsideViewport: false,
  buttons: 0,
  pointerType: 'mouse',
};

const listeners = new Set<Listener>();
const activeCardListeners = new Set<ActiveCardSubscriptionListener>();
const hoveredCardListeners = new Set<ActiveCardSubscriptionListener>();
const registeredCards = new WeakMap<HTMLElement, RegisteredHoverCard>();

// In-memory metadata cache for instant overlay rendering once prefetched
const detailsCache = new Map<string, any>();

function notifyListeners(immediate = false) {
  listeners.forEach((fn) => fn(currentTarget, immediate));
}

export function setTransformingCardState(
  anchorEl: HTMLElement | null,
  id: string | null
) {
  if (transformingAnchorEl === anchorEl && transformingId === id) return;
  transformingAnchorEl = anchorEl;
  transformingId = id;
  activeCardListeners.forEach((fn) => fn(transformingAnchorEl, transformingId));
}

export function getTransformingCardState(): {
  anchorEl: HTMLElement | null;
  id: string | null;
} {
  return { anchorEl: transformingAnchorEl, id: transformingId };
}

export function setHoveredCardState(
  anchorEl: HTMLElement | null,
  id: string | null
) {
  if (hoveredAnchorEl === anchorEl && hoveredId === id) return;
  hoveredAnchorEl = anchorEl;
  hoveredId = id;
  hoveredCardListeners.forEach((fn) => fn(hoveredAnchorEl, hoveredId));
}

export function getHoveredCardState(): {
  anchorEl: HTMLElement | null;
  id: string | null;
} {
  return { anchorEl: hoveredAnchorEl, id: hoveredId };
}

export function registerHoverPreviewCard(card: RegisteredHoverCard) {
  registeredCards.set(card.anchorEl, card);
  if (typeof card.anchorEl.setAttribute === 'function') {
    card.anchorEl.setAttribute(HOVER_ANCHOR_ATTR, 'true');
  }
}

export function unregisterHoverPreviewCard(anchorEl: HTMLElement) {
  registeredCards.delete(anchorEl);
  if (typeof anchorEl.removeAttribute === 'function') {
    anchorEl.removeAttribute(HOVER_ANCHOR_ATTR);
  }
}

export function updateHoverPointerState(partial: Partial<PointerSnapshot>) {
  Object.assign(pointerState, partial);
}

export function getHoverPointerState(): PointerSnapshot {
  return { ...pointerState };
}

export function resetHoverPointerState() {
  pointerState.x = 0;
  pointerState.y = 0;
  pointerState.hasPosition = false;
  pointerState.isInsideViewport = false;
  pointerState.buttons = 0;
  pointerState.pointerType = 'mouse';
  scrolledWhileButtonDown = false;
}

function clearScrollSettleTimers() {
  if (scrollSettleTimer) {
    clearTimeout(scrollSettleTimer);
    scrollSettleTimer = null;
  }
  if (scrollSettleRaf !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(scrollSettleRaf);
    scrollSettleRaf = null;
  }
}

function clearTimers() {
  if (hoverTimer) {
    clearTimeout(hoverTimer);
    hoverTimer = null;
  }
  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
}

function supportsHoverDevice(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  return window.matchMedia('(hover: hover)').matches;
}

function isPointInsideElementRect(
  el: HTMLElement,
  x: number,
  y: number,
  tolerance = 2
): boolean {
  if (typeof el.getBoundingClientRect !== 'function') return true;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  return (
    x >= rect.left - tolerance &&
    x <= rect.right + tolerance &&
    y >= rect.top - tolerance &&
    y <= rect.bottom + tolerance
  );
}

export function dismissTitleHoverPreview(immediate = false) {
  clearTimers();
  if (immediate) {
    clearScrollSettleTimers();
  }
  pendingTarget = null;
  isPointerOverCard = false;
  isPointerOverOverlay = false;
  setHoveredCardState(null, null);
  if (immediate) {
    setTransformingCardState(null, null);
  }
  if (currentTarget !== null || immediate) {
    currentTarget = null;
    notifyListeners(immediate);
  }
}

function scheduleCloseIfOutside() {
  if (closeTimer) clearTimeout(closeTimer);
  closeTimer = setTimeout(() => {
    if (!isPointerOverCard && !isPointerOverOverlay) {
      dismissTitleHoverPreview(false);
    }
  }, CLOSE_DELAY_MS);
}

export function findRegisteredCardAtPoint(
  x: number,
  y: number,
  elementFromPointFn?: (px: number, py: number) => Element | null
): RegisteredHoverCard | null {
  const hitTest =
    elementFromPointFn ||
    (typeof document !== 'undefined' && typeof document.elementFromPoint === 'function'
      ? (px: number, py: number) => document.elementFromPoint(px, py)
      : null);
  if (!hitTest) return null;

  const hitEl = hitTest(x, y);
  if (!hitEl || typeof hitEl.closest !== 'function') return null;

  const anchorEl = hitEl.closest(`[${HOVER_ANCHOR_ATTR}="true"]`) as HTMLElement | null;
  if (!anchorEl || anchorEl.isConnected === false) return null;

  const card = registeredCards.get(anchorEl);
  if (!card || card.disabled || !card.item || !card.item.id) return null;

  return card;
}

function activateHoverCard(
  card: RegisteredHoverCard,
  source: 'pointer' | 'focus' = 'pointer'
) {
  const { id: itemKey, item, anchorEl, onNavigate } = card;
  isPointerOverCard = true;
  setHoveredCardState(anchorEl, itemKey);

  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }

  // If this exact card already owns the open transformation, keep it open
  if (
    currentTarget &&
    currentTarget.id === itemKey &&
    currentTarget.anchorEl === anchorEl
  ) {
    return;
  }

  // If this exact card is already pending with an active hover-intent timer, preserve its countdown
  if (
    pendingTarget &&
    pendingTarget.id === itemKey &&
    pendingTarget.anchorEl === anchorEl &&
    hoverTimer !== null
  ) {
    pendingSource = source;
    return;
  }

  // If another card's transformation was open, collapse it gracefully when moving to a new card
  if (
    currentTarget &&
    (currentTarget.id !== itemKey || currentTarget.anchorEl !== anchorEl)
  ) {
    currentTarget = null;
    notifyListeners(false);
  }

  if (hoverTimer) {
    clearTimeout(hoverTimer);
    hoverTimer = null;
  }

  const target: ActiveHoverTarget = {
    id: itemKey,
    item,
    anchorEl,
    onNavigate,
  };
  pendingTarget = target;
  pendingSource = source;

  // Start background metadata & logo prefetch immediately so it is ready when the card expands
  prefetchItemMetadata(item);

  hoverTimer = setTimeout(() => {
    hoverTimer = null;
    if (
      !isPointerOverCard ||
      pendingTarget?.id !== itemKey ||
      pendingTarget?.anchorEl !== anchorEl
    ) {
      return;
    }
    if (anchorEl.isConnected === false) return;
    // Guard against stale pointer-triggered activation if cursor moved off before delay elapsed
    if (
      pendingSource === 'pointer' &&
      pointerState.hasPosition &&
      !isPointInsideElementRect(anchorEl, pointerState.x, pointerState.y)
    ) {
      pendingTarget = null;
      isPointerOverCard = false;
      setHoveredCardState(null, null);
      return;
    }
    pendingTarget = null;
    currentTarget = target;
    setTransformingCardState(anchorEl, itemKey);
    notifyListeners(false);
  }, HOVER_DELAY_MS);
}

export function evaluateHoverUnderPointer(
  elementFromPointFn?: (px: number, py: number) => Element | null
): RegisteredHoverCard | null {
  if (!supportsHoverDevice()) return null;
  if (
    !pointerState.hasPosition ||
    !pointerState.isInsideViewport ||
    pointerState.pointerType === 'touch' ||
    pointerState.buttons !== 0
  ) {
    return null;
  }

  if (typeof window !== 'undefined') {
    if (
      pointerState.x < 0 ||
      pointerState.y < 0 ||
      pointerState.x >= window.innerWidth ||
      pointerState.y >= window.innerHeight
    ) {
      return null;
    }
  }

  const hitCard = findRegisteredCardAtPoint(
    pointerState.x,
    pointerState.y,
    elementFromPointFn
  );

  if (!hitCard) {
    if (pendingTarget) {
      if (hoverTimer) {
        clearTimeout(hoverTimer);
        hoverTimer = null;
      }
      pendingTarget = null;
    }
    isPointerOverCard = false;
    setHoveredCardState(null, null);
    return null;
  }

  activateHoverCard(hitCard, 'pointer');
  return hitCard;
}

function schedulePostScrollHoverEvaluation() {
  clearScrollSettleTimers();
  scrollSettleTimer = setTimeout(() => {
    scrollSettleTimer = null;
    if (typeof requestAnimationFrame === 'function') {
      scrollSettleRaf = requestAnimationFrame(() => {
        scrollSettleRaf = null;
        evaluateHoverUnderPointer();
      });
    } else {
      evaluateHoverUnderPointer();
    }
  }, SCROLL_HOVER_SETTLE_MS);
}

export function getItemKey(item: any): string {
  if (!item) return '';
  const source =
    item.source === 'anilist'
      ? 'anime'
      : item.media_type || (item.first_air_date ? 'tv' : 'movie');
  return `${source}_${item.id}`;
}

function prefetchItemMetadata(item: any) {
  if (!item || !item.id) return;
  const key = getItemKey(item);

  resolveLogo(item).catch(() => {});

  if (item.source === 'anilist') {
    if (!detailsCache.has(key)) {
      fetchAnimeDetails(Number(item.id))
        .then((res) => {
          if (res) detailsCache.set(key, res);
        })
        .catch(() => {});
    }
    buildAnimeEpisodeList(
      item.id,
      item.number_of_episodes || 12,
      item.anilist_raw?.streamingEpisodes,
      item.backdrop_path
    ).catch(() => {});
  } else {
    const type =
      item.media_type === 'tv' || (!item.media_type && item.first_air_date)
        ? 'tv'
        : 'movie';
    if (!detailsCache.has(key)) {
      fetchDetails(Number(item.id), type)
        .then((res) => {
          if (res) detailsCache.set(key, res);
        })
        .catch(() => {});
    }
  }
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function useTitleHoverPreview(
  item: any,
  anchorRef: React.RefObject<HTMLElement | null>,
  options?: { onNavigate?: () => void; disabled?: boolean }
) {
  const itemKey = getItemKey(item);
  const onNavigateRef = useRef(options?.onNavigate);
  onNavigateRef.current = options?.onNavigate;

  const [isTransforming, setIsTransforming] = useState<boolean>(() => {
    const anchorEl = anchorRef.current;
    return Boolean(
      anchorEl &&
        transformingAnchorEl === anchorEl &&
        transformingId === itemKey
    );
  });

  const [isHovered, setIsHovered] = useState<boolean>(() => {
    const anchorEl = anchorRef.current;
    return Boolean(
      anchorEl &&
        hoveredAnchorEl === anchorEl &&
        hoveredId === itemKey
    );
  });

  useEffect(() => {
    const handleActiveChange: ActiveCardSubscriptionListener = (
      activeAnchor,
      activeId
    ) => {
      const anchorEl = anchorRef.current;
      const matches = Boolean(
        anchorEl && activeAnchor === anchorEl && activeId === itemKey
      );
      setIsTransforming((prev) => (prev !== matches ? matches : prev));
    };

    const handleHoveredChange: ActiveCardSubscriptionListener = (
      activeHoveredAnchor,
      activeHoveredId
    ) => {
      const anchorEl = anchorRef.current;
      const matches = Boolean(
        anchorEl && activeHoveredAnchor === anchorEl && activeHoveredId === itemKey
      );
      setIsHovered((prev) => (prev !== matches ? matches : prev));
    };

    activeCardListeners.add(handleActiveChange);
    hoveredCardListeners.add(handleHoveredChange);
    handleActiveChange(transformingAnchorEl, transformingId);
    handleHoveredChange(hoveredAnchorEl, hoveredId);
    return () => {
      activeCardListeners.delete(handleActiveChange);
      hoveredCardListeners.delete(handleHoveredChange);
    };
  }, [itemKey, anchorRef]);

  // Register anchor element in the shared hover registry so stationary-cursor scroll hit-testing
  // can reliably detect and activate this card without per-card scroll listeners.
  useEffect(() => {
    const anchorEl = anchorRef.current;
    if (!anchorEl) return;

    if (options?.disabled || !item || !item.id) {
      unregisterHoverPreviewCard(anchorEl);
      return;
    }

    registerHoverPreviewCard({
      id: itemKey,
      item,
      anchorEl,
      onNavigate: () => onNavigateRef.current?.(),
      disabled: options?.disabled,
    });

    return () => {
      unregisterHoverPreviewCard(anchorEl);
    };
  }, [anchorRef, item, itemKey, options?.disabled]);

  const activateForElement = useCallback(
    (anchorEl: HTMLElement, source: 'pointer' | 'focus' = 'pointer') => {
      activateHoverCard(
        {
          id: itemKey,
          item,
          anchorEl,
          onNavigate: onNavigateRef.current,
          disabled: options?.disabled,
        },
        source
      );
    },
    [item, itemKey, options?.disabled]
  );

  const handleMouseEnter = useCallback(
    (e: React.MouseEvent) => {
      if (options?.disabled || !item || !item.id) return;
      // Ignore synthesized touch events on mobile/touch-only devices
      if (!supportsHoverDevice()) {
        return;
      }
      // Keep pointer snapshot fresh even if mouseenter fires before pointermove
      if (typeof e.clientX === 'number' && typeof e.clientY === 'number') {
        updateHoverPointerState({
          x: e.clientX,
          y: e.clientY,
          hasPosition: true,
          isInsideViewport: true,
          buttons: e.buttons ?? 0,
          pointerType: 'mouse',
        });
      }
      // Do not arm while user is dragging/pressing mouse buttons
      if (e.buttons !== 0) return;

      const anchorEl = anchorRef.current || (e.currentTarget as HTMLElement);
      if (!anchorEl) return;

      clearScrollSettleTimers();
      activateForElement(anchorEl, 'pointer');
    },
    [item, anchorRef, options?.disabled, activateForElement]
  );

  const handleMouseLeave = useCallback(() => {
    const anchorEl = anchorRef.current;
    if (!anchorEl || hoveredAnchorEl === anchorEl) {
      setHoveredCardState(null, null);
    }
    if (
      !anchorEl ||
      pendingTarget?.anchorEl === anchorEl ||
      currentTarget?.anchorEl === anchorEl
    ) {
      isPointerOverCard = false;
    }
    if (pendingTarget?.id === itemKey && (!anchorEl || pendingTarget.anchorEl === anchorEl)) {
      if (hoverTimer) {
        clearTimeout(hoverTimer);
        hoverTimer = null;
      }
      pendingTarget = null;
    }
    if (currentTarget?.id === itemKey && (!anchorEl || currentTarget.anchorEl === anchorEl)) {
      scheduleCloseIfOutside();
    }
  }, [itemKey, anchorRef]);

  const handleMouseDown = useCallback(() => {
    // Clicking or dragging the card cancels any pending timer
    clearScrollSettleTimers();
    if (hoverTimer) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
    pendingTarget = null;
  }, []);

  const handleFocus = useCallback(
    (e: React.FocusEvent) => {
      if (options?.disabled || !item || !item.id) return;
      if (!supportsHoverDevice()) {
        return;
      }
      const targetEl = e.currentTarget as HTMLElement;
      if (typeof targetEl.matches === 'function' && !targetEl.matches(':focus-visible')) {
        return;
      }
      const anchorEl = anchorRef.current || targetEl;
      if (!anchorEl) return;
      activateForElement(anchorEl, 'focus');
    },
    [item, anchorRef, options?.disabled, activateForElement]
  );

  const handleBlur = useCallback(() => {
    handleMouseLeave();
  }, [handleMouseLeave]);

  useEffect(() => {
    return () => {
      const anchorEl = anchorRef.current;
      if (pendingTarget?.id === itemKey && (!anchorEl || pendingTarget.anchorEl === anchorEl)) {
        if (hoverTimer) {
          clearTimeout(hoverTimer);
          hoverTimer = null;
        }
        pendingTarget = null;
      }
      if (hoveredAnchorEl && hoveredAnchorEl === anchorEl) {
        setHoveredCardState(null, null);
      }
      if (currentTarget?.id === itemKey && (!anchorEl || currentTarget.anchorEl === anchorEl)) {
        dismissTitleHoverPreview(true);
      }
    };
  }, [itemKey, anchorRef]);

  return {
    isTransforming,
    isHovered,
    onMouseEnter: handleMouseEnter,
    onMouseLeave: handleMouseLeave,
    onMouseDown: handleMouseDown,
    onFocus: handleFocus,
    onBlur: handleBlur,
  };
}

function resolveMediaType(item: any): 'movie' | 'tv' | 'anime' {
  if (item?.source === 'anilist' || item?.media_type === 'anime') return 'anime';
  if (item?.media_type === 'tv' || (!item?.media_type && item?.first_air_date))
    return 'tv';
  return 'movie';
}

function resolveMaturityBadge(item: any, details: any): string {
  const source = details || item;
  if (source?.adult || source?.isAdult) return '18+';
  const genres: string[] = extractGenres(item, details).map((g) =>
    g.toLowerCase()
  );
  if (
    genres.some(
      (g) =>
        g.includes('horror') ||
        g.includes('crime') ||
        g.includes('thriller') ||
        g.includes('war')
    )
  ) {
    return 'U/A 16+';
  }
  if (
    genres.some(
      (g) =>
        g.includes('kids') || g.includes('family') || g.includes('animation')
    )
  ) {
    return 'U/A 7+';
  }
  return 'U/A 13+';
}

function resolveDurationOrSeasons(
  item: any,
  details: any,
  mediaType: 'movie' | 'tv' | 'anime'
): string {
  const d = details || item;
  if (mediaType === 'tv') {
    const seasons = d?.number_of_seasons ?? item?.number_of_seasons;
    if (typeof seasons === 'number' && seasons > 0) {
      return `${seasons} ${seasons === 1 ? 'Season' : 'Seasons'}`;
    }
    const episodes = d?.number_of_episodes ?? item?.number_of_episodes;
    if (typeof episodes === 'number' && episodes > 0) {
      return `${episodes} ${episodes === 1 ? 'Episode' : 'Episodes'}`;
    }
  } else if (mediaType === 'anime') {
    const franchiseSeasons = item?.franchiseGroup?.mainSeasonCount;
    if (typeof franchiseSeasons === 'number' && franchiseSeasons > 1) {
      return `${franchiseSeasons} Seasons`;
    }
    const episodes =
      d?.number_of_episodes ??
      d?.episodes ??
      item?.number_of_episodes ??
      item?.episodes ??
      d?.anilist_raw?.episodes;
    if (typeof episodes === 'number' && episodes > 0) {
      return `${episodes} ${episodes === 1 ? 'Episode' : 'Episodes'}`;
    }
    return '1 Season';
  } else {
    const runtime = d?.runtime ?? item?.runtime;
    if (typeof runtime === 'number' && runtime > 0) {
      const hrs = Math.floor(runtime / 60);
      const mins = runtime % 60;
      if (hrs > 0 && mins > 0) return `${hrs}h ${mins}m`;
      if (hrs > 0) return `${hrs}h`;
      return `${mins}m`;
    }
  }

  const rawDate =
    d?.release_date ||
    d?.first_air_date ||
    item?.release_date ||
    item?.first_air_date ||
    item?.release_year;
  if (rawDate) {
    const year = String(rawDate).slice(0, 4);
    if (/^\d{4}$/.test(year)) return year;
  }
  return mediaType === 'movie' ? 'Feature' : '1 Season';
}

function extractGenres(item: any, details: any): string[] {
  const list: string[] = [];
  const pushUnique = (name?: string) => {
    if (!name || typeof name !== 'string') return;
    const trimmed = name.trim();
    if (trimmed && !list.includes(trimmed)) {
      list.push(trimmed);
    }
  };

  const rawGenres = details?.genres || item?.genres;
  if (Array.isArray(rawGenres)) {
    for (const g of rawGenres) {
      if (typeof g === 'string') pushUnique(g);
      else if (g && typeof g.name === 'string') pushUnique(g.name);
    }
  }

  const genreIds = item?.genre_ids || details?.genre_ids;
  if (Array.isArray(genreIds)) {
    for (const id of genreIds) {
      if (TMDB_GENRE_MAP[Number(id)]) {
        pushUnique(TMDB_GENRE_MAP[Number(id)]);
      }
    }
  }

  if (list.length === 0) {
    const mediaType = resolveMediaType(item);
    if (mediaType === 'anime') {
      return ['Anime', 'Action', 'Fantasy'];
    }
    if (mediaType === 'tv') {
      return ['Drama', 'Series'];
    }
    return ['Drama', 'Feature'];
  }

  return list.slice(0, 3);
}

export interface OverlayGeometry {
  top: number;
  left: number;
  width: number;
  imageHeight: number;
  infoHeight: number;
  totalHeight: number;
  anchorRect: {
    top: number;
    left: number;
    width: number;
    height: number;
  };
  /** Initial translation & scale so the card morphs directly from the exact hovered card position */
  initialTranslateX: number;
  initialTranslateY: number;
  initialScaleX: number;
  initialScaleY: number;
  isLandscapeCard: boolean;
  horizontalAlignment: 'left' | 'center' | 'right';
  transformOrigin: string;
}

export function computeOverlayGeometryFromRect(
  rect: { top: number; left: number; width: number; height: number },
  viewport: { width: number; height: number },
  bounds?: { minLeft?: number; maxRight?: number; minTop?: number; maxBottom?: number }
): OverlayGeometry | null {
  if (rect.width <= 0 || rect.height <= 0) return null;

  const vw = viewport.width;
  const vh = viewport.height;

  // Determine whether the hovered card is landscape (16:9 row card) or portrait (2:3 poster card)
  const isLandscapeCard = rect.width > rect.height * 1.15;

  // Netflix-style proportional expansion width:
  // - Landscape cards expand proportionally (~1.28x) so larger 4-card desktop tiles still grow visibly outward
  // - Portrait cards transform into a balanced 330px..380px expanded preview card
  const desktopSidebarClearance = vw >= 768 ? 98 : 12;
  const minLeft = bounds?.minLeft ?? desktopSidebarClearance;
  const maxRight = bounds?.maxRight ?? vw - 16;

  const minTop = bounds?.minTop ?? 16;
  const maxBottom =
    bounds?.maxBottom ?? (vw >= 768 ? vh - 16 : vh - 76);

  const infoHeight = 156;
  const maxWidthForViewportHeight = Math.floor(((maxBottom - minTop - infoHeight) * 16) / 9);
  const maxAllowedWidth = Math.max(
    260,
    Math.min(
      maxRight - minLeft,
      maxWidthForViewportHeight > 260 ? maxWidthForViewportHeight : maxRight - minLeft
    )
  );

  const desiredWidth = isLandscapeCard
    ? Math.max(Math.round(rect.width * 1.28), 330)
    : Math.min(Math.max(Math.round(rect.width * 1.68), 330), 380);

  const width = Math.min(desiredWidth, maxAllowedWidth);
  const imageHeight = Math.round((width * 9) / 16);
  const totalHeight = imageHeight + infoHeight;

  const cardCenterX = rect.left + rect.width / 2;
  const cardCenterY = rect.top + rect.height / 2;

  // Determine horizontal expansion alignment (left edge / first card vs centered vs right edge / last card)
  let horizontalAlignment: 'left' | 'center' | 'right' = 'center';
  let left = Math.round(cardCenterX - width / 2);

  // If the card is near the left boundary (e.g. first visible card in a row), anchor left edge and expand rightward
  if (rect.left <= minLeft + 28 || left < minLeft) {
    left = Math.max(Math.round(minLeft), Math.round(rect.left));
    horizontalAlignment = 'left';
  } else if (rect.left + rect.width >= maxRight - 28 || left + width > maxRight) {
    // If the card is near the right boundary (e.g. last visible card in a row), anchor right edge and expand leftward
    left = Math.min(
      Math.round(maxRight - width),
      Math.round(rect.left + rect.width - width)
    );
    if (left < minLeft) left = Math.round(minLeft);
    horizontalAlignment = 'right';
  }

  if (left < minLeft) left = Math.round(minLeft);
  if (left + width > maxRight) left = Math.round(maxRight - width);

  // Vertical positioning:
  // Center the expanded 16:9 artwork over the original card's vertical center (with slight upward lift like Netflix)
  // so the artwork grows from the card and the details drawer reveals underneath it.
  let top = isLandscapeCard
    ? Math.round(rect.top - (imageHeight - rect.height) / 2 - 12)
    : Math.round(cardCenterY - totalHeight / 2);

  if (top + totalHeight > maxBottom) {
    top = Math.round(maxBottom - totalHeight);
  }
  if (top < minTop) {
    top = Math.round(minTop);
  }

  // Exact same-card morph transform from anchorRect -> expanded target (top, left, width)
  // Using transformOrigin '0px 0px', at t=0 the card sits at (rect.left, rect.top) with width=rect.width
  const initialTranslateX = Math.round((rect.left - left) * 100) / 100;
  const initialTranslateY = Math.round((rect.top - top) * 100) / 100;
  const initialScaleX = Math.round((rect.width / width) * 10000) / 10000;
  const initialScaleY = isLandscapeCard
    ? initialScaleX
    : Math.round((rect.width / width) * 10000) / 10000;

  return {
    top,
    left,
    width,
    imageHeight,
    infoHeight,
    totalHeight,
    anchorRect: {
      top: rect.top,
      left: rect.left,
      width: rect.width,
      height: rect.height,
    },
    initialTranslateX,
    initialTranslateY,
    initialScaleX,
    initialScaleY,
    isLandscapeCard,
    horizontalAlignment,
    transformOrigin: '0px 0px',
  };
}

export function computeOverlayGeometry(anchorEl: HTMLElement): OverlayGeometry | null {
  if (typeof window === 'undefined' || !anchorEl.isConnected) return null;
  const rect = anchorEl.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;

  const vw = window.innerWidth;
  const vh = window.innerHeight;

  let bounds:
    | { minLeft?: number; maxRight?: number; minTop?: number; maxBottom?: number }
    | undefined;

  const modalContent = anchorEl.closest(
    '[role="dialog"] > div'
  ) as HTMLElement | null;
  if (modalContent) {
    const modalRect = modalContent.getBoundingClientRect();
    bounds = {
      minLeft: Math.max(16, modalRect.left + 16),
      maxRight: Math.min(vw - 16, modalRect.right - 16),
      minTop: Math.max(16, modalRect.top + 16),
      maxBottom: Math.min(vh - 16, modalRect.bottom - 16),
    };
  }

  return computeOverlayGeometryFromRect(
    {
      top: rect.top,
      left: rect.left,
      width: rect.width,
      height: rect.height,
    },
    { width: vw, height: vh },
    bounds
  );
}

export const TitleHoverPreviewPortal: React.FC = () => {
  const [renderedTarget, setRenderedTarget] = useState<ActiveHoverTarget | null>(
    currentTarget
  );
  const [geometry, setGeometry] = useState<OverlayGeometry | null>(() =>
    currentTarget ? computeOverlayGeometry(currentTarget.anchorEl) : null
  );
  const [animPhase, setAnimPhase] = useState<'entering' | 'entered' | 'exiting'>(
    'entering'
  );
  const [details, setDetails] = useState<any>(null);
  const [logoState, setLogoState] = useState<{ id: string; url: string | null } | null>(null);
  const [inLib, setInLib] = useState(false);
  const [liked, setLiked] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [imgFallbackIndex, setImgFallbackIndex] = useState<number | null>(0);

  const dialogRef = useRef<HTMLDivElement>(null);
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unmountRafRef = useRef<number | null>(null);

  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    const clearExitTimers = () => {
      if (exitTimerRef.current) {
        clearTimeout(exitTimerRef.current);
        exitTimerRef.current = null;
      }
      if (unmountRafRef.current !== null) {
        cancelAnimationFrame(unmountRafRef.current);
        unmountRafRef.current = null;
      }
    };

    const listener: Listener = (target, immediate = false) => {
      clearExitTimers();

      if (target) {
        const geom = computeOverlayGeometry(target.anchorEl);
        if (!geom) {
          setTransformingCardState(null, null);
          setRenderedTarget(null);
          setGeometry(null);
          return;
        }
        setTransformingCardState(target.anchorEl, target.id);
        setGeometry(geom);
        setRenderedTarget(target);
        setAnimPhase('entering');
      } else if (immediate) {
        setTransformingCardState(null, null);
        setAnimPhase('exiting');
        setRenderedTarget(null);
        setGeometry(null);
      } else {
        // Refresh anchor geometry before collapsing back so the card returns to its exact slot
        let isPortraitAnchor = false;
        setRenderedTarget((prevTarget) => {
          if (prevTarget && prevTarget.anchorEl.isConnected) {
            const updatedGeom = computeOverlayGeometry(prevTarget.anchorEl);
            if (updatedGeom) {
              isPortraitAnchor = !updatedGeom.isLandscapeCard;
              setGeometry(updatedGeom);
            }
          }
          return prevTarget;
        });
        setAnimPhase('exiting');
        if (isPortraitAnchor) {
          setTransformingCardState(null, null);
        }
        const collapseMs = prefersReducedMotion() ? 140 : COLLAPSE_DURATION_MS;
        exitTimerRef.current = setTimeout(() => {
          exitTimerRef.current = null;
          // Restore underlying card first so it is painted underneath the aligned portal before unmount (zero blink)
          setTransformingCardState(null, null);
          unmountRafRef.current = requestAnimationFrame(() => {
            unmountRafRef.current = null;
            setRenderedTarget(null);
            setGeometry(null);
          });
        }, collapseMs);
      }
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      clearExitTimers();
    };
  }, []);

  // Commit the initial 'entering' morph frame (matching the hovered card's exact bounding box)
  // before transitioning to the expanded 'entered' geometry on the next animation frame.
  useLayoutEffect(() => {
    if (!renderedTarget || !geometry || animPhase !== 'entering') return;
    const node = dialogRef.current;
    if (node) {
      void node.getBoundingClientRect();
    }
    const rafId = requestAnimationFrame(() => {
      setAnimPhase((prev) => (prev === 'entering' ? 'entered' : prev));
    });
    return () => cancelAnimationFrame(rafId);
  }, [renderedTarget, geometry, animPhase]);

  // Dismiss immediately on route change
  useEffect(() => {
    dismissTitleHoverPreview(true);
  }, [location.pathname, location.search]);

  // Track pointer position & re-evaluate hover target after scroll/wheel settles
  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      const isTouch = e.pointerType === 'touch';
      updateHoverPointerState({
        x: e.clientX,
        y: e.clientY,
        hasPosition: !isTouch,
        isInsideViewport: true,
        buttons: e.buttons,
        pointerType: e.pointerType || 'mouse',
      });

      // If a scroll-activated pending card is waiting on its hover-intent delay and the pointer
      // moves off that card onto empty space, cancel cleanly even if mouseleave didn't fire.
      if (
        !isTouch &&
        pendingTarget &&
        !currentTarget &&
        pendingSource === 'pointer' &&
        !isPointInsideElementRect(pendingTarget.anchorEl, e.clientX, e.clientY)
      ) {
        if (hoverTimer) {
          clearTimeout(hoverTimer);
          hoverTimer = null;
        }
        pendingTarget = null;
        isPointerOverCard = false;
        setHoveredCardState(null, null);
      }
    };

    const handlePointerDown = (e: PointerEvent) => {
      updateHoverPointerState({
        x: e.clientX,
        y: e.clientY,
        hasPosition: e.pointerType !== 'touch',
        isInsideViewport: true,
        buttons: e.buttons,
        pointerType: e.pointerType || 'mouse',
      });
    };

    const handlePointerUp = (e: PointerEvent) => {
      updateHoverPointerState({
        x: e.clientX,
        y: e.clientY,
        hasPosition: e.pointerType !== 'touch',
        isInsideViewport: true,
        buttons: e.buttons,
        pointerType: e.pointerType || 'mouse',
      });
      if (scrolledWhileButtonDown && e.buttons === 0) {
        scrolledWhileButtonDown = false;
        schedulePostScrollHoverEvaluation();
      }
    };

    const handlePointerLeave = () => {
      updateHoverPointerState({ isInsideViewport: false });
      clearScrollSettleTimers();
    };

    const handleScrollOrWheel = () => {
      if (pointerState.buttons !== 0) {
        scrolledWhileButtonDown = true;
      }
      if (currentTarget || pendingTarget || hoveredAnchorEl) {
        dismissTitleHoverPreview(false);
      }
      if (
        pointerState.hasPosition &&
        pointerState.isInsideViewport &&
        pointerState.pointerType !== 'touch'
      ) {
        schedulePostScrollHoverEvaluation();
      }
    };

    const handleResize = () => {
      clearScrollSettleTimers();
      if (currentTarget || pendingTarget || transformingAnchorEl) {
        dismissTitleHoverPreview(true);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        clearScrollSettleTimers();
        dismissTitleHoverPreview(false);
      }
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerdown', handlePointerDown, { passive: true });
    window.addEventListener('pointerup', handlePointerUp, { passive: true });
    document.documentElement.addEventListener('pointerleave', handlePointerLeave, {
      passive: true,
    });
    window.addEventListener('blur', handlePointerLeave, { passive: true });
    window.addEventListener('scroll', handleScrollOrWheel, {
      capture: true,
      passive: true,
    });
    window.addEventListener('wheel', handleScrollOrWheel, { passive: true });
    window.addEventListener('resize', handleResize, { passive: true });
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      clearScrollSettleTimers();
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('pointerup', handlePointerUp);
      document.documentElement.removeEventListener('pointerleave', handlePointerLeave);
      window.removeEventListener('blur', handlePointerLeave);
      window.removeEventListener('scroll', handleScrollOrWheel, {
        capture: true,
      });
      window.removeEventListener('wheel', handleScrollOrWheel);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  // Sync metadata when a target opens
  useEffect(() => {
    if (!renderedTarget) {
      setDetails(null);
      setLogoState(null);
      setImgLoaded(false);
      setImgFallbackIndex(0);
      return;
    }

    const { item, id } = renderedTarget;
    setImgLoaded(false);
    setImgFallbackIndex(0);

    const mediaType = resolveMediaType(item);
    setInLib(isInLibrary(mediaType, item.id));
    setLiked(getItemRating(mediaType, item.id) === 'like');

    const cachedDetails = detailsCache.get(id);
    if (cachedDetails) {
      setDetails(cachedDetails);
      return;
    } else {
      setDetails(null);
      let mounted = true;
      if (mediaType === 'anime') {
        fetchAnimeDetails(Number(item.id))
          .then((res) => {
            if (!res) return;
            detailsCache.set(id, res);
            if (mounted) setDetails(res);
          })
          .catch(() => {});
      } else {
        fetchDetails(Number(item.id), mediaType)
          .then((res) => {
            if (!res) return;
            detailsCache.set(id, res);
            if (mounted) setDetails(res);
          })
          .catch(() => {});
      }
      return () => {
        mounted = false;
      };
    }
  }, [renderedTarget]);

  useEffect(() => {
    if (!renderedTarget) return;
    const { item, id } = renderedTarget;
    const cached = getCachedLogo(item);
    if (cached) {
      setLogoState({ id, url: cached });
      return;
    }
    let mounted = true;
    resolveLogo(item)
      .then((found) => {
        if (mounted) setLogoState({ id, url: found || null });
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [renderedTarget]);

  if (!renderedTarget || !geometry || typeof document === 'undefined') return null;

  const { item, onNavigate } = renderedTarget;
  const activeLogo =
    logoState && logoState.id === renderedTarget.id
      ? logoState.url
      : getCachedLogo(item);
  const isVisiblePhase = animPhase === 'entered';
  const isExitingPhase = animPhase === 'exiting';
  const reducedMotion = prefersReducedMotion();
  const mediaType = resolveMediaType(item);
  const rawMerged = details ? { ...item, ...details } : item;
  const merged =
    mediaType === 'anime' ? sanitizeAnimeArtworkFields(rawMerged, item) : rawMerged;

  const title =
    merged.title ||
    merged.name ||
    merged.original_title ||
    merged.original_name ||
    'Untitled';

  const landscapeCandidates = getLandscapeImageCandidates(merged, {
    type: mediaType,
    tmdbBackdropBaseUrl: IMAGE_BASE_URL_W500,
    tmdbPosterBaseUrl: IMAGE_BASE_URL,
  });

  const backdropUrl =
    imgFallbackIndex !== null ? (landscapeCandidates[imgFallbackIndex] ?? null) : null;

  const typeLabel =
    mediaType === 'anime' ? 'Anime' : mediaType === 'tv' ? 'Series' : 'Movie';
  const maturityBadge = resolveMaturityBadge(item, details);
  const durationOrSeasons = resolveDurationOrSeasons(item, details, mediaType);
  const genres = extractGenres(item, details);

  const rawRating = merged.vote_average
    ? Number(merged.vote_average)
    : merged.rating
    ? Number(merged.rating)
    : merged.averageScore
    ? Number(merged.averageScore) / 10
    : 0;
  const ratingValue = rawRating > 0 ? rawRating : null;

  const watchProgress = getWatchProgress(mediaType, item.id);
  const hasProgress =
    watchProgress &&
    typeof watchProgress.progress === 'number' &&
    watchProgress.progress > 0.02 &&
    watchProgress.progress < 0.95;

  const handleOpenDetails = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const navCallback = onNavigate;
    dismissTitleHoverPreview(true);
    if (navCallback) navCallback();

    if (mediaType === 'anime') {
      navigate(`/anime/${item.id}`, { state: { item: merged } });
    } else if (mediaType === 'tv') {
      navigate(`/watch/tv/${item.id}`, { state: { item: merged } });
    } else {
      navigate(`/watch/movie/${item.id}`, { state: { item: merged } });
    }
  };

  const handlePlayNow = (e: React.MouseEvent) => {
    e.stopPropagation();
    const navCallback = onNavigate;
    dismissTitleHoverPreview(true);
    if (navCallback) navCallback();

    if (mediaType === 'anime') {
      const ep = watchProgress?.episode || 1;
      navigate(`/play/anime/${item.id}/${ep}`, { state: { item: merged } });
    } else if (mediaType === 'tv') {
      const season = watchProgress?.season || 1;
      const episode = watchProgress?.episode || 1;
      navigate(`/play/tv/${item.id}/${season}/${episode}`, {
        state: { item: merged },
      });
    } else {
      navigate(`/play/movie/${item.id}`, { state: { item: merged } });
    }
  };

  const handleToggleLibrary = (e: React.MouseEvent) => {
    e.stopPropagation();
    const added = toggleLibraryItem(mediaType, item.id);
    setInLib(added);
  };

  const handleToggleLike = (e: React.MouseEvent) => {
    e.stopPropagation();
    const next = liked ? null : 'like';
    setItemRating(mediaType, item.id, next);
    setLiked(next === 'like');
  };

  // Same-Card Morph Transform:
  // Frame 0 and exit morph smoothly back toward the anchor card position & scale
  const anchorMorphTransform = `translate3d(${geometry.initialTranslateX}px, ${geometry.initialTranslateY}px, 0) scale(${geometry.initialScaleX}, ${geometry.initialScaleY})`;

  const cardTransform = reducedMotion
    ? 'translate3d(0px, 0px, 0) scale(1)'
    : isVisiblePhase
    ? 'translate3d(0px, 0px, 0) scale(1)'
    : anchorMorphTransform;

  const cardOpacity = reducedMotion
    ? isVisiblePhase
      ? 1
      : 0
    : geometry.isLandscapeCard
    ? 1
    : isVisiblePhase
    ? 1
    : 0;

  const cardTransition = reducedMotion
    ? 'opacity 180ms ease-out'
    : isVisiblePhase
    ? `transform ${EXPAND_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease-out, box-shadow ${EXPAND_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1), border-radius ${EXPAND_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`
    : `transform ${COLLAPSE_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1), opacity ${
        geometry.isLandscapeCard ? COLLAPSE_DURATION_MS : Math.round(COLLAPSE_DURATION_MS * 0.88)
      }ms cubic-bezier(0.4, 0, 0.2, 1), box-shadow ${COLLAPSE_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1), border-radius ${COLLAPSE_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`;

  return createPortal(
    <div
      ref={dialogRef}
      role="dialog"
      aria-label={`${title} preview`}
      data-card-transform-phase={animPhase}
      data-horizontal-align={geometry.horizontalAlignment}
      style={{
        position: 'fixed',
        top: `${geometry.top}px`,
        left: `${geometry.left}px`,
        width: `${geometry.width}px`,
        transformOrigin: geometry.transformOrigin,
        opacity: cardOpacity,
        transform: cardTransform,
        transition: cardTransition,
        borderRadius: isVisiblePhase
          ? '14px'
          : geometry.isLandscapeCard
          ? `${Math.round(12 / Math.max(0.5, geometry.initialScaleX))}px`
          : '8px',
        boxShadow: isVisiblePhase
          ? '0 28px 75px rgba(0,0,0,0.95), 0 10px 30px rgba(0,0,0,0.85), 0 0 32px rgba(255,255,255,0.08)'
          : '0 4px 15px rgba(0,0,0,0.5), 0 0 20px rgba(255,255,255,0.06)',
        willChange: 'transform, opacity',
      }}
      onMouseEnter={() => {
        if (isExitingPhase && renderedTarget) {
          if (exitTimerRef.current) {
            clearTimeout(exitTimerRef.current);
            exitTimerRef.current = null;
          }
          if (unmountRafRef.current !== null) {
            cancelAnimationFrame(unmountRafRef.current);
            unmountRafRef.current = null;
          }
          currentTarget = renderedTarget;
          setTransformingCardState(renderedTarget.anchorEl, renderedTarget.id);
          setAnimPhase('entered');
        }
        isPointerOverOverlay = true;
        if (closeTimer) {
          clearTimeout(closeTimer);
          closeTimer = null;
        }
      }}
      onMouseLeave={() => {
        isPointerOverOverlay = false;
        scheduleCloseIfOutside();
      }}
      onClick={handleOpenDetails}
      className={`z-[300] overflow-hidden bg-[#161618] border border-white/15 ring-1 ring-white/[0.06] cursor-pointer select-none ${
        isExitingPhase ? 'pointer-events-none' : 'pointer-events-auto'
      }`}
    >
      {/* Top 16:9 Artwork Frame with Clear Logo & Rating Ring */}
      <div className="relative w-full aspect-video bg-[#0E0E11] overflow-hidden group/preview">
        {backdropUrl ? (
          <img
            src={backdropUrl}
            alt={title}
            draggable={false}
            decoding="async"
            onLoad={() => setImgLoaded(true)}
            style={{
              transform: isVisiblePhase && imgLoaded && !reducedMotion ? 'scale(1.03)' : 'scale(1)',
              opacity: 1,
              transition: reducedMotion
                ? 'none'
                : isVisiblePhase
                ? 'transform 520ms cubic-bezier(0.22, 1, 0.36, 1)'
                : `transform ${COLLAPSE_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`,
            }}
            className="w-full h-full object-cover"
            onError={() => {
              setImgFallbackIndex((prev) =>
                resolveNextFallbackIndex(prev, landscapeCandidates.length)
              );
            }}
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-[#22242E] to-[#121318]" />
        )}

        {/* Top-Right Rating Ring */}
        <RatingRing value={ratingValue} corner="top-right" className="z-20" />

        {/* Base card bottom gradient (matches RowCard seamlessly) */}
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'linear-gradient(0deg, rgba(0,0,0,0.85) 0%, rgba(0,0,0,0.2) 50%, transparent 100%)',
          }}
        />

        {/* Expanded panel blend vignette smoothly crossfaded on open/close */}
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'linear-gradient(180deg, rgba(10,10,12,0.22) 0%, rgba(10,10,12,0.04) 44%, rgba(22,22,24,0.68) 84%, #161618 100%)',
            opacity: isVisiblePhase ? 1 : 0,
            transition: reducedMotion
              ? 'none'
              : `opacity ${isVisiblePhase ? 260 : COLLAPSE_DURATION_MS}ms ease`,
          }}
        />

        {/* Clear Title Logo Overlay — kept in the exact same bottom-center arrangement as normal cards */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-full flex flex-col justify-end items-center px-[8%] pb-[7%] z-10">
          {activeLogo ? (
            <img
              src={activeLogo}
              alt={title}
              draggable={false}
              decoding="async"
              onError={() =>
                setLogoState({ id: renderedTarget.id, url: null })
              }
              className="max-h-[42%] max-w-[80%] object-contain object-center drop-shadow-[0_4px_10px_rgba(0,0,0,0.9)]"
            />
          ) : (
            <h3 className="text-white font-bold text-base sm:text-lg drop-shadow-md text-center line-clamp-2">
              {title}
            </h3>
          )}
        </div>

        {/* Optional Resume Watch Progress Bar at bottom edge of artwork */}
        {hasProgress && (
          <div className="pointer-events-none absolute inset-x-4 bottom-0.5 h-1 rounded-full bg-white/20 overflow-hidden z-20">
            <div
              className="h-full bg-white rounded-full shadow-[0_0_8px_rgba(255,255,255,0.9)]"
              style={{
                width: `${Math.min(
                  96,
                  Math.max(8, Math.round((watchProgress?.progress || 0) * 100))
                )}%`,
              }}
            />
          </div>
        )}
      </div>

      {/* Connected Details Section that smoothly unfolds underneath the artwork */}
      <div
        style={{
          display: 'grid',
          gridTemplateRows: isVisiblePhase ? '1fr' : '0fr',
          transition: reducedMotion
            ? 'none'
            : isVisiblePhase
            ? `grid-template-rows ${EXPAND_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`
            : `grid-template-rows ${COLLAPSE_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`,
        }}
      >
        <div className="overflow-hidden">
          <div
            className="px-4 pb-4 pt-3 bg-[#161618] space-y-2.5"
            style={{
              opacity: isVisiblePhase ? 1 : 0,
              transform:
                isVisiblePhase || reducedMotion
                  ? 'translate3d(0, 0px, 0)'
                  : 'translate3d(0, -8px, 0)',
              transition: reducedMotion
                ? 'opacity 140ms ease-out'
                : isVisiblePhase
                ? 'transform 340ms cubic-bezier(0.22, 1, 0.36, 1) 30ms, opacity 260ms ease-out 30ms'
                : `transform ${Math.round(COLLAPSE_DURATION_MS * 0.75)}ms cubic-bezier(0.22, 1, 0.36, 1), opacity ${Math.round(COLLAPSE_DURATION_MS * 0.65)}ms ease-out`,
            }}
          >
            {/* Row 1: Operational Action Buttons Bar */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                {/* Play Button */}
                <button
                  type="button"
                  onClick={handlePlayNow}
                  aria-label={`Play ${title}`}
                  title={
                    hasProgress && mediaType !== 'movie'
                      ? `Resume S${watchProgress?.season || 1}:E${
                          watchProgress?.episode || 1
                        }`
                      : 'Play'
                  }
                  className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-white hover:bg-white/90 text-black flex items-center justify-center shadow-[0_4px_14px_rgba(255,255,255,0.25)] hover:shadow-[0_6px_20px_rgba(255,255,255,0.4)] hover:scale-105 transition-all duration-150 active:scale-95 cursor-pointer"
                >
                  <Play className="w-4 h-4 sm:w-[18px] sm:h-[18px] fill-black text-black ml-0.5" />
                </button>

                {/* Add to Library Button */}
                <button
                  type="button"
                  onClick={handleToggleLibrary}
                  aria-label={inLib ? 'Remove from My List' : 'Add to My List'}
                  title={inLib ? 'Remove from My List' : 'Add to My List'}
                  className={`w-9 h-9 sm:w-10 sm:h-10 rounded-full border-[1.75px] flex items-center justify-center transition-all duration-150 hover:scale-105 active:scale-95 cursor-pointer ${
                    inLib
                      ? 'bg-white/15 border-white text-white shadow-[0_0_12px_rgba(255,255,255,0.2)]'
                      : 'bg-[#232327]/90 border-white/45 hover:border-white hover:bg-white/10 text-white/90 hover:text-white'
                  }`}
                >
                  {inLib ? (
                    <Check className="w-4 h-4 sm:w-[18px] sm:h-[18px] stroke-[2.5]" />
                  ) : (
                    <Plus className="w-4 h-4 sm:w-[18px] sm:h-[18px] stroke-[2.2]" />
                  )}
                </button>

                {/* Like Button */}
                <button
                  type="button"
                  onClick={handleToggleLike}
                  aria-label={liked ? 'Unlike' : 'Like'}
                  title={liked ? 'Rated: Like' : 'I like this'}
                  className={`w-9 h-9 sm:w-10 sm:h-10 rounded-full border-[1.75px] flex items-center justify-center transition-all duration-150 hover:scale-105 active:scale-95 cursor-pointer ${
                    liked
                      ? 'bg-white/15 border-white text-white shadow-[0_0_12px_rgba(255,255,255,0.2)]'
                      : 'bg-[#232327]/90 border-white/45 hover:border-white hover:bg-white/10 text-white/90 hover:text-white'
                  }`}
                >
                  <ThumbsUp
                    className={`w-4 h-4 sm:w-[17px] sm:h-[17px] ${
                      liked ? 'fill-white text-white' : 'stroke-[2]'
                    }`}
                  />
                </button>
              </div>

              {/* More Info / Details Chevron Button */}
              <button
                type="button"
                onClick={handleOpenDetails}
                aria-label={`More info about ${title}`}
                title="Episodes & Info"
                className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-[#232327]/90 border-[1.75px] border-white/45 hover:border-white hover:bg-white/10 text-white/90 hover:text-white flex items-center justify-center transition-all duration-150 hover:scale-105 active:scale-95 cursor-pointer"
              >
                <ChevronDown className="w-4 h-4 sm:w-[18px] sm:h-[18px] stroke-[2.2]" />
              </button>
            </div>

            {/* Row 2: Title Name directly below the buttons */}
            <h3
              className="text-white font-bold text-[15px] sm:text-[16px] tracking-tight leading-snug truncate pt-0.5"
              title={title}
            >
              {title}
            </h3>

            {/* Row 3: Media Type, Maturity Rating Box, Seasons/Runtime, and HD Badge */}
            <div className="flex flex-wrap items-center gap-2 text-xs sm:text-[13px] font-medium text-white/80">
              <span className="text-white/85">{typeLabel}</span>
              <span className="border border-white/45 bg-white/[0.04] px-1.5 py-[2px] text-[11px] font-semibold text-white/90 leading-none tracking-wide rounded-[2px]">
                {maturityBadge}
              </span>
              <span className="text-white/80">{durationOrSeasons}</span>
              <span className="border border-white/40 bg-white/[0.03] px-1.5 py-[1px] text-[9px] font-bold uppercase tracking-wider text-white/85 leading-none rounded-[3px]">
                HD
              </span>
            </div>

            {/* Row 4: Bullet-separated Genres */}
            {genres.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs sm:text-[13px] font-medium text-white/90 line-clamp-1">
                {genres.map((genre, idx) => (
                  <React.Fragment key={genre}>
                    {idx > 0 && <span className="text-white/40 select-none">•</span>}
                    <span>{genre}</span>
                  </React.Fragment>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
