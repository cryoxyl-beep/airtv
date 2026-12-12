import React, { useEffect, useState, useRef, useMemo, useCallback, useContext } from 'react';
import Hero from '../components/Hero';
import Row from '../components/Row';
import PlatformRow from '../components/PlatformRow';
import LogoReveal from '../components/MiyoroLogoReveal';
import HeroSkeleton from '../components/MiyoroHeroSkeleton';
import { LandscapeSkeletonRow, LandscapeSkeletonSection } from '../components/MiyoroLandscapeSkeleton';
import { SkeletonRow } from '../components/MiyoroSkeletons';
import EmptyState from '../components/MiyoroEmptyStates';
import { LoadingButton } from '../components/MiyoroSpinner';
import {
  fetchTrendingAnime,
  fetchTopRatedAnime,
} from '../api/anilist';
import {
  fetchTrending,
  fetchTop10,
  fetchMovieTop10,
  fetchTopRatedTV,
  fetchAllTimeFavorites,
} from '../api/tmdb';
import { dedupeItems } from '../utils/dedupe';
import { computeLandscapeRowMetrics, estimateAvailableRowWidth } from '../utils/rowLayout';
import {
  getRailPreloadRootMargin,
  isDocumentHidden,
} from '../utils/networkPriority';
import {
  preloadHomeData,
  loadTabInitialData,
  getCachedTabInitialData,
  subscribeTabUpdates,
  normalizeHomeTab,
  getCachedRail,
  setCachedRail,
  loadRailOnDemand,
  getTmdbGenre,
  getTmdbTVGenre,
  getAnilistGenre,
  getAnilistTag,
  mix,
  safeFetch,
  type TabInitialData,
} from '../utils/homeLoader';

export { preloadHomeData };

interface HomeRuntimeContextValue {
  isActive: boolean;
  initialDataReady: boolean;
}

const HomeActiveContext = React.createContext<HomeRuntimeContextValue>({
  isActive: true,
  initialDataReady: true,
});

/**
 * Determines whether a LazyRail is eligible to activate its IntersectionObserver / on-demand fetch.
 * Non-critical and unloaded rails wait until initial active-tab data has settled so tall viewports
 * never trigger Row 3+ catalog requests or race duplicate work during cold startup.
 */
export const shouldActivateLazyRailObserver = (params: {
  isHomeActive: boolean;
  initialDataReady: boolean;
  hasItems: boolean;
}): boolean => {
  return params.isHomeActive && params.initialDataReady && !params.hasItems;
};

// Lazy loaded individual rail: loads strictly on demand near viewport, reuses cache, pauses when hidden/inactive
interface LazyRailProps {
  title: string;
  railKey: string;
  isTop10?: boolean;
  isFirstRow?: boolean;
  eager?: boolean;
  loadItems: () => Promise<any[]>;
  initialItems?: any[];
}

const LazyRail = React.memo(function LazyRail({
  title,
  railKey,
  isTop10 = false,
  isFirstRow = false,
  eager = false,
  loadItems,
  initialItems,
}: LazyRailProps) {
  const { isActive: isHomeActive, initialDataReady } = useContext(HomeActiveContext);

  const [items, setItems] = useState<any[] | null>(() => {
    if (initialItems && initialItems.length > 0) {
      setCachedRail(railKey, initialItems);
      return initialItems;
    }
    return getCachedRail(railKey);
  });

  const [isNearViewport, setIsNearViewport] = useState<boolean>(eager);
  const containerRef = useRef<HTMLDivElement>(null);
  const isFetchingRef = useRef(false);
  const isMountedRef = useRef(true);
  const pendingLoadWhenVisibleRef = useRef(false);
  const loadItemsRef = useRef(loadItems);
  loadItemsRef.current = loadItems;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (initialItems && initialItems.length > 0) {
      setCachedRail(railKey, initialItems);
      setItems((prev) => (prev === initialItems ? prev : initialItems));
    }
  }, [initialItems, railKey]);

  const triggerLoad = useCallback(() => {
    const cached = getCachedRail(railKey);
    if (cached && cached.length > 0) {
      setItems((prev) => (prev === cached ? prev : cached));
      return;
    }
    if (!isHomeActive || !initialDataReady || isDocumentHidden()) {
      pendingLoadWhenVisibleRef.current = true;
      return;
    }
    if (isFetchingRef.current) return;
    isFetchingRef.current = true;
    pendingLoadWhenVisibleRef.current = false;

    loadRailOnDemand(railKey, () => loadItemsRef.current()).then((res) => {
      if (isMountedRef.current) {
        setItems(res);
      }
      isFetchingRef.current = false;
    });
  }, [railKey, isHomeActive, initialDataReady]);

  // Resume deferred rail load when tab becomes active, initial data becomes ready, or document becomes visible again
  useEffect(() => {
    if (!isHomeActive || !initialDataReady) return;

    if (pendingLoadWhenVisibleRef.current && !isDocumentHidden()) {
      triggerLoad();
    }

    const handleVisibilityChange = () => {
      if (!isDocumentHidden() && pendingLoadWhenVisibleRef.current) {
        triggerLoad();
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
      return () => {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      };
    }
  }, [isHomeActive, initialDataReady, triggerLoad]);

  useEffect(() => {
    const hasItems = Boolean(items && items.length > 0);
    if (isNearViewport && hasItems) return;

    const cached = getCachedRail(railKey);
    if (isNearViewport && cached && cached.length > 0) {
      setItems((prev) => (prev === cached ? prev : cached));
      return;
    }

    if (
      !shouldActivateLazyRailObserver({
        isHomeActive,
        initialDataReady,
        hasItems,
      })
    ) {
      return;
    }

    const node = containerRef.current;
    if (!node) {
      if (isNearViewport) triggerLoad();
      return;
    }

    const rootMargin = getRailPreloadRootMargin();
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setIsNearViewport(true);
          if (isDocumentHidden()) {
            pendingLoadWhenVisibleRef.current = true;
          } else {
            triggerLoad();
          }
          observer.disconnect();
        }
      },
      { rootMargin }
    );

    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, [railKey, triggerLoad, items, isNearViewport, isHomeActive, initialDataReady]);

  if (!isNearViewport) {
    return <div ref={containerRef} className="w-full min-h-[250px]" aria-hidden="true" />;
  }

  if (items && items.length > 0) {
    return <Row title={title} items={items} isTop10={isTop10} isFirstRow={isFirstRow} />;
  }

  // Loading skeleton placeholder:
  // Trending Now has portrait posters -> use the portrait SkeletonRow from MiyoroSkeletons
  // Other rails have landscape cards -> mirror exact responsive column count (4 on >=1280px, 3 on 1024-1279, 2 on 768-1023)
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
  const skeletonMetrics = computeLandscapeRowMetrics(estimateAvailableRowWidth(vw), vw);
  const skeletonCols = skeletonMetrics.columns;
  const skeletonCardWidth =
    skeletonCols > 0
      ? `calc((100% - ${(skeletonCols - 1) * skeletonMetrics.gap}px) / ${skeletonCols})`
      : skeletonMetrics.cardWidth;

  return (
    <div ref={containerRef} className="pl-6 md:pl-12 pr-6 md:pr-12">
      {isTop10 ? (
        <LandscapeSkeletonSection>
          <SkeletonRow count={6} cardWidth={175} />
        </LandscapeSkeletonSection>
      ) : (
        <LandscapeSkeletonSection>
          <LandscapeSkeletonRow
            count={skeletonCols || 4}
            cardWidth={skeletonCardWidth}
            gap={skeletonMetrics.gap}
          />
        </LandscapeSkeletonSection>
      )}
    </div>
  );
});

let hasShownHomeReveal = false;

export const isHomeRevealShown = () => hasShownHomeReveal;

export const markHomeRevealShown = () => {
  hasShownHomeReveal = true;
};

interface HomeProps {
  typeFilter?: 'shows' | 'movies' | 'anime' | 'sports' | 'sparks' | 'categories';
  isActive?: boolean;
  onSplashFinish?: () => void;
}

export default function Home({ typeFilter, isActive = true, onSplashFinish }: HomeProps = {}) {
  const activeTab = normalizeHomeTab(typeFilter);
  const cachedTabData = getCachedTabInitialData(activeTab);

  // Only ever show LogoReveal on initial cold landing directly on /home if never seen in session
  const isHomeVisit = isActive && (!typeFilter || window.location.pathname === '/home');
  const shouldReveal = isHomeVisit && !hasShownHomeReveal;

  const [showOverlay, setShowOverlay] = useState(shouldReveal);
  const [overlayFading, setOverlayFading] = useState(false);
  const [revealRound, setRevealRound] = useState(0);

  const [homeReady, setHomeReady] = useState(Boolean(cachedTabData));
  const homeReadyRef = useRef(Boolean(cachedTabData));
  const [loadError, setLoadError] = useState(false);
  const [isRetrying, setIsRetrying] = useState(false);

  const [initialData, setInitialData] = useState<TabInitialData>(
    cachedTabData || {
      tab: activeTab,
      heroItems: [],
      trending: [],
      top10: [],
      topRated: [],
    }
  );

  const handleRevealDone = () => {
    if (homeReadyRef.current) {
      markHomeRevealShown();
      onSplashFinish?.();
      setOverlayFading(true);
      setTimeout(() => {
        setShowOverlay(false);
      }, 250);
    } else {
      setRevealRound((r) => r + 1);
    }
  };

  useEffect(() => {
    if (!showOverlay) return;

    const safetyTimer = setTimeout(() => {
      markHomeRevealShown();
      onSplashFinish?.();
      setShowOverlay(false);
      if (!homeReadyRef.current) {
        setLoadError(true);
      }
    }, 3000);

    return () => clearTimeout(safetyTimer);
  }, [showOverlay, onSplashFinish]);

  // Subscribe to progressive Hero Slide 0 enrichment and independent early feed updates for the active tab
  useEffect(() => {
    return subscribeTabUpdates(activeTab, (updated) => {
      setInitialData((prev) => ({
        ...prev,
        ...updated,
        heroItems: updated.heroItems.length > 0 ? updated.heroItems : prev.heroItems,
      }));
    });
  }, [activeTab]);

  const loadInitial = useCallback(() => {
    if (!isActive) return;

    const cached = getCachedTabInitialData(activeTab);
    if (cached) {
      setInitialData(cached);
      setLoadError(false);
      homeReadyRef.current = true;
      setHomeReady(true);
      // Ensure Slide 0 enrichment runs once if this tab was previously hover-warmed without enrichment
      void loadTabInitialData(activeTab, { enrichActiveHero: true });
      return;
    }

    let cancelled = false;
    loadTabInitialData(activeTab)
      .then((loaded) => {
        if (cancelled) return;
        if (loaded) {
          setInitialData(loaded);
          setLoadError(false);
        } else {
          setLoadError(true);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        console.error(`Failed to load initial data for tab "${activeTab}":`, err);
        setLoadError(true);
      })
      .finally(() => {
        if (cancelled) return;
        homeReadyRef.current = true;
        setHomeReady(true);
      });

    return () => {
      cancelled = true;
    };
  }, [activeTab, isActive]);

  useEffect(() => {
    return loadInitial();
  }, [loadInitial]);

  const handleRetry = () => {
    setIsRetrying(true);
    setLoadError(false);
    loadTabInitialData(activeTab)
      .then((loaded) => {
        if (loaded) {
          setInitialData(loaded);
          setLoadError(false);
        } else {
          setLoadError(true);
        }
      })
      .catch(() => {
        setLoadError(true);
      })
      .finally(() => {
        setIsRetrying(false);
        homeReadyRef.current = true;
        setHomeReady(true);
      });
  };

  const heroItems = useMemo(() => {
    return initialData?.heroItems || [];
  }, [initialData]);

  // Keep Row 2 ("Suggested For You") initialItems reference stable across Hero enrichment & unrelated Home rerenders
  const suggestedTrendingItems = useMemo(() => {
    return initialData.trending && initialData.trending.length > 0
      ? initialData.trending.slice(4)
      : undefined;
  }, [initialData.trending]);

  const homeContextValue = useMemo<HomeRuntimeContextValue>(
    () => ({ isActive, initialDataReady: homeReady }),
    [isActive, homeReady]
  );

  return (
    <HomeActiveContext.Provider value={homeContextValue}>
      <div className={`min-h-screen bg-transparent pb-20 font-sans w-full ${isActive ? 'block' : 'hidden'}`}>
      {/* 1. Full-screen LogoReveal Overlay on /home */}
      {isActive && showOverlay && (
        <div 
          className={`fixed inset-0 z-[9999] bg-black text-white flex items-center justify-center transition-opacity duration-300 ease-out pointer-events-auto ${
            overlayFading ? 'opacity-0 pointer-events-none' : 'opacity-100'
          }`}
          aria-hidden={overlayFading}
        >
          <LogoReveal key={revealRound} size={160} onDone={handleRevealDone} />
        </div>
      )}

      {/* Error State with Retry Button */}
      {homeReady && loadError && (
        <div className="py-20 px-4 flex flex-col items-center">
          <EmptyState
            variant="error"
            action={
              <LoadingButton
                loading={isRetrying}
                onClick={handleRetry}
                className="px-6 py-2.5 rounded-full bg-white text-black font-bold hover:bg-white/90 transition-all text-sm cursor-pointer shadow-lg"
              >
                Try again
              </LoadingButton>
            }
          />
        </div>
      )}

      {/* Main Home Content */}
      {(!loadError) && (
        <>
          {/* Hero Billboard: Show <HeroSkeleton /> while the hero banner is loading */}
          {(!heroItems || heroItems.length === 0) ? (
            <section className="w-full px-4 sm:px-8 lg:px-[56px] pt-4 sm:pt-6 md:pt-[28px] select-none">
              <HeroSkeleton height="70vh" />
            </section>
          ) : (
            <Hero items={heroItems} isActive={isActive} />
          )}

          {/* Content Feed with Continuous, Spaced Categories */}
          <div className="relative z-20 flex flex-col gap-4 pt-8 md:pt-10">
            {typeFilter === 'shows' && (
              <>
                <LazyRail
                  title="Trending Now in TV"
                  railKey="shows_top10"
                  isTop10={true}
                  isFirstRow={true}
                  eager={true}
                  initialItems={initialData.shows_top10}
                  loadItems={async () => {
                    const t = await safeFetch(fetchTop10);
                    return (t.results || []).filter((i: any) => {
                      const title = i.title || i.name || '';
                      return title !== 'Tagesschau' && title !== 'Paradise Hotel';
                    }).slice(0, 10);
                  }}
                />
                <LazyRail
                  title="Suggested TV Series"
                  railKey="shows_suggested"
                  eager={true}
                  initialItems={initialData.shows_suggested}
                  loadItems={async () => {
                    const t = await safeFetch(fetchTrending);
                    return dedupeItems((t.results || []).filter((i: any) => i.media_type === 'tv' || i.first_air_date));
                  }}
                />
                <LazyRail
                  title="Masterpiece Series & Hall of Fame"
                  railKey="shows_top_rated"
                  initialItems={initialData.shows_top_rated}
                  loadItems={async () => {
                    const t = await safeFetch(fetchTopRatedTV);
                    return dedupeItems(t.results || []);
                  }}
                />
                <PlatformRow />
                <LazyRail
                  title="Bingeable Drama Series"
                  railKey="shows_drama"
                  loadItems={async () => {
                    const t = await getTmdbTVGenre(18);
                    return dedupeItems(t.results || []);
                  }}
                />
                <LazyRail
                  title="Crime, Heists & Underworld"
                  railKey="shows_crime"
                  loadItems={async () => {
                    const t = await getTmdbTVGenre(80);
                    return dedupeItems(t.results || []);
                  }}
                />
                <LazyRail
                  title="Sci-Fi & Fantasy Series"
                  railKey="shows_scifi"
                  loadItems={async () => {
                    const t = await getTmdbTVGenre(10765);
                    return dedupeItems(t.results || []);
                  }}
                />
                <LazyRail
                  title="Action & Adventure Series"
                  railKey="shows_action"
                  loadItems={async () => {
                    const t = await getTmdbTVGenre(10759);
                    return dedupeItems(t.results || []);
                  }}
                />
                <LazyRail
                  title="Sitcoms & Comfort Comedy"
                  railKey="shows_comedy"
                  loadItems={async () => {
                    const t = await getTmdbTVGenre(35);
                    return dedupeItems(t.results || []);
                  }}
                />
                <LazyRail
                  title="Mystery & Mind Games"
                  railKey="shows_mystery"
                  loadItems={async () => {
                    const t = await getTmdbTVGenre(9648);
                    return dedupeItems(t.results || []);
                  }}
                />
                <LazyRail
                  title="Docuseries & Real Stories"
                  railKey="shows_documentary"
                  loadItems={async () => {
                    const t = await getTmdbTVGenre(99);
                    return dedupeItems(t.results || []);
                  }}
                />
                <LazyRail
                  title="Animated TV & Family Classics"
                  railKey="shows_animation"
                  loadItems={async () => {
                    const t = await getTmdbTVGenre(16);
                    return dedupeItems(t.results || []);
                  }}
                />
              </>
            )}

            {typeFilter === 'movies' && (
              <>
                <LazyRail
                  title="Trending Now in Movies"
                  railKey="movies_top10"
                  isTop10={true}
                  isFirstRow={true}
                  eager={true}
                  initialItems={initialData.movies_top10}
                  loadItems={async () => {
                    const t = await safeFetch(fetchMovieTop10);
                    return dedupeItems(t.results || []).slice(0, 10);
                  }}
                />
                <LazyRail
                  title="Suggested Movies For You"
                  railKey="movies_suggested"
                  eager={true}
                  initialItems={initialData.movies_suggested}
                  loadItems={async () => {
                    const t = await safeFetch(fetchTrending);
                    return dedupeItems((t.results || []).filter((i: any) => i.media_type === 'movie' || i.release_date));
                  }}
                />
                <LazyRail
                  title="Cinema Masterpieces & Hall of Fame"
                  railKey="movies_top_rated"
                  initialItems={initialData.movies_top_rated}
                  loadItems={async () => {
                    const t = await safeFetch(fetchAllTimeFavorites);
                    return dedupeItems(t.results || []);
                  }}
                />
                <PlatformRow />
                <LazyRail
                  title="Blockbuster Action & Combat"
                  railKey="movies_action"
                  loadItems={async () => {
                    const t = await getTmdbGenre(28);
                    return dedupeItems(t.results || []);
                  }}
                />
                <LazyRail
                  title="Grand Adventures & Quests"
                  railKey="movies_adventure"
                  loadItems={async () => {
                    const t = await getTmdbGenre(12);
                    return dedupeItems(t.results || []);
                  }}
                />
                <LazyRail
                  title="Sci-Fi & Cyber Visions"
                  railKey="movies_scifi"
                  loadItems={async () => {
                    const t = await getTmdbGenre(878);
                    return dedupeItems(t.results || []);
                  }}
                />
                <LazyRail
                  title="Mind-Bending & Psychological Thrillers"
                  railKey="movies_thriller"
                  loadItems={async () => {
                    const t = await getTmdbGenre(53);
                    return dedupeItems(t.results || []);
                  }}
                />
                <LazyRail
                  title="Horror & Dark Nightmares"
                  railKey="movies_horror"
                  loadItems={async () => {
                    const t = await getTmdbGenre(27);
                    return dedupeItems(t.results || []);
                  }}
                />
                <LazyRail
                  title="Crime, Heists & Mobsters"
                  railKey="movies_crime"
                  loadItems={async () => {
                    const t = await getTmdbGenre(80);
                    return dedupeItems(t.results || []);
                  }}
                />
                <LazyRail
                  title="Comedies & Laughs"
                  railKey="movies_comedy"
                  loadItems={async () => {
                    const t = await getTmdbGenre(35);
                    return dedupeItems(t.results || []);
                  }}
                />
                <LazyRail
                  title="Romance & Heartstrings"
                  railKey="movies_romance"
                  loadItems={async () => {
                    const t = await getTmdbGenre(10749);
                    return dedupeItems(t.results || []);
                  }}
                />
                <LazyRail
                  title="Gripping Dramas & Deep Stories"
                  railKey="movies_drama"
                  loadItems={async () => {
                    const t = await getTmdbGenre(18);
                    return dedupeItems(t.results || []);
                  }}
                />
                <LazyRail
                  title="Epic Fantasy & Mythic Quests"
                  railKey="movies_fantasy"
                  loadItems={async () => {
                    const t = await getTmdbGenre(14);
                    return dedupeItems(t.results || []);
                  }}
                />
                <LazyRail
                  title="Family & Heartfelt Animation"
                  railKey="movies_family"
                  loadItems={async () => {
                    const t = await getTmdbGenre(10751);
                    return dedupeItems(t.results || []);
                  }}
                />
                <LazyRail
                  title="Real Stories & Documentaries"
                  railKey="movies_documentary"
                  loadItems={async () => {
                    const t = await getTmdbGenre(99);
                    return dedupeItems(t.results || []);
                  }}
                />
              </>
            )}

            {typeFilter === 'anime' && (
              <>
                <LazyRail
                  title="Top 10 Trending Anime"
                  railKey="anime_top10"
                  isTop10={true}
                  isFirstRow={true}
                  eager={true}
                  initialItems={initialData.anime_top10}
                  loadItems={async () => {
                    const a = await safeFetch(() => fetchTrendingAnime(15, true));
                    return dedupeItems(a.results || []).slice(0, 10);
                  }}
                />
                <LazyRail
                  title="Suggested Anime For You"
                  railKey="anime_suggested"
                  eager={true}
                  initialItems={initialData.anime_suggested}
                  loadItems={async () => {
                    const a = await safeFetch(() => fetchTopRatedAnime(35, true));
                    return dedupeItems(a.results || []).slice(0, 30);
                  }}
                />
                <LazyRail
                  title="Anime Masterpieces & Hall of Fame"
                  railKey="anime_top_rated"
                  initialItems={initialData.anime_top_rated}
                  loadItems={async () => {
                    const [top10Res, topRatedRes] = await Promise.all([
                      safeFetch(() => fetchTrendingAnime(15, true)),
                      safeFetch(() => fetchTopRatedAnime(35, true))
                    ]);
                    const top10List = dedupeItems(top10Res.results || []).slice(0, 10);
                    const top10Ids = new Set(top10List.map((i: any) => i.id));
                    const allTopRated = dedupeItems(topRatedRes.results || []);
                    const afterTop10 = allTopRated.slice(10).filter((i: any) => !top10Ids.has(i.id));
                    return afterTop10.length > 0 ? afterTop10 : allTopRated.filter((i: any) => !top10Ids.has(i.id));
                  }}
                />
                <LazyRail
                  title="Shonen & High-Octane Action"
                  railKey="anime_action"
                  loadItems={async () => {
                    const a = await getAnilistGenre('Action');
                    return dedupeItems(a.results || []);
                  }}
                />
                <LazyRail
                  title="Isekai & Alternate Worlds"
                  railKey="anime_isekai"
                  loadItems={async () => {
                    const a = await getAnilistTag('Isekai');
                    return dedupeItems(a.results || []);
                  }}
                />
                <LazyRail
                  title="Supernatural & Dark Fantasy"
                  railKey="anime_supernatural"
                  loadItems={async () => {
                    const a = await getAnilistGenre('Supernatural');
                    return dedupeItems(a.results || []);
                  }}
                />
                <LazyRail
                  title="Mind-Bending & Psychological Thrillers"
                  railKey="anime_psychological"
                  loadItems={async () => {
                    const a = await getAnilistGenre('Psychological');
                    return dedupeItems(a.results || []);
                  }}
                />
                <LazyRail
                  title="Mecha, Tech & Cyberpunk"
                  railKey="anime_mecha"
                  loadItems={async () => {
                    const a = await getAnilistGenre('Mecha');
                    return dedupeItems(a.results || []);
                  }}
                />
                <LazyRail
                  title="Warm & Cozy: Slice of Life"
                  railKey="anime_slice_of_life"
                  loadItems={async () => {
                    const a = await getAnilistGenre('Slice of Life');
                    return dedupeItems(a.results || []);
                  }}
                />
                <LazyRail
                  title="Romance & Heartstrings"
                  railKey="anime_romance"
                  loadItems={async () => {
                    const a = await getAnilistGenre('Romance');
                    return dedupeItems(a.results || []);
                  }}
                />
                <LazyRail
                  title="High School & Campus Life"
                  railKey="anime_school"
                  loadItems={async () => {
                    const a = await getAnilistTag('School');
                    return dedupeItems(a.results || []);
                  }}
                />
                <LazyRail
                  title="Sports & Fierce Rivalries"
                  railKey="anime_sports"
                  loadItems={async () => {
                    const a = await getAnilistGenre('Sports');
                    return dedupeItems(a.results || []);
                  }}
                />
                <LazyRail
                  title="Horror & Macabre Nightmares"
                  railKey="anime_horror"
                  loadItems={async () => {
                    const a = await getAnilistGenre('Horror');
                    return dedupeItems(a.results || []);
                  }}
                />
                <LazyRail
                  title="Grand Adventure & Quests"
                  railKey="anime_adventure"
                  loadItems={async () => {
                    const a = await getAnilistGenre('Adventure');
                    return dedupeItems(a.results || []);
                  }}
                />
                <LazyRail
                  title="Pure Comedy & Laughs"
                  railKey="anime_comedy"
                  loadItems={async () => {
                    const a = await getAnilistGenre('Comedy');
                    return dedupeItems(a.results || []);
                  }}
                />
              </>
            )}

            {(!typeFilter || (typeFilter !== 'shows' && typeFilter !== 'movies' && typeFilter !== 'anime')) && (
              <>
                {/* Ranked Spotlight: Trending Now (Portrait posters -> uses portrait skeleton loader) */}
                <LazyRail
                  title="Trending Now"
                  railKey="top10"
                  isTop10={true}
                  isFirstRow={true}
                  eager={true}
                  initialItems={initialData.top10}
                  loadItems={async () => {
                    const [t, a] = await Promise.all([safeFetch(fetchTop10), safeFetch(() => fetchTrendingAnime(15, true))]);
                    const filtered = (t.results || []).filter((item: any) => {
                      const title = item.title || item.name || '';
                      return title !== 'Tagesschau' && title !== 'Paradise Hotel';
                    });
                    return mix(filtered, a.results || []).slice(0, 10);
                  }}
                />

                {/* Curated Recommendations */}
                <LazyRail
                  title="Suggested For You"
                  railKey="trending"
                  eager={true}
                  initialItems={suggestedTrendingItems}
                  loadItems={async () => {
                    const t = await safeFetch(fetchTrending);
                    return dedupeItems(t.results || []).slice(4);
                  }}
                />

                {/* All-Time Critically Acclaimed */}
                <LazyRail
                  title="Masterpieces & Hall of Fame"
                  railKey="topRated"
                  initialItems={initialData.topRated}
                  loadItems={async () => {
                    const [t, a] = await Promise.all([safeFetch(fetchAllTimeFavorites), safeFetch(() => fetchTopRatedAnime(15, true))]);
                    return mix(t.results, a.results);
                  }}
                />

                {/* Streaming Providers */}
                <PlatformRow />

                {/* High Energy & Combat */}
                <LazyRail
                  title="Action & Adventure"
                  railKey="action"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(28), getAnilistGenre('Action')]);
                    return mix(t.results, a.results);
                  }}
                />
                <LazyRail
                  title="Martial Arts & Hand-to-Hand Combat"
                  railKey="martialArts"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(28), getAnilistTag('Martial Arts')]);
                    return mix(t.results?.slice(8), a.results);
                  }}
                />
                <LazyRail
                  title="Grand Adventures & Quests"
                  railKey="adventure"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(12), getAnilistGenre('Adventure')]);
                    return mix(t.results, a.results);
                  }}
                />
                <LazyRail
                  title="High-Octane Sports & Rivalries"
                  railKey="sports"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(28), getAnilistGenre('Sports')]);
                    return mix(t.results?.slice(8), a.results);
                  }}
                />
                <LazyRail
                  title="Mecha, Tech & Future Warfare"
                  railKey="mecha"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(878), getAnilistGenre('Mecha')]);
                    return mix(t.results?.slice(8), a.results);
                  }}
                />

                {/* Supernatural, Fantasy & Sci-Fi */}
                <LazyRail
                  title="Supernatural & Dark Fantasy"
                  railKey="supernatural"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(14), getAnilistGenre('Supernatural')]);
                    return mix(t.results?.slice(6), a.results);
                  }}
                />
                <LazyRail
                  title="Isekai & Alternate Realities"
                  railKey="isekai"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(12), getAnilistTag('Isekai')]);
                    return mix(t.results?.slice(6), a.results);
                  }}
                />
                <LazyRail
                  title="Sci-Fi & Cyber Realms"
                  railKey="scifi"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(878), getAnilistGenre('Sci-Fi')]);
                    return mix(t.results, a.results);
                  }}
                />
                <LazyRail
                  title="Cyberpunk & Dystopian Visions"
                  railKey="cyberpunk"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(878), getAnilistTag('Cyberpunk')]);
                    return mix(t.results?.slice(6), a.results);
                  }}
                />
                <LazyRail
                  title="Epic Fantasy & Mythic Worlds"
                  railKey="fantasy"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(14), getAnilistGenre('Fantasy')]);
                    return mix(t.results, a.results);
                  }}
                />

                {/* Survival, Thrillers & Suspense */}
                <LazyRail
                  title="Survival Games & Apocalyptic Worlds"
                  railKey="survival"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(53), getAnilistTag('Survival')]);
                    return mix(t.results?.slice(6), a.results);
                  }}
                />
                <LazyRail
                  title="Horror & Dark Nightmares"
                  railKey="horror"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(27), getAnilistGenre('Horror')]);
                    return mix(t.results, a.results);
                  }}
                />
                <LazyRail
                  title="Mind-Bending & Psychological Thrillers"
                  railKey="thriller"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(53), getAnilistGenre('Psychological')]);
                    return mix(t.results, a.results);
                  }}
                />
                <LazyRail
                  title="Mystery & Whodunits"
                  railKey="mystery"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(9648), getAnilistGenre('Mystery')]);
                    return mix(t.results, a.results);
                  }}
                />
                <LazyRail
                  title="Espionage, War & Tactical Battles"
                  railKey="military"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(10752), getAnilistTag('Military')]);
                    return mix(t.results, a.results);
                  }}
                />
                <LazyRail
                  title="Crime, Heists & Underworld"
                  railKey="crime"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(80), getAnilistGenre('Mystery')]);
                    return mix(t.results, a.results?.slice(6));
                  }}
                />

                {/* Comedy, Campus & Comfort */}
                <LazyRail
                  title="Comedies & Laughs"
                  railKey="comedy"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(35), getAnilistGenre('Comedy')]);
                    return mix(t.results, a.results);
                  }}
                />
                <LazyRail
                  title="Campus Life & High School Dramas"
                  railKey="teen"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(35), getAnilistTag('School')]);
                    return mix(t.results?.slice(6), a.results);
                  }}
                />
                <LazyRail
                  title="Sitcoms & Bingeable Comfort"
                  railKey="sitcom"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbTVGenre(35), getAnilistGenre('Comedy')]);
                    return mix(t.results, a.results?.slice(6));
                  }}
                />
                <LazyRail
                  title="Warm & Cozy: Slice of Life"
                  railKey="sliceOfLife"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(10751), getAnilistGenre('Slice of Life')]);
                    return mix(t.results, a.results);
                  }}
                />
                <LazyRail
                  title="Family & Heartfelt Animation"
                  railKey="family"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(10751), getAnilistGenre('Adventure')]);
                    return mix(t.results, a.results?.slice(6));
                  }}
                />

                {/* Romance, Drama, Docs & Music */}
                <LazyRail
                  title="Romance & Heartstrings"
                  railKey="romance"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(10749), getAnilistGenre('Romance')]);
                    return mix(t.results, a.results);
                  }}
                />
                <LazyRail
                  title="Gripping Drama & Emotional Tales"
                  railKey="drama"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(18), getAnilistGenre('Drama')]);
                    return mix(t.results, a.results);
                  }}
                />
                <LazyRail
                  title="Real Stories & Documentaries"
                  railKey="documentary"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(99), getAnilistGenre('Drama')]);
                    return mix(t.results, a.results?.slice(6));
                  }}
                />
                <LazyRail
                  title="Musical & Rhythmic Spotlight"
                  railKey="music"
                  loadItems={async () => {
                    const [t, a] = await Promise.all([getTmdbGenre(10402), getAnilistGenre('Music')]);
                    return mix(t.results, a.results);
                  }}
                />
              </>
            )}
          </div>
        </>
      )}
      </div>
    </HomeActiveContext.Provider>
  );
}
