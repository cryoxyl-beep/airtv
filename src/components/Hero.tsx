import React, { useState, useEffect, useCallback, useMemo, useId, useRef } from 'react';
import { Play, Info } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { IMAGE_BASE_URL, fetchTrailer, resolveLogo, getCachedLogo, isAnimeEnrichmentInFlight } from '../api/tmdb';
import { RequestPriority } from '../utils/networkPriority';
import { enrichHeroSlideItem, mergeHeroEnrichedItem } from '../utils/homeLoader';
import { getLandscapeImageCandidates, resolveNextFallbackIndex } from '../utils/artwork';
import HeroSkeleton from './HeroSkeleton';
import {
  AmbientColor,
  DEFAULT_AMBIENT_COLOR,
  getHeroAmbientCacheKey,
  getCachedAmbientColor,
  extractHeroAmbientColor,
  buildAmbientBackgroundStyle,
} from '../utils/ambientColor';

interface HeroProps {
  items: any[];
  isActive?: boolean;
}

const getHeroItemsSignature = (list: any[]): string => {
  if (!Array.isArray(list)) return '';
  return list
    .map((item) => `${item?.source || item?.media_type || ''}:${item?.id ?? ''}`)
    .join('|');
};

export interface HeroTrailerIdentity {
  id: string | number | null;
  source: string;
  mediaType: 'movie' | 'tv' | 'anime';
}

export type HeroTrailerPlayerState =
  | 'idle'
  | 'loading'
  | 'playing'
  | 'paused'
  | 'ended'
  | 'error'
  | 'recovering';

export const YOUTUBE_PLAYER_STATE = {
  UNSTARTED: -1,
  ENDED: 0,
  PLAYING: 1,
  PAUSED: 2,
  BUFFERING: 3,
  CUED: 5,
} as const;

export const HERO_TRAILER_MAX_RECOVERY_ATTEMPTS = 1;
export const HERO_TRAILER_RECOVERY_TIMEOUT_MS = 2800;

const TRUSTED_YOUTUBE_ORIGINS = new Set([
  'https://www.youtube.com',
  'https://youtube.com',
  'https://www.youtube-nocookie.com',
]);

export const isTrustedYoutubeOrigin = (origin: string | null | undefined): boolean => {
  if (typeof origin !== 'string' || !origin) return false;
  return TRUSTED_YOUTUBE_ORIGINS.has(origin);
};

export const parseYoutubeMessageData = (
  rawData: unknown
): { event?: string; info?: any; id?: string | number } | null => {
  if (!rawData) return null;
  if (typeof rawData === 'object') {
    return rawData as { event?: string; info?: any; id?: string | number };
  }
  if (typeof rawData === 'string') {
    const trimmed = rawData.trim();
    if (!trimmed || trimmed[0] !== '{') return null;
    try {
      const parsed = JSON.parse(trimmed);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
};

/**
 * Extracts a YouTube player state code or fatal error code from a YouTube iframe postMessage payload.
 */
export const extractYoutubePlayerSignal = (
  rawData: unknown
): { type: 'state'; state: number } | { type: 'error'; code: number } | { type: 'ready' } | null => {
  const data = parseYoutubeMessageData(rawData);
  if (!data) return null;

  if (data.event === 'onError' && typeof data.info === 'number') {
    return { type: 'error', code: data.info };
  }
  if (data.event === 'onStateChange' && typeof data.info === 'number') {
    return { type: 'state', state: data.info };
  }
  if (data.event === 'onReady') {
    return { type: 'ready' };
  }
  if (data.event === 'infoDelivery' && data.info && typeof data.info === 'object') {
    if (typeof data.info.errorCode === 'number') {
      return { type: 'error', code: data.info.errorCode };
    }
    if (typeof data.info.playerState === 'number') {
      return { type: 'state', state: data.info.playerState };
    }
  }
  return null;
};

/**
 * Maps a YouTube IFrame API playerState code to Hero's internal player state.
 */
export const resolveYoutubeStateTransition = (
  currentState: HeroTrailerPlayerState,
  ytStateCode: number
): HeroTrailerPlayerState => {
  switch (ytStateCode) {
    case YOUTUBE_PLAYER_STATE.PLAYING:
      return 'playing';
    case YOUTUBE_PLAYER_STATE.PAUSED:
      return 'paused';
    case YOUTUBE_PLAYER_STATE.ENDED:
      return 'ended';
    case YOUTUBE_PLAYER_STATE.BUFFERING:
    case YOUTUBE_PLAYER_STATE.UNSTARTED:
      return currentState === 'error' ? 'error' : 'loading';
    case YOUTUBE_PLAYER_STATE.CUED:
      return currentState === 'error' ? 'error' : 'paused';
    default:
      return currentState;
  }
};

/**
 * Returns true ONLY when the Hero is active, visible in the viewport, in a visible browser tab,
 * and has a valid trailer key.
 */
export const shouldHeroPlayTrailer = (params: {
  isActive: boolean;
  isDocumentVisible: boolean;
  isInViewport: boolean;
  trailerKey: string | null;
}): boolean => {
  return Boolean(
    params.isActive &&
      params.isDocumentVisible &&
      params.isInViewport &&
      typeof params.trailerKey === 'string' &&
      params.trailerKey.trim().length > 0
  );
};

/**
 * Returns true ONLY when YouTube has confirmed active PLAYING state and playback is currently eligible.
 * Static backdrop remains visible in all other states (loading, paused, ended, error, recovering, hidden).
 */
export const isHeroTrailerVisible = (params: {
  trailerKey: string | null;
  playerState: HeroTrailerPlayerState;
  isPlaybackEligible: boolean;
}): boolean => {
  return Boolean(
    params.trailerKey &&
      params.isPlaybackEligible &&
      params.playerState === 'playing'
  );
};

/**
 * Determines whether the 30-second Hero slide auto-advance timer should run.
 * Pauses automatically when inactive, scrolled out of view, or in a background tab.
 */
export const shouldHeroAdvanceCarousel = (params: {
  isActive: boolean;
  isDocumentVisible: boolean;
  isInViewport: boolean;
  itemCount: number;
}): boolean => {
  return Boolean(
    params.isActive &&
      params.isDocumentVisible &&
      params.isInViewport &&
      params.itemCount > 1
  );
};

/**
 * Extracts the stable primitive identity required to fetch/select a hero slide's trailer.
 * Metadata-only updates to the same slide (overview, runtime, genres, logo_path, ratings,
 * or late-arriving AniList trailer metadata) produce identical values so slide-reset logic
 * and active iframes are never torn down.
 */
export const getHeroTrailerIdentity = (item: any): HeroTrailerIdentity => {
  if (!item || item.id === undefined || item.id === null) {
    return { id: null, source: '', mediaType: 'movie' };
  }
  const source = typeof item.source === 'string' ? item.source : '';
  if (source === 'anilist') {
    return {
      id: item.id,
      source: 'anilist',
      mediaType: 'anime',
    };
  }
  const mediaType: 'movie' | 'tv' =
    item.media_type === 'tv' || (!item.media_type && item.first_air_date) ? 'tv' : 'movie';
  return {
    id: item.id,
    source,
    mediaType,
  };
};

/**
 * Determines whether Hero should trigger an independent resolveLogo() call for the active item.
 * - TMDB hero items always resolve immediately.
 * - AniList hero items must NOT launch an independent search/multi lookup while anime
 *   enrichment is pending/in-flight or after enrichment confirmed no TMDB mapping exists.
 *   They only resolve via Hero when a TMDB ID / Fribb mapping is already present and
 *   no anime enrichment is currently in flight.
 */
export const shouldResolveHeroLogo = (item: any): boolean => {
  if (!item || item.id === undefined || item.id === null) return false;
  if (item.source !== 'anilist') return true;
  if (isAnimeEnrichmentInFlight(item.id)) return false;
  return Boolean(
    item.tmdb_id ||
      item.fribb_mapping?.tmdbTvId ||
      item.fribb_mapping?.tmdbMovieId
  );
};

/**
 * Non-destructive transition when AniList trailer metadata arrives for the active slide.
 * Never replaces or tears down an already-active trailer key.
 */
export const resolveHeroTrailerTransition = (
  currentTrailerKey: string | null,
  nextAnilistTrailer: string | null
): string | null => {
  if (currentTrailerKey) return currentTrailerKey;
  if (typeof nextAnilistTrailer === 'string' && nextAnilistTrailer.trim().length > 0) {
    return nextAnilistTrailer.trim();
  }
  return null;
};

/**
 * Returns true only when an active Hero tab has a valid trailer candidate, preventing
 * unnecessary YouTube listeners while trailerKey is null.
 */
export const shouldRunHeroTrailerLifecycle = (
  trailerKey: string | null,
  isActive: boolean
): boolean => {
  return Boolean(isActive && typeof trailerKey === 'string' && trailerKey.trim().length > 0);
};

const postYoutubeCommand = (
  iframe: HTMLIFrameElement | null,
  func: string,
  args: unknown[] = []
): boolean => {
  const targetWindow = iframe?.contentWindow;
  if (!targetWindow) return false;
  try {
    targetWindow.postMessage(
      JSON.stringify({ event: 'command', func, args }),
      'https://www.youtube.com'
    );
    return true;
  } catch {
    return false;
  }
};

const sendYoutubeListeningHandshake = (
  iframe: HTMLIFrameElement | null,
  playerId: string
): boolean => {
  const targetWindow = iframe?.contentWindow;
  if (!targetWindow) return false;
  try {
    targetWindow.postMessage(
      JSON.stringify({ event: 'listening', id: playerId, channel: 'widget' }),
      'https://www.youtube.com'
    );
    postYoutubeCommand(iframe, 'addEventListener', ['onReady']);
    postYoutubeCommand(iframe, 'addEventListener', ['onStateChange']);
    postYoutubeCommand(iframe, 'addEventListener', ['onError']);
    return true;
  } catch {
    return false;
  }
};

export default function Hero({ items, isActive = true }: HeroProps) {
  const reactInstanceId = useId();
  const playerElementId = useMemo(
    () => `hero-trailer-player-${reactInstanceId.replace(/[^a-zA-Z0-9_-]/g, '')}`,
    [reactInstanceId]
  );

  const itemsSignature = useMemo(() => getHeroItemsSignature(items), [items]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [prevSignature, setPrevSignature] = useState(itemsSignature);
  const [loadedSlideIndices, setLoadedSlideIndices] = useState<number[]>([0]);
  const [enrichedSlides, setEnrichedSlides] = useState<Record<string, any>>({});
  const [slideBackdropFallbackIndex, setSlideBackdropFallbackIndex] = useState<
    Record<string, number | null>
  >({});

  if (itemsSignature !== prevSignature) {
    setPrevSignature(itemsSignature);
    setActiveIndex(0);
    setLoadedSlideIndices([0]);
    setEnrichedSlides({});
    setSlideBackdropFallbackIndex({});
  }

  const [trailerKey, setTrailerKey] = useState<string | null>(null);
  const [playerState, setPlayerState] = useState<HeroTrailerPlayerState>('idle');
  const [recoveryNonce, setRecoveryNonce] = useState(0);
  const [asyncLogoUrl, setAsyncLogoUrl] = useState<string | null>(null);
  const [isDocumentVisible, setIsDocumentVisible] = useState<boolean>(() =>
    typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'
  );
  const [isInViewport, setIsInViewport] = useState<boolean>(true);

  const safeIndex = items && items.length > 0 ? activeIndex % items.length : 0;
  const rawActiveItem = items && items[safeIndex] ? items[safeIndex] : null;
  const activeSlideKey = rawActiveItem
    ? `${rawActiveItem.source || rawActiveItem.media_type || ''}:${rawActiveItem.id}`
    : '';
  const activeItem = rawActiveItem
    ? (enrichedSlides[activeSlideKey]
        ? mergeHeroEnrichedItem(rawActiveItem, enrichedSlides[activeSlideKey])
        : rawActiveItem)
    : null;

  // Immediate synchronous logo check - ZERO frame delay, ZERO layout jump!
  const syncLogo = activeItem ? (getCachedLogo(activeItem) || activeItem.logo_path || null) : null;
  const currentLogo = syncLogo || asyncLogoUrl;

  const [ambientColors, setAmbientColors] = useState<Record<string, AmbientColor>>(() => {
    const initial: Record<string, AmbientColor> = {};
    if (Array.isArray(items) && items[0]) {
      const cached = getCachedAmbientColor(items[0]);
      if (cached) {
        initial[getHeroAmbientCacheKey(items[0])] = cached;
      }
    }
    return initial;
  });
  const navigate = useNavigate();
  const heroContainerRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const recoveryAttemptsRef = useRef(0);
  const hasPlayedOnceRef = useRef(false);
  const playerStateRef = useRef<HeroTrailerPlayerState>('idle');
  playerStateRef.current = playerState;
  const isPlaybackEligibleRef = useRef(false);
  const recoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearRecoveryTimer = useCallback(() => {
    if (recoveryTimerRef.current !== null) {
      clearTimeout(recoveryTimerRef.current);
      recoveryTimerRef.current = null;
    }
  }, []);

  // Track browser tab visibility
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const handleVisibilityChange = () => {
      setIsDocumentVisible(document.visibilityState !== 'hidden');
    };
    handleVisibilityChange();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  // Track whether the Hero container is visible in the viewport
  useEffect(() => {
    if (!isActive) {
      return;
    }
    const node = heroContainerRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      setIsInViewport(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        setIsInViewport(entry.isIntersecting && entry.intersectionRatio > 0.05);
      },
      { threshold: [0, 0.05, 0.2] }
    );

    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, [isActive, itemsSignature]);

  // Track which hero slides have been activated so inactive slides never download backdrops upfront
  useEffect(() => {
    setLoadedSlideIndices((prev) => (prev.includes(safeIndex) ? prev : [...prev, safeIndex]));
  }, [safeIndex]);

  // Helper to defer ambient color extraction for the active slide only (never blocking primary hero paint)
  const triggerActiveAmbientExtraction = useCallback(
    (item: any, imageElement?: HTMLImageElement | null) => {
      if (!item) return;
      const key = getHeroAmbientCacheKey(item);
      const cached = getCachedAmbientColor(item);
      if (cached) {
        setAmbientColors((prev) => (prev[key] === cached ? prev : { ...prev, [key]: cached }));
        return;
      }

      extractHeroAmbientColor(item, { imageElement })
        .then((extracted) => {
          setAmbientColors((prev) => (prev[key] === extracted ? prev : { ...prev, [key]: extracted }));
        })
        .catch(() => {
          // ignore optional ambient extraction failures
        });
    },
    []
  );

  // If the active slide already has a cached ambient color or AniList cover color, apply it immediately
  // without starting secondary network downloads before the primary backdrop image loads.
  useEffect(() => {
    if (!activeItem) return;
    const key = getHeroAmbientCacheKey(activeItem);
    const cached = getCachedAmbientColor(activeItem);
    if (cached) {
      setAmbientColors((prev) => (prev[key] === cached ? prev : { ...prev, [key]: cached }));
      return;
    }

    const hasInstantHexColor = Boolean(
      activeItem.anilist_raw?.coverImage?.color || activeItem.coverImage?.color
    );
    if (hasInstantHexColor) {
      triggerActiveAmbientExtraction(activeItem);
    }
  }, [activeItem, triggerActiveAmbientExtraction]);

  // Demand-driven enrichment for non-initial hero slides only when activated
  useEffect(() => {
    if (!activeItem || safeIndex === 0) return;
    if (enrichedSlides[activeSlideKey]) return;

    const alreadyDetailed =
      activeItem.source === 'anilist'
        ? Boolean(activeItem.tmdb_enriched)
        : Boolean(activeItem.release_dates || activeItem.content_ratings || activeItem.runtime || activeItem.number_of_seasons);
    if (alreadyDetailed) return;

    let cancelled = false;
    enrichHeroSlideItem(activeItem)
      .then((enriched) => {
        if (cancelled || !enriched) return;
        // Keep transient anime enrichment failures retryable instead of pinning unenriched state
        if (enriched.source === 'anilist' && !enriched.tmdb_enriched) return;
        setEnrichedSlides((prev) => ({ ...prev, [activeSlideKey]: enriched }));
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [activeItem, safeIndex, activeSlideKey, enrichedSlides]);

  const canRotateCarousel = shouldHeroAdvanceCarousel({
    isActive,
    isDocumentVisible,
    isInViewport,
    itemCount: items?.length || 0,
  });

  // Pause carousel auto-rotation when tab is hidden, scrolled off-screen, or Hero is inactive
  useEffect(() => {
    if (!canRotateCarousel) return;
    const timer = setInterval(() => {
      setActiveIndex((current) => (current + 1) % items.length);
    }, 30000);
    return () => clearInterval(timer);
  }, [canRotateCarousel, itemsSignature, items?.length]);

  const activeItemRef = useRef<any>(activeItem);
  activeItemRef.current = activeItem;

  // Reset async logo state only when switching to a genuinely different slide
  useEffect(() => {
    setAsyncLogoUrl(null);
  }, [activeSlideKey]);

  // Logo resolution runs independently of trailer initialization so enriched metadata never resets trailers.
  const activeItemTmdbId = activeItem?.tmdb_id ?? null;
  const activeItemEnriched = Boolean(activeItem?.tmdb_enriched);
  const canResolveHeroLogo = shouldResolveHeroLogo(activeItem);
  useEffect(() => {
    if (!activeSlideKey || syncLogo || !canResolveHeroLogo) return;
    const target = activeItemRef.current;
    if (!target || !shouldResolveHeroLogo(target)) return;

    let isCurrent = true;
    resolveLogo(target, { priority: RequestPriority.HERO }).then((url) => {
      if (isCurrent && url) {
        setAsyncLogoUrl(url);
      }
    });

    return () => {
      isCurrent = false;
    };
  }, [activeSlideKey, activeItemTmdbId, activeItemEnriched, syncLogo, canResolveHeroLogo]);

  // Trailer lifecycle depends strictly on stable active-item identity, never on outer items array
  // reference or progressive metadata enrichment updates.
  const trailerIdentity = getHeroTrailerIdentity(activeItem);
  const trailerItemId = trailerIdentity.id;
  const trailerItemSource = trailerIdentity.source;
  const trailerItemMediaType = trailerIdentity.mediaType;
  const activeAnilistTrailer =
    trailerItemSource === 'anilist' &&
    typeof activeItem?.trailer === 'string' &&
    activeItem.trailer.trim().length > 0
      ? activeItem.trailer.trim()
      : null;

  const lastFetchedTrailerSlideRef = useRef<string>('');
  const currentTrailerSlideSignature =
    trailerItemId !== null
      ? `${trailerItemSource}:${trailerItemMediaType}:${trailerItemId}`
      : '';

  // Effect 1: Reset trailer ONLY on genuine slide identity change; fetch trailer once when active
  useEffect(() => {
    if (lastFetchedTrailerSlideRef.current !== currentTrailerSlideSignature) {
      clearRecoveryTimer();
      recoveryAttemptsRef.current = 0;
      hasPlayedOnceRef.current = false;
      setRecoveryNonce(0);
      setTrailerKey(null);
      setPlayerState('idle');
      lastFetchedTrailerSlideRef.current = '';
    }

    if (trailerItemId === null || !isActive) {
      return;
    }

    if (lastFetchedTrailerSlideRef.current === currentTrailerSlideSignature) {
      return;
    }

    let isCurrent = true;
    lastFetchedTrailerSlideRef.current = currentTrailerSlideSignature;

    if (trailerItemSource === 'anilist') {
      const initialTrailer = activeItemRef.current?.trailer;
      if (typeof initialTrailer === 'string' && initialTrailer.trim().length > 0) {
        setTrailerKey(initialTrailer.trim());
        setPlayerState('loading');
      }
      return () => {
        isCurrent = false;
      };
    }

    const numericTmdbId = Number(trailerItemId);
    const tmdbTrailerMediaType: 'movie' | 'tv' = trailerItemMediaType === 'tv' ? 'tv' : 'movie';
    if (Number.isFinite(numericTmdbId)) {
      fetchTrailer(numericTmdbId, tmdbTrailerMediaType)
        .then((key) => {
          if (isCurrent && key) {
            setTrailerKey(key);
            setPlayerState('loading');
          }
        })
        .catch(() => {
          // Keep static backdrop visible on trailer lookup failure
        });
    }

    return () => {
      isCurrent = false;
    };
  }, [
    currentTrailerSlideSignature,
    trailerItemId,
    trailerItemSource,
    trailerItemMediaType,
    isActive,
    clearRecoveryTimer,
  ]);

  // Effect 2: Non-destructive AniList trailer population when enrichment supplies a trailer later.
  // Never tears down an existing active trailer iframe.
  useEffect(() => {
    if (!isActive || trailerItemSource !== 'anilist' || !activeAnilistTrailer) return;
    setTrailerKey((prev) => {
      const next = resolveHeroTrailerTransition(prev, activeAnilistTrailer);
      if (next && next !== prev) {
        setPlayerState('loading');
      }
      return next;
    });
  }, [trailerItemId, trailerItemSource, activeAnilistTrailer, isActive]);

  const isPlaybackEligible = shouldHeroPlayTrailer({
    isActive,
    isDocumentVisible,
    isInViewport,
    trailerKey,
  });
  isPlaybackEligibleRef.current = isPlaybackEligible;

  // Effect 3: Instance-scoped YouTube postMessage listener (StrictMode-safe, zero about:blank mutation,
  // zero global YT.Player DOM destruction, zero blind reveal timer).
  useEffect(() => {
    if (!shouldRunHeroTrailerLifecycle(trailerKey, isActive)) {
      return;
    }

    let isCurrent = true;

    const handleMessage = (event: MessageEvent) => {
      if (!isCurrent) return;
      if (!isTrustedYoutubeOrigin(event.origin)) return;

      const iframeWin = iframeRef.current?.contentWindow;
      if (iframeWin && event.source && event.source !== iframeWin) {
        return;
      }

      const signal = extractYoutubePlayerSignal(event.data);
      if (!signal) return;

      if (signal.type === 'ready') {
        postYoutubeCommand(iframeRef.current, 'unloadModule', ['captions']);
        postYoutubeCommand(iframeRef.current, 'mute');
        if (isPlaybackEligibleRef.current) {
          postYoutubeCommand(iframeRef.current, 'playVideo');
        } else {
          postYoutubeCommand(iframeRef.current, 'pauseVideo');
        }
        return;
      }

      if (signal.type === 'error') {
        clearRecoveryTimer();
        setPlayerState('error');
        return;
      }

      if (signal.type === 'state') {
        if (signal.state === YOUTUBE_PLAYER_STATE.PLAYING) {
          clearRecoveryTimer();
          hasPlayedOnceRef.current = true;
          postYoutubeCommand(iframeRef.current, 'unloadModule', ['captions']);
          if (!isPlaybackEligibleRef.current) {
            postYoutubeCommand(iframeRef.current, 'pauseVideo');
            setPlayerState('paused');
            return;
          }
          setPlayerState('playing');
          return;
        }

        if (signal.state === YOUTUBE_PLAYER_STATE.ENDED) {
          clearRecoveryTimer();
          if (isPlaybackEligibleRef.current) {
            postYoutubeCommand(iframeRef.current, 'playVideo');
          }
          setPlayerState('ended');
          return;
        }

        setPlayerState((prev) => resolveYoutubeStateTransition(prev, signal.state));
      }
    };

    window.addEventListener('message', handleMessage);

    // Re-establish listening handshake if iframe already mounted (safe under React StrictMode)
    if (iframeRef.current?.contentWindow) {
      sendYoutubeListeningHandshake(iframeRef.current, playerElementId);
    }

    return () => {
      isCurrent = false;
      clearRecoveryTimer();
      window.removeEventListener('message', handleMessage);
      // Pause playback politely without destructive about:blank navigation or DOM teardown
      postYoutubeCommand(iframeRef.current, 'pauseVideo');
    };
  }, [trailerKey, isActive, playerElementId, recoveryNonce, clearRecoveryTimer]);

  // Effect 4: Visibility & viewport pause/resume lifecycle with single bounded recovery remount
  useEffect(() => {
    if (!trailerKey) return;

    if (!isPlaybackEligible) {
      clearRecoveryTimer();
      postYoutubeCommand(iframeRef.current, 'pauseVideo');
      setPlayerState((prev) => (prev === 'error' || prev === 'idle' ? prev : 'paused'));
      return;
    }

    if (playerStateRef.current === 'error') {
      return;
    }

    if (playerStateRef.current === 'playing') {
      return;
    }

    // Attempt graceful resume without reloading the iframe
    sendYoutubeListeningHandshake(iframeRef.current, playerElementId);
    postYoutubeCommand(iframeRef.current, 'mute');
    postYoutubeCommand(iframeRef.current, 'playVideo');

    // Bounded recovery watchdog: if player does not confirm PLAYING after becoming visible again,
    // remount the iframe ONCE with a new recovery key while keeping static backdrop visible.
    clearRecoveryTimer();
    recoveryTimerRef.current = setTimeout(() => {
      recoveryTimerRef.current = null;
      if (!isPlaybackEligibleRef.current) return;
      if (playerStateRef.current === 'playing' || playerStateRef.current === 'error') return;

      if (recoveryAttemptsRef.current < HERO_TRAILER_MAX_RECOVERY_ATTEMPTS) {
        recoveryAttemptsRef.current += 1;
        setPlayerState('recovering');
        setRecoveryNonce((n) => n + 1);
      }
    }, HERO_TRAILER_RECOVERY_TIMEOUT_MS);

    return () => {
      clearRecoveryTimer();
    };
  }, [trailerKey, isPlaybackEligible, playerElementId, recoveryNonce, clearRecoveryTimer]);

  const handleTrailerIframeLoad = useCallback(() => {
    if (!trailerKey) return;
    sendYoutubeListeningHandshake(iframeRef.current, playerElementId);
    postYoutubeCommand(iframeRef.current, 'mute');
    if (isPlaybackEligibleRef.current) {
      postYoutubeCommand(iframeRef.current, 'playVideo');
    } else {
      postYoutubeCommand(iframeRef.current, 'pauseVideo');
    }
  }, [trailerKey, playerElementId]);

  const handleTrailerIframeError = useCallback(() => {
    clearRecoveryTimer();
    setPlayerState('error');
  }, [clearRecoveryTimer]);

  if (!items || items.length === 0 || !activeItem) return <HeroSkeleton />;

  const isTrailerVisible = isHeroTrailerVisible({
    trailerKey,
    playerState,
    isPlaybackEligible,
  });

  // Extract clean metadata
  const getMetadata = (item: any): string[] => {
    const list: string[] = [];

    // 1. Media Type
    if (item.source === 'anilist') {
      list.push('Anime');
    } else if (item.media_type === 'tv' || item.first_air_date || item.number_of_seasons) {
      list.push('Series');
    } else if (item.media_type === 'movie' || item.release_date) {
      list.push('Movie');
    } else {
      list.push('Series');
    }

    // 2. Primary Genre
    if (Array.isArray(item.genres) && item.genres.length > 0) {
      const g = item.genres[0];
      const gName = typeof g === 'string' ? g : g?.name;
      if (gName) list.push(gName);
    } else if (Array.isArray(item.genre_ids) && item.genre_ids.length > 0) {
      const genreMap: Record<number, string> = {
        28: 'Action', 12: 'Adventure', 16: 'Animation', 35: 'Comedy', 80: 'Crime',
        99: 'Documentary', 18: 'Drama', 10751: 'Family', 14: 'Fantasy', 36: 'History',
        27: 'Horror', 10402: 'Music', 9648: 'Mystery', 10749: 'Romance', 878: 'Sci-Fi',
        10770: 'TV Movie', 53: 'Thriller', 10752: 'War', 37: 'Western',
        10759: 'Action & Adventure', 10762: 'Kids', 10765: 'Sci-Fi & Fantasy'
      };
      const found = genreMap[item.genre_ids[0]];
      if (found) list.push(found);
    }

    // 3. Release Year
    const year = item.startDate?.year || (item.release_date || item.first_air_date)?.slice(0, 4) || item.year;
    if (year) list.push(String(year));

    // 4. Seasons or Episodes
    if (item.number_of_seasons) {
      list.push(`${item.number_of_seasons} ${item.number_of_seasons === 1 ? 'Season' : 'Seasons'}`);
    } else if (item.episodes) {
      list.push(`${item.episodes} ${item.episodes === 1 ? 'Episode' : 'Episodes'}`);
    }

    // 5. Content Rating (if available from official TMDB content_ratings or release_dates)
    let rating: string | null = null;
    if (item.content_ratings?.results && Array.isArray(item.content_ratings.results)) {
      const match = item.content_ratings.results.find((r: any) => r.iso_3166_1 === 'US' || r.iso_3166_1 === 'IN' || r.iso_3166_1 === 'GB');
      if (match?.rating) rating = match.rating;
    }
    if (!rating && item.release_dates?.results && Array.isArray(item.release_dates.results)) {
      const usRel = item.release_dates.results.find((r: any) => r.iso_3166_1 === 'US' || r.iso_3166_1 === 'GB');
      const cert = usRel?.release_dates?.find((d: any) => d.certification)?.certification;
      if (cert) rating = cert;
    }
    if (!rating && item.certification) {
      rating = item.certification;
    }
    if (rating) {
      list.push(rating);
    }

    return list;
  };

  const metadataItems = getMetadata(activeItem);

  // Description / Overview
  const rawDescription = activeItem.overview || activeItem.description || '';
  const description = rawDescription.replace(/<[^>]+>/g, '').trim();

  // Title fallback
  const activeTitle = activeItem.title?.english || activeItem.title?.romaji || activeItem.title || activeItem.name || '';

  const handlePlay = () => {
    if (activeItem.source === 'anilist') {
      navigate(`/play/anime/${activeItem.id}/1`);
    } else {
      const type = activeItem.media_type || (activeItem.first_air_date ? 'tv' : 'movie');
      if (type === 'tv') {
        navigate(`/play/tv/${activeItem.id}/1/1`);
      } else {
        navigate(`/play/movie/${activeItem.id}`);
      }
    }
  };

  const handleMoreInfo = () => {
    if (activeItem.source === 'anilist') {
      navigate(`/anime/${activeItem.id}`);
    } else {
      const type = activeItem.media_type || (activeItem.first_air_date ? 'tv' : 'movie');
      if (type === 'tv') {
        navigate(`/watch/tv/${activeItem.id}`);
      } else {
        navigate(`/watch/movie/${activeItem.id}`);
      }
    }
  };

  const activeAmbientColor =
    ambientColors[getHeroAmbientCacheKey(activeItem)] ||
    getCachedAmbientColor(activeItem) ||
    DEFAULT_AMBIENT_COLOR;

  return (
    <section className="relative w-full px-4 sm:px-8 lg:px-[56px] pt-4 sm:pt-6 md:pt-[28px] select-none">
      {/* Dedicated Dynamic Ambient Backlighting Layer (Behind Hero, Sidebar & Top Viewport) */}
      <div
        className="pointer-events-none select-none absolute -top-16 -left-[120px] -right-8 -bottom-32 z-0"
        aria-hidden="true"
      >
        {items.map((item, idx) => {
          const isAmbientActive = idx === safeIndex;
          const key = getHeroAmbientCacheKey(item);
          const itemColor =
            ambientColors[key] || getCachedAmbientColor(item) || DEFAULT_AMBIENT_COLOR;
          return (
            <div
              key={`ambient-${key}-${idx}`}
              className={`absolute inset-0 transition-opacity duration-1000 ease-in-out will-change-opacity ${
                isAmbientActive ? 'opacity-100' : 'opacity-0'
              }`}
              style={{
                background: buildAmbientBackgroundStyle(itemColor),
              }}
            />
          );
        })}
        {/* Smooth Vertical Fade-to-Black Mask so the ambient glow dissolves naturally into Miyoro's black background */}
        <div
          className="absolute inset-0"
          style={{
            background:
              'linear-gradient(to bottom, rgba(0,0,0,0.04) 0%, rgba(0,0,0,0) 26%, rgba(0,0,0,0.26) 56%, rgba(0,0,0,0.76) 82%, #000000 100%)',
          }}
        />
      </div>

      {/* Inset Rounded Hero Container */}
      <div
        ref={heroContainerRef}
        className="relative z-10 w-full h-[70vh] sm:h-[76vh] md:h-[80vh] min-h-[520px] md:min-h-[600px] max-h-[840px] rounded-[18px] sm:rounded-[22px] md:rounded-[24px] overflow-hidden bg-[#0a0a0a] border border-white/10 transition-shadow duration-1000 ease-in-out isolate [transform:translateZ(0)] flex flex-col justify-end p-6 sm:p-10 md:p-12 lg:p-14"
        style={{
          boxShadow: `0 20px 60px rgba(0, 0, 0, 0.85), 0 -10px 72px -12px rgba(${activeAmbientColor.cssRgb}, 0.34), 0 0 110px -20px rgba(${activeAmbientColor.cssRgb}, 0.22)`,
        }}
      >
        
        {/* Layer 0: YouTube Player (Strictly clipped inside rounded hero container) */}
        <div className="absolute inset-0 w-full h-full z-0 pointer-events-none overflow-hidden rounded-[inherit] bg-black">
          {trailerKey && playerState !== 'error' && (
            <div className={`absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-[45%] w-[100vw] h-[56.25vw] min-h-[100vh] min-w-[177.77vh] scale-[1.12] pointer-events-none transition-opacity duration-700 ease-in-out will-change-opacity ${isTrailerVisible ? 'opacity-100' : 'opacity-0'}`}>
              <iframe
                ref={iframeRef}
                id={playerElementId}
                key={`${trailerKey}-${recoveryNonce}`}
                src={`https://www.youtube.com/embed/${trailerKey}?autoplay=1&mute=1&loop=1&playlist=${trailerKey}&controls=0&disablekb=1&fs=0&modestbranding=1&rel=0&iv_load_policy=3&playsinline=1&enablejsapi=1&widgetid=1&origin=${encodeURIComponent(typeof window !== 'undefined' ? window.location.origin : '')}&cc_load_policy=0`}
                title={`${activeTitle || 'Featured'} trailer`}
                className="w-full h-full pointer-events-none object-cover"
                allow="autoplay; encrypted-media"
                tabIndex={-1}
                onLoad={handleTrailerIframeLoad}
                onError={handleTrailerIframeError}
              />
            </div>
          )}
        </div>

        {/* Layer 1: Static Backdrop Images (Strictly clipped inside rounded hero container) */}
        <div className="absolute inset-0 w-full h-full z-10 pointer-events-none overflow-hidden rounded-[inherit]">
          {items.map((item, idx) => {
            const isSlideActive = idx === safeIndex;
            if (!isSlideActive && !loadedSlideIndices.includes(idx)) {
              return null;
            }
            const slideKey = `${item.source || item.media_type || ''}:${item.id}`;
            const displaySlideItem = enrichedSlides[slideKey]
              ? mergeHeroEnrichedItem(item, enrichedSlides[slideKey])
              : item;
            const isVisible = isSlideActive && !isTrailerVisible;
            const backdropCandidates = getLandscapeImageCandidates(displaySlideItem, {
              tmdbBackdropBaseUrl: IMAGE_BASE_URL,
              tmdbPosterBaseUrl: IMAGE_BASE_URL,
            });
            const currentFallbackIdx =
              slideKey in slideBackdropFallbackIndex ? slideBackdropFallbackIndex[slideKey] : 0;
            const slideBackdropSrc =
              currentFallbackIdx !== null
                ? (backdropCandidates[currentFallbackIdx] ?? null)
                : null;
            return slideBackdropSrc ? (
              <img 
                key={`base-${item.id}`}
                src={slideBackdropSrc} 
                alt={displaySlideItem.title || displaySlideItem.name} 
                loading={isSlideActive ? "eager" : "lazy"}
                decoding="async"
                fetchPriority={isSlideActive ? "high" : "low"}
                onLoad={(e) => {
                  if (isSlideActive) {
                    triggerActiveAmbientExtraction(displaySlideItem, e.currentTarget);
                  }
                }}
                onError={() => {
                  setSlideBackdropFallbackIndex((prev) => ({
                    ...prev,
                    [slideKey]: resolveNextFallbackIndex(
                      slideKey in prev ? prev[slideKey] : 0,
                      backdropCandidates.length
                    ),
                  }));
                }}
                className={`absolute inset-0 w-full h-full object-cover object-top transition-opacity duration-700 ease-in-out ${isVisible ? 'opacity-100' : 'opacity-0'}`}
              />
            ) : (
              <div
                key={`base-fallback-${item.id}`}
                aria-hidden="true"
                className={`absolute inset-0 w-full h-full bg-gradient-to-br from-[#16171d] via-[#0e0f14] to-[#08080a] transition-opacity duration-700 ease-in-out ${isVisible ? 'opacity-100' : 'opacity-0'}`}
              />
            );
          })}
        </div>

        {/* Layer 2: Single Left-to-Right Gradient & Subtle Bottom Blend */}
        <div className="absolute inset-y-0 left-0 w-full bg-gradient-to-r from-black/80 via-black/30 via-35% to-transparent to-65% z-20 pointer-events-none" />
        <div className="absolute inset-x-0 bottom-0 h-20 sm:h-24 bg-gradient-to-t from-black/50 to-transparent z-20 pointer-events-none" />

        {/* Layer 3: Left-Aligned Hero Content Hierarchy */}
        <div className="relative w-full z-30 flex flex-col justify-end">
          
          {/* Left Information Stack: Logo -> Metadata -> Description -> Buttons */}
          <div key={activeItem.id} className="animate-fade-in flex flex-col space-y-3.5 sm:space-y-4 max-w-md sm:max-w-lg md:max-w-xl">
            
            {/* 1. HD Clear Logo (Middle/Lower-Middle Left, Preserve Aspect Ratio & Fallback) */}
            {currentLogo ? (
              <div className={`flex items-end origin-bottom-left transition-[transform,height] duration-700 ease-in-out ${
                isTrailerVisible 
                  ? 'h-14 sm:h-20 md:h-24 lg:h-28 scale-[0.92]' 
                  : 'h-16 sm:h-24 md:h-32 lg:h-36 scale-100'
              }`}>
                <img 
                  key={currentLogo}
                  src={currentLogo} 
                  alt={activeTitle} 
                  className="max-h-full max-w-[240px] sm:max-w-[340px] md:max-w-[420px] object-contain object-left select-none filter drop-shadow-[0_4px_16px_rgba(0,0,0,0.9)]"
                  loading="eager"
                  decoding="async"
                  fetchPriority="high"
                />
              </div>
            ) : (
              <h1 className={`font-black text-white tracking-tight uppercase leading-none drop-shadow-[0_4px_14px_rgba(0,0,0,0.9)] origin-bottom-left transition-[transform,font-size] duration-700 ease-in-out ${
                isTrailerVisible 
                  ? 'text-2xl sm:text-4xl md:text-5xl scale-[0.92]' 
                  : 'text-3xl sm:text-5xl md:text-6xl scale-100'
              }`}>
                {activeTitle}
              </h1>
            )}

            {/* 2. Metadata Row Immediately Below Logo (Unboxed Text with Bullet Separators) */}
            {metadataItems.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm font-semibold text-white/90 drop-shadow-md">
                {metadataItems.map((meta, i) => (
                  <React.Fragment key={i}>
                    <span>{meta}</span>
                    {i < metadataItems.length - 1 && (
                      <span className="text-white/45 select-none">•</span>
                    )}
                  </React.Fragment>
                ))}
              </div>
            )}

            {/* 3. Description Below Metadata (Faintly fades out and collapses when trailer plays) */}
            {description && (
              <p className={`text-xs sm:text-sm md:text-[15px] text-white/85 leading-relaxed max-w-md md:max-w-lg drop-shadow-[0_2px_4px_rgba(0,0,0,0.8)] font-normal overflow-hidden transition-[opacity,max-height,transform,margin] duration-700 ease-in-out ${
                isTrailerVisible 
                  ? 'opacity-0 max-h-0 -translate-y-2 pointer-events-none -my-1.5' 
                  : 'opacity-100 max-h-28 line-clamp-3 translate-y-0 my-0'
              }`}>
                {description}
              </p>
            )}

            {/* 4. Pill Action Buttons (Play & More Info matching Netflix reference) */}
            <div className="flex items-center gap-3 pt-1">
              <button 
                type="button"
                onClick={handlePlay}
                className="bg-white hover:bg-white/90 active:scale-95 text-black px-6 sm:px-7 py-2.5 rounded-full font-bold text-sm sm:text-base flex items-center gap-2 transition-transform shadow-[0_4px_12px_rgba(0,0,0,0.5)] cursor-pointer"
              >
                <Play className="w-4 h-4 sm:w-5 sm:h-5 fill-current text-black" />
                <span>Play</span>
              </button>
              <button 
                type="button"
                onClick={handleMoreInfo}
                className="bg-white/15 hover:bg-white/25 active:scale-95 text-white border border-white/15 px-6 sm:px-7 py-2.5 rounded-full font-semibold text-sm sm:text-base flex items-center gap-2 transition-colors backdrop-blur-md shadow-md cursor-pointer"
              >
                <Info className="w-4 h-4 sm:w-5 sm:h-5" />
                <span>More Info</span>
              </button>
            </div>

          </div>

        </div>

        {/* Hero Bottom Completion Timer Bar */}
        <div className="absolute inset-x-0 bottom-0 h-[3px] bg-white/15 z-30 overflow-hidden pointer-events-none">
          <div
            key={safeIndex}
            className="h-full bg-white w-full animate-progress"
            style={{
              animationDuration: '30s',
              animationPlayState: canRotateCarousel ? 'running' : 'paused',
            }}
          />
        </div>
      </div>
    </section>
  );
}
