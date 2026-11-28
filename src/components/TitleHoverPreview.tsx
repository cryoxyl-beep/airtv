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
  getCachedOrganicBackdrop,
  resolveOrganicBackdrop,
  markOrganicBackdropFailed,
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

// 420ms hover delay (within 350ms – 500ms window)
const HOVER_DELAY_MS = 420;
const POP_IN_DURATION_MS = 420;
const POP_OUT_DURATION_MS = 280;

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

interface ActiveHoverTarget {
  id: string;
  item: any;
  anchorEl: HTMLElement;
  onNavigate?: () => void;
}

type Listener = (target: ActiveHoverTarget | null, immediate?: boolean) => void;

let currentTarget: ActiveHoverTarget | null = null;
let pendingTarget: ActiveHoverTarget | null = null;
let hoverTimer: ReturnType<typeof setTimeout> | null = null;
let closeTimer: ReturnType<typeof setTimeout> | null = null;
let isPointerOverCard = false;
let isPointerOverOverlay = false;
const listeners = new Set<Listener>();

// In-memory metadata cache for instant overlay rendering once prefetched
const detailsCache = new Map<string, any>();

function notifyListeners(immediate = false) {
  listeners.forEach((fn) => fn(currentTarget, immediate));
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

export function dismissTitleHoverPreview(immediate = false) {
  clearTimers();
  pendingTarget = null;
  isPointerOverCard = false;
  isPointerOverOverlay = false;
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
  }, 90);
}

function getItemKey(item: any): string {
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

  resolveOrganicBackdrop(item).catch(() => {});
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

export function useTitleHoverPreview(
  item: any,
  anchorRef: React.RefObject<HTMLElement | null>,
  options?: { onNavigate?: () => void; disabled?: boolean }
) {
  const itemKey = getItemKey(item);
  const onNavigateRef = useRef(options?.onNavigate);
  onNavigateRef.current = options?.onNavigate;

  const handleMouseEnter = useCallback(
    (e: React.MouseEvent) => {
      if (options?.disabled || !item || !item.id) return;
      // Ignore synthesized touch events on mobile
      if (
        typeof window !== 'undefined' &&
        window.matchMedia &&
        !window.matchMedia('(hover: hover)').matches
      ) {
        return;
      }
      // Do not arm while user is dragging/pressing mouse buttons
      if (e.buttons !== 0) return;

      const anchorEl = anchorRef.current || (e.currentTarget as HTMLElement);
      if (!anchorEl) return;

      isPointerOverCard = true;
      if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = null;
      }

      // If this exact card already owns the open overlay, keep it open
      if (
        currentTarget &&
        currentTarget.id === itemKey &&
        currentTarget.anchorEl === anchorEl
      ) {
        return;
      }

      // If another card's overlay was open, animate it out when moving to a new card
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
        onNavigate: onNavigateRef.current,
      };
      pendingTarget = target;

      // Start background metadata & logo prefetch immediately so it is ready when the overlay opens
      prefetchItemMetadata(item);

      hoverTimer = setTimeout(() => {
        if (
          !isPointerOverCard ||
          pendingTarget?.id !== itemKey ||
          pendingTarget?.anchorEl !== anchorEl
        ) {
          return;
        }
        if (!anchorEl.isConnected) return;
        currentTarget = target;
        notifyListeners(false);
      }, HOVER_DELAY_MS);
    },
    [item, itemKey, anchorRef, options?.disabled]
  );

  const handleMouseLeave = useCallback(() => {
    isPointerOverCard = false;
    if (pendingTarget?.id === itemKey) {
      if (hoverTimer) {
        clearTimeout(hoverTimer);
        hoverTimer = null;
      }
      pendingTarget = null;
    }
    if (currentTarget?.id === itemKey) {
      scheduleCloseIfOutside();
    }
  }, [itemKey]);

  const handleMouseDown = useCallback(() => {
    // Clicking or dragging the card cancels any pending timer
    if (hoverTimer) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
    pendingTarget = null;
  }, []);

  useEffect(() => {
    return () => {
      if (pendingTarget?.id === itemKey) {
        if (hoverTimer) {
          clearTimeout(hoverTimer);
          hoverTimer = null;
        }
        pendingTarget = null;
      }
      if (currentTarget?.id === itemKey) {
        dismissTitleHoverPreview(true);
      }
    };
  }, [itemKey]);

  return {
    onMouseEnter: handleMouseEnter,
    onMouseLeave: handleMouseLeave,
    onMouseDown: handleMouseDown,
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

interface OverlayGeometry {
  top: number;
  left: number;
  width: number;
  transformOrigin: string;
}

function computeOverlayGeometry(anchorEl: HTMLElement): OverlayGeometry | null {
  if (typeof window === 'undefined' || !anchorEl.isConnected) return null;
  const rect = anchorEl.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;

  const vw = window.innerWidth;
  const vh = window.innerHeight;

  // Determine whether the hovered card is landscape (16:9 row card) or portrait (2:3 poster card)
  const isLandscapeCard = rect.width > rect.height * 1.15;

  // Target width for the expanded 16:9 preview card:
  // - For landscape row cards: match card width or slightly expand (clamped 330px..425px)
  // - For portrait grid/Top10/filmography cards: expand to a balanced 320px..370px preview card
  const desiredWidth = isLandscapeCard
    ? Math.min(Math.max(rect.width * 1.03, 330), 425)
    : Math.min(Math.max(rect.width * 1.72, 320), 370);

  // Geometric non-obstruction bounds:
  // Stay clear of desktop left navigation Sidebar (88px wide on md+) and right scrollbar/edge
  const desktopSidebarClearance = vw >= 768 ? 98 : 12;
  let minLeft = desktopSidebarClearance;
  let maxRight = vw - 16;

  // If the card is inside a modal container, respect its visible horizontal bounds
  const modalContent = anchorEl.closest(
    '[role="dialog"] > div'
  ) as HTMLElement | null;
  if (modalContent) {
    const modalRect = modalContent.getBoundingClientRect();
    minLeft = Math.max(16, modalRect.left + 16);
    maxRight = Math.min(vw - 16, modalRect.right - 16);
  }

  const width = Math.min(desiredWidth, Math.max(260, maxRight - minLeft));

  // Estimate total overlay height: 16:9 image + ~154px info drawer
  const imageHeight = Math.round((width * 9) / 16);
  const infoHeight = 154;
  const totalHeight = imageHeight + infoHeight;

  const minTop = modalContent
    ? Math.max(16, modalContent.getBoundingClientRect().top + 16)
    : 16;
  const maxBottom = modalContent
    ? Math.min(vh - 16, modalContent.getBoundingClientRect().bottom - 16)
    : vw >= 768
    ? vh - 16
    : vh - 76; // Stay clear of mobile bottom nav bar

  const cardCenterX = rect.left + rect.width / 2;
  const cardCenterY = rect.top + rect.height / 2;

  // Center horizontally over the hovered card, clamped strictly inside [minLeft, maxRight - width]
  let left = Math.round(cardCenterX - width / 2);
  if (left < minLeft) left = Math.round(minLeft);
  if (left + width > maxRight) left = Math.round(maxRight - width);

  // Align vertically so the 16:9 image aligns naturally over the card, clamped inside [minTop, maxBottom - totalHeight]
  let top = isLandscapeCard
    ? Math.round(rect.top - 10)
    : Math.round(cardCenterY - totalHeight / 2);

  if (top + totalHeight > maxBottom) {
    top = Math.round(maxBottom - totalHeight);
  }
  if (top < minTop) {
    top = Math.round(minTop);
  }

  const originX = Math.round(
    Math.min(Math.max(cardCenterX - left, 24), width - 24)
  );
  const originY = Math.round(
    Math.min(Math.max(cardCenterY - top, 24), totalHeight - 24)
  );

  return {
    top,
    left,
    width,
    transformOrigin: `${originX}px ${originY}px`,
  };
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
  const [organicBackdrop, setOrganicBackdrop] = useState<string | null>(null);
  const [organicFailed, setOrganicFailed] = useState(false);
  const [logo, setLogo] = useState<string | null>(null);
  const [inLib, setInLib] = useState(false);
  const [liked, setLiked] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);

  const dialogRef = useRef<HTMLDivElement>(null);
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    const listener: Listener = (target, immediate = false) => {
      if (exitTimerRef.current) {
        clearTimeout(exitTimerRef.current);
        exitTimerRef.current = null;
      }

      if (target) {
        const geom = computeOverlayGeometry(target.anchorEl);
        if (!geom) {
          setRenderedTarget(null);
          setGeometry(null);
          return;
        }
        // Set target, geometry, and initial 'entering' state synchronously in the same render batch
        // so the portal DOM node mounts immediately at opacity: 0, scale(0.78) on frame 0
        setGeometry(geom);
        setRenderedTarget(target);
        setAnimPhase('entering');
      } else if (immediate) {
        setAnimPhase('exiting');
        setRenderedTarget(null);
        setGeometry(null);
      } else {
        setAnimPhase('exiting');
        exitTimerRef.current = setTimeout(() => {
          setRenderedTarget(null);
          setGeometry(null);
          exitTimerRef.current = null;
        }, POP_OUT_DURATION_MS + 20);
      }
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (exitTimerRef.current) {
        clearTimeout(exitTimerRef.current);
      }
    };
  }, []);

  // Force the browser to commit the initial 'entering' styles (opacity: 0, scale: 0.78) to the mounted DOM node
  // before transitioning to 'entered', guaranteeing a buttery-smooth 60fps pop-in animation every single time.
  useLayoutEffect(() => {
    if (!renderedTarget || !geometry || animPhase !== 'entering') return;
    const node = dialogRef.current;
    if (node) {
      // Synchronous reflow flush ensures the browser commits initial opacity:0 & scale(0.78)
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

  // Dismiss on scroll, wheel, resize, or Escape key
  useEffect(() => {
    const handleScrollOrResize = () => {
      if (currentTarget || pendingTarget) {
        dismissTitleHoverPreview(true);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        dismissTitleHoverPreview(false);
      }
    };

    window.addEventListener('scroll', handleScrollOrResize, {
      capture: true,
      passive: true,
    });
    window.addEventListener('wheel', handleScrollOrResize, { passive: true });
    window.addEventListener('resize', handleScrollOrResize, { passive: true });
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('scroll', handleScrollOrResize, {
        capture: true,
      });
      window.removeEventListener('wheel', handleScrollOrResize);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  // Sync metadata when a target opens
  useEffect(() => {
    if (!renderedTarget) {
      setDetails(null);
      setOrganicBackdrop(null);
      setOrganicFailed(false);
      setLogo(null);
      setImgLoaded(false);
      return;
    }

    const { item, id } = renderedTarget;
    setImgLoaded(false);
    setOrganicFailed(false);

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
    const { item } = renderedTarget;
    const cachedOrganic = getCachedOrganicBackdrop(item);
    if (cachedOrganic !== undefined) {
      setOrganicBackdrop(cachedOrganic);
      return;
    }
    setOrganicBackdrop(null);
    let mounted = true;
    resolveOrganicBackdrop(item)
      .then((found) => {
        if (mounted) setOrganicBackdrop(found || null);
      })
      .catch(() => {
        if (mounted) setOrganicBackdrop(null);
      });
    return () => {
      mounted = false;
    };
  }, [renderedTarget]);

  useEffect(() => {
    if (!renderedTarget) return;
    const { item } = renderedTarget;
    const cached = getCachedLogo(item);
    if (cached) {
      setLogo(cached);
      return;
    }
    setLogo(null);
    let mounted = true;
    resolveLogo(item)
      .then((found) => {
        if (mounted) setLogo(found || null);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [renderedTarget]);

  if (!renderedTarget || !geometry || typeof document === 'undefined') return null;

  const { item, onNavigate } = renderedTarget;
  const isVisiblePhase = animPhase === 'entered';
  const isExitingPhase = animPhase === 'exiting';
  const mediaType = resolveMediaType(item);
  const merged = details ? { ...item, ...details } : item;

  const title =
    merged.title ||
    merged.name ||
    merged.original_title ||
    merged.original_name ||
    'Untitled';

  const rawBackdrop =
    merged.backdrop_path ||
    item.backdrop_path ||
    merged.poster_path ||
    item.poster_path;
  const rawPoster = merged.poster_path || item.poster_path || rawBackdrop;

  const backdropUrl = rawBackdrop
    ? rawBackdrop.startsWith('http')
      ? rawBackdrop
      : `${IMAGE_BASE_URL_W500}${rawBackdrop}`
    : '';

  const fallbackUrl = rawPoster
    ? rawPoster.startsWith('http')
      ? rawPoster
      : `${IMAGE_BASE_URL}${rawPoster}`
    : '';

  const hasActiveOrganicBackdrop = Boolean(organicBackdrop && !organicFailed);
  const displayBackdropUrl = hasActiveOrganicBackdrop
    ? (organicBackdrop as string)
    : backdropUrl;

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

  // Pure GPU-composited inline transform + opacity transitions (compatible with Tailwind v4)
  const cardTransform = isVisiblePhase
    ? 'translate3d(0, 0px, 0) scale(1)'
    : isExitingPhase
    ? 'translate3d(0, 10px, 0) scale(0.84)'
    : 'translate3d(0, 14px, 0) scale(0.78)';

  const cardTransition = isVisiblePhase
    ? `transform ${POP_IN_DURATION_MS}ms cubic-bezier(0.16, 1, 0.3, 1), opacity 320ms cubic-bezier(0.16, 1, 0.3, 1)`
    : `transform ${POP_OUT_DURATION_MS}ms cubic-bezier(0.32, 0, 0.15, 1), opacity 240ms cubic-bezier(0.32, 0, 0.15, 1)`;

  return createPortal(
    <div
      ref={dialogRef}
      role="dialog"
      aria-label={`${title} preview`}
      style={{
        position: 'fixed',
        top: `${geometry.top}px`,
        left: `${geometry.left}px`,
        width: `${geometry.width}px`,
        transformOrigin: geometry.transformOrigin,
        opacity: isVisiblePhase ? 1 : 0,
        transform: cardTransform,
        transition: cardTransition,
        willChange: 'transform, opacity',
      }}
      onMouseEnter={() => {
        if (isExitingPhase) {
          if (exitTimerRef.current) {
            clearTimeout(exitTimerRef.current);
            exitTimerRef.current = null;
          }
          currentTarget = renderedTarget;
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
        dismissTitleHoverPreview(false);
      }}
      onClick={handleOpenDetails}
      className={`z-[300] rounded-2xl overflow-hidden bg-[#161618] border border-white/15 ring-1 ring-white/[0.06] shadow-[0_28px_75px_rgba(0,0,0,0.95),0_10px_30px_rgba(0,0,0,0.85),0_0_32px_rgba(255,255,255,0.07)] cursor-pointer select-none ${
        isExitingPhase ? 'pointer-events-none' : 'pointer-events-auto'
      }`}
    >
      {/* Top 16:9 Artwork Frame with Organic Backdrop or Fallback Clear Logo & Rating Ring */}
      <div className="relative w-full aspect-video bg-[#0E0E11] overflow-hidden group/preview">
        {displayBackdropUrl ? (
          <img
            src={displayBackdropUrl}
            alt={title}
            draggable={false}
            decoding="async"
            onLoad={() => setImgLoaded(true)}
            style={{
              transform: isVisiblePhase && imgLoaded ? 'scale(1.03)' : 'scale(1)',
              opacity: imgLoaded ? 1 : 0.85,
              transition: 'transform 700ms cubic-bezier(0.16, 1, 0.3, 1), opacity 350ms ease-out',
            }}
            className="w-full h-full object-cover"
            onError={(e) => {
              if (hasActiveOrganicBackdrop) {
                markOrganicBackdropFailed(item, organicBackdrop);
                setOrganicFailed(true);
                setOrganicBackdrop(null);
                return;
              }
              if (
                fallbackUrl &&
                (e.currentTarget as HTMLImageElement).src !== fallbackUrl
              ) {
                (e.currentTarget as HTMLImageElement).src = fallbackUrl;
              }
            }}
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-[#22242E] to-[#121318]" />
        )}

        {/* Top-Right Rating Ring */}
        <RatingRing value={ratingValue} corner="top-right" className="z-20" />

        {/* Multi-stop cinematic vignette for seamless blend into #161618 panel */}
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            background: hasActiveOrganicBackdrop
              ? 'linear-gradient(180deg, rgba(10,10,12,0.12) 0%, rgba(10,10,12,0.0) 68%, rgba(22,22,24,0.55) 90%, #161618 100%)'
              : 'linear-gradient(180deg, rgba(10,10,12,0.28) 0%, rgba(10,10,12,0.05) 42%, rgba(22,22,24,0.72) 82%, #161618 100%)',
          }}
        />

        {/* Fallback Clear Title Logo Overlay (omitted when primary organic landscape backdrop is displayed) */}
        {!hasActiveOrganicBackdrop && logo && (
          <div className="pointer-events-none absolute inset-x-4 bottom-3 flex items-end justify-start z-10">
            <img
              src={logo}
              alt={title}
              draggable={false}
              decoding="async"
              onError={() => setLogo(null)}
              className="max-h-14 sm:max-h-[62px] max-w-[74%] object-contain object-left drop-shadow-[0_4px_14px_rgba(0,0,0,0.95)]"
            />
          </div>
        )}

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

      {/* Bottom Dark Metadata & Action Panel */}
      <div
        className="px-4 pb-4 pt-3 bg-[#161618] space-y-2.5"
        style={{
          opacity: isVisiblePhase ? 1 : 0,
          transform: isVisiblePhase ? 'translate3d(0, 0px, 0)' : 'translate3d(0, 8px, 0)',
          transition: isVisiblePhase
            ? 'transform 380ms cubic-bezier(0.16, 1, 0.3, 1) 35ms, opacity 300ms ease-out 35ms'
            : 'transform 220ms cubic-bezier(0.32, 0, 0.15, 1), opacity 180ms ease-in',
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
    </div>,
    document.body
  );
};
