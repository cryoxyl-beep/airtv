import React, { useRef, useState, useEffect, useLayoutEffect, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { IMAGE_BASE_URL_W500, resolveLogo, getCachedLogo, fetchDetails } from '../api/tmdb';
import { enrichAnimeArtwork } from '../api/anilist';
import { buildAnimeEpisodeList } from '../api/animeResolver';
import { dedupeItems } from '../utils/dedupe';
import {
  getLandscapeImageCandidates,
  getPortraitImageCandidates,
  hasDisplayableCardArtwork,
  resolveNextFallbackIndex,
} from '../utils/artwork';
import {
  RequestPriority,
  getCardObserverRootMargin,
} from '../utils/networkPriority';
import {
  computeAlignedRowScrollTarget,
  computeLandscapeRowMetrics,
  estimateAvailableRowWidth,
  type LandscapeRowMetrics,
} from '../utils/rowLayout';
import RatingRing from './MiyoroRatingRing';
import { RankedItem } from './MiyoroRankNumbers';
import { useTitleHoverPreview } from './TitleHoverPreview';

function useResponsivePosterWidth() {
  const [posterWidth, setPosterWidth] = useState<number>(() => {
    if (typeof window === 'undefined') return 195;
    const vw = window.innerWidth;
    if (vw >= 1024) return 195;
    if (vw >= 768) return 175;
    if (vw >= 640) return 155;
    return 135;
  });

  useEffect(() => {
    const handleResize = () => {
      const vw = window.innerWidth;
      const next = vw >= 1024 ? 195 : vw >= 768 ? 175 : vw >= 640 ? 155 : 135;
      setPosterWidth((prev) => (prev !== next ? next : prev));
    };
    window.addEventListener('resize', handleResize, { passive: true });
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  return posterWidth;
}

interface RowProps {
  title: string;
  items: any[];
  isTop10?: boolean;
  isFirstRow?: boolean;
}

const visibilityListeners = new Map<Element, () => void>();
let globalObserver: IntersectionObserver | null = null;
let globalObserverMargin: string | null = null;

const getGlobalObserver = () => {
  if (typeof window === "undefined") return null;
  const targetMargin = getCardObserverRootMargin();
  if (!globalObserver || globalObserverMargin !== targetMargin) {
    if (globalObserver && visibilityListeners.size === 0) {
      globalObserver.disconnect();
      globalObserver = null;
    }
    if (!globalObserver) {
      globalObserverMargin = targetMargin;
      globalObserver = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) {
              const callback = visibilityListeners.get(entry.target);
              if (callback) {
                callback();
                globalObserver?.unobserve(entry.target);
                visibilityListeners.delete(entry.target);
              }
            }
          });
        },
        { rootMargin: targetMargin }
      );
    }
  }
  return globalObserver;
};

const observeElement = (element: Element, callback: () => void) => {
  visibilityListeners.set(element, callback);
  getGlobalObserver()?.observe(element);
};

const unobserveElement = (element: Element) => {
  visibilityListeners.delete(element);
  getGlobalObserver()?.unobserve(element);
};

const rowScrollPositions = new Map<string, number>();

/**
 * Determines whether a landscape card should invoke async `resolveLogo`.
 * Prevents repeating TMDB search/multi when anime enrichment already completed with no TMDB ID match.
 */
export const shouldResolveCardLogo = (item: any): boolean => {
  if (!item) return false;
  if (item.source === 'anilist') {
    if (!item.tmdb_enriched) return false;
    const hasTmdbId = Boolean(
      item.tmdb_id || item.fribb_mapping?.tmdbTvId || item.fribb_mapping?.tmdbMovieId
    );
    return hasTmdbId;
  }
  return true;
};

export const RowCard: React.FC<{
  item: any;
  isTop10?: boolean;
  index: number;
  isGridCard?: boolean;
  hideTitleWithLogo?: boolean;
  cardWidth?: number;
  isFirstRow?: boolean;
}> = React.memo(({ item, isTop10 = false, index, isGridCard = false, hideTitleWithLogo = false, cardWidth, isFirstRow = false }) => {
  const [displayItem, setDisplayItem] = useState<any>(item);
  const [imageFallbackIndex, setImageFallbackIndex] = useState<number | null>(0);
  const initialLogo = isTop10 ? null : getCachedLogo(item);
  const [logo, setLogo] = useState<string | null>(initialLogo);
  const [loadingLogo, setLoadingLogo] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const enrichmentAttemptedKeyRef = useRef<string | null>(null);
  const isInitialCriticalCard = isFirstRow && index < (isTop10 ? 5 : 4);
  const [isVisible, setIsVisible] = useState(isInitialCriticalCard);
  const navigate = useNavigate();
  const hoverPreview = useTitleHoverPreview(displayItem, frameRef);
  const top10PosterWidth = useResponsivePosterWidth();
  const isCardElevated = hoverPreview.isHovered || hoverPreview.isTransforming;

  useEffect(() => {
    setDisplayItem(item);
    setImageFallbackIndex(0);
    const cached = isTop10 ? null : getCachedLogo(item);
    setLogo(cached);
    setLoadingLogo(false);
    enrichmentAttemptedKeyRef.current = null;
  }, [item, isTop10]);

  const needsAnimeEnrichment =
    !isTop10 &&
    displayItem?.source === 'anilist' &&
    !displayItem?.tmdb_enriched;

  useEffect(() => {
    if (isTop10 || isVisible) return;
    if (logo && !needsAnimeEnrichment) return;
    const el = cardRef.current;
    if (el) {
      observeElement(el, () => {
        setIsVisible(true);
      });
    }
    return () => {
      if (el) {
        unobserveElement(el);
      }
    };
  }, [isTop10, isVisible, logo, needsAnimeEnrichment]);

  // Demand-driven bounded TMDB metadata & HD clear logo enrichment for visible AniList cards.
  // AniList portrait and landscape artwork remain strictly AniList-native and never swap to TMDB.
  useEffect(() => {
    if (!isVisible || !needsAnimeEnrichment) return;

    const attemptKey = `${displayItem?.source || ''}:${displayItem?.id ?? ''}`;
    if (enrichmentAttemptedKeyRef.current === attemptKey) return;
    enrichmentAttemptedKeyRef.current = attemptKey;

    let mounted = true;
    const priority = isFirstRow ? RequestPriority.VISIBLE_ROW : RequestPriority.VISIBLE_CARD;

    if (!getCachedLogo(displayItem)) {
      setLoadingLogo(true);
    }

    enrichAnimeArtwork(displayItem, { priority })
      .then((enriched) => {
        if (!mounted || !enriched) return;
        setDisplayItem(enriched);
        const enrichedLogo = getCachedLogo(enriched);
        if (enrichedLogo) {
          setLogo(enrichedLogo);
          setLoadingLogo(false);
        } else if (!shouldResolveCardLogo(enriched)) {
          // Stop loading pulse when confirmed unmapped or after transient error (AniList artwork remains visible)
          setLoadingLogo(false);
        }
      })
      .catch(() => {
        if (mounted) {
          setLoadingLogo(false);
        }
      });

    return () => {
      mounted = false;
    };
  }, [isVisible, needsAnimeEnrichment, displayItem, isFirstRow]);

  useEffect(() => {
    if (isTop10) return;
    const cached = getCachedLogo(displayItem);
    if (cached) {
      setLogo(cached);
      setLoadingLogo(false);
      return;
    }

    if (!isVisible) return;

    // Wait for visible anime enrichment first, and never repeat TMDB search if enrichment confirmed no TMDB ID match
    if (!shouldResolveCardLogo(displayItem)) {
      setLoadingLogo(false);
      return;
    }

    let mounted = true;
    setLoadingLogo(true);
    const priority = isFirstRow ? RequestPriority.VISIBLE_ROW : RequestPriority.VISIBLE_CARD;

    const getLogo = async () => {
      try {
        const foundLogo = await resolveLogo(displayItem, { priority });
        if (!mounted) return;
        setLogo(foundLogo);
      } catch {
        if (mounted) setLogo(null);
      } finally {
        if (mounted) setLoadingLogo(false);
      }
    };
    getLogo();
    return () => {
      mounted = false;
    };
  }, [displayItem, isVisible, isTop10, isFirstRow]);

  const handleMouseEnter = (e: React.MouseEvent) => {
    hoverPreview.onMouseEnter(e);
    // Prefetch full metadata & episodes on hover so clicking is instant
    if (displayItem.source === 'anilist') {
      buildAnimeEpisodeList(
        displayItem.id,
        displayItem.number_of_episodes || 12,
        displayItem.anilist_raw?.streamingEpisodes,
        displayItem.backdrop_path
      ).catch(() => {});
    } else if (displayItem.id) {
      const type = displayItem.media_type || (displayItem.first_air_date ? 'tv' : 'movie');
      fetchDetails(displayItem.id, type === 'tv' ? 'tv' : 'movie').catch(() => {});
    }
  };

  const imageCandidates = useMemo(
    () =>
      isTop10
        ? getPortraitImageCandidates(displayItem, {
            tmdbPosterBaseUrl: IMAGE_BASE_URL_W500,
            tmdbBackdropBaseUrl: IMAGE_BASE_URL_W500,
          })
        : getLandscapeImageCandidates(displayItem, {
            tmdbBackdropBaseUrl: IMAGE_BASE_URL_W500,
            tmdbPosterBaseUrl: IMAGE_BASE_URL_W500,
          }),
    [displayItem, isTop10]
  );

  const currentImg =
    imageFallbackIndex !== null ? (imageCandidates[imageFallbackIndex] ?? null) : null;

  const handleCardClick = () => {
    if (displayItem.source === 'anilist') {
      navigate(`/anime/${displayItem.id}`, { state: { item: displayItem } });
    } else {
      const type = displayItem.media_type || (displayItem.first_air_date ? 'tv' : 'movie');
      if (type === 'tv') {
        navigate(`/watch/tv/${displayItem.id}`, { state: { item: displayItem } });
      } else {
        navigate(`/watch/movie/${displayItem.id}`, { state: { item: displayItem } });
      }
    }
  };

  const posterFrame = (
    <div
      ref={frameRef}
      tabIndex={0}
      data-card-transforming={hoverPreview.isTransforming ? 'true' : 'false'}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={hoverPreview.onMouseLeave}
      onMouseDown={hoverPreview.onMouseDown}
      onFocus={hoverPreview.onFocus}
      onBlur={hoverPreview.onBlur}
      onClick={handleCardClick}
      style={{
        opacity: hoverPreview.isTransforming ? 0 : 1,
        transition: isTop10
          ? hoverPreview.isTransforming
            ? 'opacity 60ms linear'
            : 'opacity 180ms ease-out'
          : 'none',
      }}
      className={`relative overflow-hidden bg-[#141414] border border-white/10 shadow-[0_4px_15px_rgba(0,0,0,0.5),0_0_20px_rgba(255,255,255,0.06)] hover:border-white/25 focus-visible:border-white/40 focus:outline-none cursor-pointer z-20 ${
        isTop10 ? 'w-full h-full rounded-lg' : 'w-full aspect-video rounded-xl'
      }`}
    >
      {currentImg ? (
        <img
          src={currentImg}
          alt={displayItem.title || displayItem.name}
          className="w-full h-full object-cover"
          loading={isInitialCriticalCard ? "eager" : "lazy"}
          fetchPriority={isFirstRow && index < 4 ? "high" : "auto"}
          decoding="async"
          draggable={false}
          onError={() => {
            setImageFallbackIndex((prev) =>
              resolveNextFallbackIndex(prev, imageCandidates.length)
            );
          }}
        />
      ) : (
        <div
          aria-hidden="true"
          className="w-full h-full bg-gradient-to-br from-[#1f2128] via-[#15161c] to-[#0f1014]"
        />
      )}

      <RatingRing value={displayItem.vote_average ?? displayItem.rating ?? (displayItem.averageScore ? displayItem.averageScore / 10 : null)} corner="top-right" className="z-30" />

      {/* Logo Overlay with subtle bottom gradient for readability (omitted on portrait Top 10 posters where artwork has embedded title) */}
      {!isTop10 && (
        <div className="absolute inset-x-0 bottom-0 h-full bg-gradient-to-t from-black/85 via-black/20 to-transparent flex flex-col justify-end items-center px-[8%] pb-[7%] pointer-events-none z-20">
          {loadingLogo ? (
            <div className="w-[58%] h-5 bg-white/20 animate-pulse rounded"></div>
          ) : logo ? (
            <>
              <img
                src={logo}
                alt={displayItem.title || displayItem.name}
                className="max-h-[42%] max-w-[80%] object-contain object-center drop-shadow-[0_4px_10px_rgba(0,0,0,0.9)]"
                loading={isInitialCriticalCard ? "eager" : "lazy"}
                draggable={false}
                decoding="async"
                onError={() => {
                  setLogo(null);
                }}
              />
              {displayItem.source === 'anilist' && !hideTitleWithLogo && (
                <p className="text-white/80 text-[11px] font-semibold tracking-wide drop-shadow-md mt-1 text-center line-clamp-1">
                  {displayItem.title || displayItem.name}
                </p>
              )}
            </>
          ) : (
            <h3 className="text-white font-bold text-sm sm:text-base drop-shadow-md text-center line-clamp-2">
              {displayItem.title || displayItem.name}
            </h3>
          )}
        </div>
      )}
    </div>
  );

  const landscapeCardStyle =
    !isTop10 && !isGridCard && typeof cardWidth === 'number' && cardWidth > 0
      ? { width: `${cardWidth}px` }
      : undefined;

  return (
    <div
      ref={cardRef}
      style={landscapeCardStyle}
      className={`relative flex-shrink-0 flex items-center group transition-all duration-300 ease-out ${
        isCardElevated ? 'z-50' : 'z-10'
      } ${
        isTop10
          ? 'gap-0'
          : isGridCard
          ? 'w-full'
          : landscapeCardStyle
          ? ''
          : 'w-[220px] sm:w-[240px] md:w-[calc((100%-12px)/2)] lg:w-[calc((100%-28px)/3)] xl:w-[calc((100%-42px)/4)]'
      }`}
    >
      {isTop10 ? (
        <RankedItem
          rank={index + 1}
          posterWidth={top10PosterWidth}
          stroke={isCardElevated ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,.42)'}
          fill={isCardElevated ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,.05)'}
        >
          {posterFrame}
        </RankedItem>
      ) : (
        posterFrame
      )}
    </div>
  );
});

const Row = React.memo(function Row({ title, items, isTop10 = false, isFirstRow = false }: RowProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const endSpacerRef = useRef<HTMLDivElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [startX, setStartX] = useState(0);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [renderAll, setRenderAll] = useState(isTop10);
  const [hoveredEdge, setHoveredEdge] = useState<'left' | 'right' | null>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);
  const top10PosterWidth = useResponsivePosterWidth();

  const [rowMetrics, setRowMetrics] = useState<LandscapeRowMetrics>(() => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
    return computeLandscapeRowMetrics(estimateAvailableRowWidth(vw), vw);
  });

  const uniqueItems = useMemo(() => {
    const deduped = dedupeItems(items || []);
    const filtered = deduped.filter((item) => hasDisplayableCardArtwork(item, isTop10));
    return isTop10 ? filtered.slice(0, 10) : filtered;
  }, [items, isTop10]);

  const displayedItems = renderAll ? uniqueItems : uniqueItems.slice(0, 8);

  useEffect(() => {
    if (renderAll) return;
    const timer = setTimeout(() => {
      setRenderAll(true);
    }, 180);
    return () => clearTimeout(timer);
  }, [renderAll]);

  const recomputeRowMetrics = useCallback(() => {
    if (isTop10 || typeof window === 'undefined') return;
    const vw = window.innerWidth;
    const measuredWidth = rowRef.current?.clientWidth || 0;
    const availableWidth = measuredWidth > 0 ? measuredWidth : estimateAvailableRowWidth(vw);
    const next = computeLandscapeRowMetrics(availableWidth, vw);
    setRowMetrics((prev) =>
      prev.columns === next.columns &&
      prev.gap === next.gap &&
      prev.cardWidth === next.cardWidth &&
      prev.pageStride === next.pageStride
        ? prev
        : next
    );
  }, [isTop10]);

  const updateScrollEdges = useCallback(() => {
    const el = rowRef.current;
    if (!el) return;
    const { scrollLeft: sl, scrollWidth, clientWidth } = el;
    setCanScrollLeft(sl > 8);

    // Measure untransformed layout right edge of the last card so CSS hover states never inflate scrollWidth
    const lastCard = endSpacerRef.current?.previousElementSibling as HTMLElement | null;
    if (displayedItems.length < uniqueItems.length) {
      setCanScrollRight(true);
    } else if (lastCard && displayedItems.length > 0) {
      const lastCardRight = lastCard.offsetLeft + lastCard.offsetWidth;
      setCanScrollRight(sl + clientWidth < lastCardRight - 8);
    } else {
      setCanScrollRight(sl + clientWidth < scrollWidth - 8);
    }
  }, [displayedItems.length, uniqueItems.length]);

  // Restore horizontal scroll from fast in-memory map & measure exact row width before paint
  useLayoutEffect(() => {
    recomputeRowMetrics();
    const savedX = rowScrollPositions.get(title);
    if (savedX && rowRef.current && items.length > 0) {
      rowRef.current.scrollLeft = savedX;
    }
    updateScrollEdges();
  }, [title, items.length, recomputeRowMetrics, updateScrollEdges]);

  // Save horizontal scroll to fast in-memory map and keep dimensions & edge arrows in sync
  useEffect(() => {
    const handleScroll = () => {
      if (!renderAll) setRenderAll(true);
      if (rowRef.current) {
        rowScrollPositions.set(title, rowRef.current.scrollLeft);
      }
      updateScrollEdges();
    };

    const handleWindowResize = () => {
      recomputeRowMetrics();
      updateScrollEdges();
    };

    const node = rowRef.current;
    if (node) {
      node.addEventListener('scroll', handleScroll, { passive: true });
    }
    window.addEventListener('resize', handleWindowResize, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (node && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        recomputeRowMetrics();
        updateScrollEdges();
      });
      resizeObserver.observe(node);
    }

    recomputeRowMetrics();
    updateScrollEdges();

    return () => {
      if (node) node.removeEventListener('scroll', handleScroll);
      window.removeEventListener('resize', handleWindowResize);
      if (resizeObserver) resizeObserver.disconnect();
    };
  }, [title, renderAll, recomputeRowMetrics, updateScrollEdges, items.length]);

  const handleMouseDown = (e: React.MouseEvent) => {
    if (!renderAll) setRenderAll(true);
    setIsDragging(true);
    setStartX(e.pageX - (rowRef.current?.offsetLeft || 0));
    setScrollLeft(rowRef.current?.scrollLeft || 0);
  };

  const handleMouseLeave = () => {
    setIsDragging(false);
  };

  const handleMouseUp = () => {
    setIsDragging(false);
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!isDragging) return;
    e.preventDefault();
    const x = e.pageX - (rowRef.current?.offsetLeft || 0);
    const walk = (x - startX) * 2;
    if (rowRef.current) {
      rowRef.current.scrollLeft = scrollLeft - walk;
    }
  };

  const handleTrackMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!renderAll) setRenderAll(true);
    updateScrollEdges();
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const cornerThreshold = Math.min(116, rect.width * 0.14);
    if (x <= cornerThreshold) {
      setHoveredEdge('left');
    } else if (x >= rect.width - cornerThreshold) {
      setHoveredEdge('right');
    } else {
      setHoveredEdge(null);
    }
  };

  const scrollByDirection = (direction: 'left' | 'right') => {
    if (!renderAll) setRenderAll(true);
    const el = rowRef.current;
    if (!el) return;

    if (isTop10) {
      const step = Math.max(el.clientWidth * 0.78, 320);
      el.scrollBy({
        left: direction === 'left' ? -step : step,
        behavior: 'smooth',
      });
      return;
    }

    const targetLeft = computeAlignedRowScrollTarget(
      direction,
      el.scrollLeft,
      el.clientWidth,
      el.scrollWidth,
      rowMetrics
    );
    el.scrollTo({
      left: targetLeft,
      behavior: 'smooth',
    });
  };

  const showLeftNav = hoveredEdge === 'left' && canScrollLeft && !isDragging && displayedItems.length > 0;
  const showRightNav = hoveredEdge === 'right' && canScrollRight && !isDragging && displayedItems.length > 0;
  const skeletonCount = isTop10 ? 6 : Math.max(4, rowMetrics.columns || 4);

  // If items were provided but none have valid same-provider artwork, avoid trapping the row in permanent skeletons
  if (Array.isArray(items) && items.length > 0 && uniqueItems.length === 0) {
    return null;
  }

  return (
    <div
      className="relative group/row"
      onMouseEnter={() => {
        if (!renderAll) setRenderAll(true);
      }}
      onTouchStart={() => {
        if (!renderAll) setRenderAll(true);
      }}
    >
      <div className="flex items-center justify-between pl-12 pr-12 mb-2">
        <h2 className="text-2xl font-bold text-white tracking-wide">{title}</h2>
      </div>

      <div
        className="relative"
        onMouseMove={handleTrackMouseMove}
        onMouseLeave={() => setHoveredEdge(null)}
      >
        {/* Left Edge Navigation Button (Full-height edge gradient + chevron, covers both portrait & landscape cards including hover scale) */}
        <button
          type="button"
          aria-label={`Scroll ${title} left`}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            scrollByDirection('left');
          }}
          className={`hidden md:flex group/nav items-center justify-start pl-3 sm:pl-4 absolute left-0 top-0 bottom-0 w-20 sm:w-24 md:w-28 z-[60] bg-gradient-to-r from-black via-black/75 to-transparent text-white/90 hover:text-white transition-opacity duration-200 ease-out cursor-pointer focus:outline-none ${
            showLeftNav
              ? 'opacity-100 pointer-events-auto'
              : 'opacity-0 pointer-events-none'
          }`}
        >
          <ChevronLeft className="w-7 h-7 sm:w-8 sm:h-8 stroke-[2.5] drop-shadow-[0_2px_10px_rgba(0,0,0,0.95)] transition-transform duration-150 group-hover/nav:scale-110 group-active/nav:scale-95" />
        </button>

        {/* Right Edge Navigation Button (Full-height edge gradient + chevron, covers both portrait & landscape cards including hover scale) */}
        <button
          type="button"
          aria-label={`Scroll ${title} right`}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            scrollByDirection('right');
          }}
          className={`hidden md:flex group/nav items-center justify-end pr-3 sm:pr-4 absolute right-0 top-0 bottom-0 w-20 sm:w-24 md:w-28 z-[60] bg-gradient-to-l from-black via-black/75 to-transparent text-white/90 hover:text-white transition-opacity duration-200 ease-out cursor-pointer focus:outline-none ${
            showRightNav
              ? 'opacity-100 pointer-events-auto'
              : 'opacity-0 pointer-events-none'
          }`}
        >
          <ChevronRight className="w-7 h-7 sm:w-8 sm:h-8 stroke-[2.5] drop-shadow-[0_2px_10px_rgba(0,0,0,0.95)] transition-transform duration-150 group-hover/nav:scale-110 group-active/nav:scale-95" />
        </button>

        <div
          ref={rowRef}
          data-row-columns={isTop10 ? 'top10' : String(rowMetrics.columns)}
          style={!isTop10 ? { gap: `${rowMetrics.gap}px` } : undefined}
          className={`relative flex items-center overflow-x-auto scrollbar-hide ${
            isTop10 ? 'gap-8 py-4' : 'py-3 md:mx-12'
          } ${isDragging ? 'cursor-grabbing select-none' : 'cursor-grab'}`}
          onMouseDown={handleMouseDown}
          onMouseLeave={handleMouseLeave}
          onMouseUp={handleMouseUp}
          onMouseMove={handleMouseMove}
        >
          <div className={`${isTop10 ? 'w-4' : 'w-9 md:hidden'} shrink-0`} />
          
          {displayedItems.length === 0 ? (
            [...Array(skeletonCount)].map((_, index) => (
              <div
                key={`skeleton-${index}`}
                style={!isTop10 ? { width: `${rowMetrics.cardWidth}px` } : undefined}
                className={`relative z-10 flex-shrink-0 flex items-center ${
                  isTop10 ? 'gap-0' : ''
                }`}
              >
                {isTop10 ? (
                  <RankedItem rank={index + 1} posterWidth={top10PosterWidth}>
                    <div className="relative rounded-lg overflow-hidden bg-white/5 animate-pulse z-20 w-full h-full" />
                  </RankedItem>
                ) : (
                  <div className="relative rounded-xl overflow-hidden bg-white/5 animate-pulse z-20 w-full aspect-video" />
                )}
              </div>
            ))
          ) : (
            displayedItems.map((item, index) => (
              <RowCard
                key={`${item.id}-${item.tmdb_id || index}`}
                item={item}
                isTop10={isTop10}
                index={index}
                hideTitleWithLogo={true}
                cardWidth={isTop10 ? undefined : rowMetrics.cardWidth}
                isFirstRow={isFirstRow}
              />
            ))
          )}

          <div ref={endSpacerRef} className={`${isTop10 ? 'w-4' : 'w-9 md:hidden'} shrink-0`} />
        </div>
      </div>
    </div>
  );
});

export default Row;
