import {
  fetchTrendingAnime,
  fetchNewlyAddedAnime,
  fetchAnimeByGenre,
  fetchAnimeByTag,
  fetchTopRatedAnime,
  enrichAnimeArtwork,
} from '../api/anilist';
import {
  fetchTrending,
  fetchTop10,
  fetchMovieTop10,
  fetchDetails,
  fetchByGenre,
  fetchTVByGenre,
  resolveLogo,
} from '../api/tmdb';
import { dedupeItems } from './dedupe';
import { RequestPriority } from './networkPriority';
import { isAnimeItem, sanitizeAnimeArtworkFields } from './artwork';

export type HomeTab = 'home' | 'shows' | 'movies' | 'anime';

export interface TabInitialData {
  tab: HomeTab;
  heroItems: any[];
  top10?: any[];
  trending?: any[];
  topRated?: any[];
  shows_top10?: any[];
  shows_suggested?: any[];
  shows_top_rated?: any[];
  movies_top10?: any[];
  movies_suggested?: any[];
  movies_top_rated?: any[];
  anime_top10?: any[];
  anime_suggested?: any[];
  anime_top_rated?: any[];
}

const tabDataCache: Partial<Record<HomeTab, TabInitialData>> = {};
const tabInFlightPromises: Partial<Record<HomeTab, Promise<TabInitialData | null>>> = {};
const heroEnrichedTabs = new Set<HomeTab>();
const heroEnrichmentInFlight = new Set<HomeTab>();
const tabUpdateListeners: Record<HomeTab, Set<(data: TabInitialData) => void>> = {
  home: new Set(),
  shows: new Set(),
  movies: new Set(),
  anime: new Set(),
};

const railCache: Record<string, any[]> = {};
const railPromises: Record<string, Promise<any[]>> = {};
const tmdbGenreCache: Record<number, Promise<any>> = {};
const tmdbTVGenreCache: Record<number, Promise<any>> = {};
const anilistGenreCache: Record<string, Promise<any>> = {};
const anilistTagCache: Record<string, Promise<any>> = {};

export const normalizeHomeTab = (typeFilter?: string): HomeTab => {
  if (typeFilter === 'shows' || typeFilter === 'movies' || typeFilter === 'anime') {
    return typeFilter;
  }
  return 'home';
};

export const safeFetch = async (promiseFn: () => Promise<any>) => {
  try {
    return await promiseFn();
  } catch (e) {
    console.error('Safe fetch failed:', e);
    return { results: [] };
  }
};

function getOrFetchCachedFeed<K extends string | number>(
  cache: Record<K, Promise<any>>,
  key: K,
  fetcher: () => Promise<any>
): Promise<any> {
  const existing = cache[key];
  if (existing) {
    return existing;
  }

  const requestPromise = safeFetch(fetcher)
    .then((res) => {
      // Do not permanently cache empty fallback payloads produced by transient network/server errors
      if (!res || !Array.isArray(res.results) || res.results.length === 0) {
        if (cache[key] === requestPromise) {
          delete cache[key];
        }
      }
      return res;
    })
    .catch(() => {
      if (cache[key] === requestPromise) {
        delete cache[key];
      }
      return { results: [] };
    });

  cache[key] = requestPromise;
  return requestPromise;
}

export const getTmdbGenre = (genreId: number) =>
  getOrFetchCachedFeed(tmdbGenreCache, genreId, () => fetchByGenre(genreId));

export const getTmdbTVGenre = (genreId: number) =>
  getOrFetchCachedFeed(tmdbTVGenreCache, genreId, () => fetchTVByGenre(genreId));

export const getAnilistGenre = (genre: string) =>
  // Stage 1: Do not eagerly enrich all offscreen anime items with TMDB images during catalog load
  getOrFetchCachedFeed(anilistGenreCache, genre, () => fetchAnimeByGenre(genre, 15, true));

export const getAnilistTag = (tag: string) =>
  // Stage 1: Do not eagerly enrich all offscreen anime items with TMDB images during catalog load
  getOrFetchCachedFeed(anilistTagCache, tag, () => fetchAnimeByTag(tag, 15, true));

export const mix = (tmdb: any[], anilist: any[]) => {
  const merged: any[] = [];
  const cleanTmdb = dedupeItems(tmdb || []);
  const cleanAnilist = dedupeItems(anilist || []);
  const max = Math.max(cleanTmdb.length, cleanAnilist.length);
  for (let i = 0; i < max; i++) {
    if (cleanTmdb[i]) merged.push(cleanTmdb[i]);
    if (cleanAnilist[i]) merged.push(cleanAnilist[i]);
  }
  return dedupeItems(merged);
};

export const getCachedRail = (railKey: string): any[] | null => {
  return railCache[railKey] || null;
};

export const setCachedRail = (railKey: string, items: any[]): void => {
  if (Array.isArray(items) && items.length > 0) {
    railCache[railKey] = items;
  }
};

export const loadRailOnDemand = (
  railKey: string,
  loader: () => Promise<any[]>
): Promise<any[]> => {
  if (railCache[railKey] && railCache[railKey].length > 0) {
    return Promise.resolve(railCache[railKey]);
  }

  if (railPromises[railKey]) {
    return railPromises[railKey];
  }

  const promise = loader()
    .then((res) => {
      const normalized = Array.isArray(res) ? res : [];
      if (normalized.length > 0) {
        railCache[railKey] = normalized;
      }
      return normalized;
    })
    .catch((err) => {
      console.error(`Failed loading rail ${railKey}:`, err);
      return [];
    })
    .finally(() => {
      delete railPromises[railKey];
    });

  railPromises[railKey] = promise;
  return promise;
};

export const getCachedTabInitialData = (tab: HomeTab = 'home'): TabInitialData | null => {
  return tabDataCache[tab] || null;
};

export const subscribeTabUpdates = (
  tab: HomeTab,
  listener: (data: TabInitialData) => void
): (() => void) => {
  tabUpdateListeners[tab].add(listener);
  return () => {
    tabUpdateListeners[tab].delete(listener);
  };
};

const notifyTabSubscribers = (tab: HomeTab, data: TabInitialData) => {
  tabUpdateListeners[tab].forEach((listener) => {
    try {
      listener(data);
    } catch {
      // ignore subscriber errors
    }
  });
};

const NON_EMPTY_STRING_FIELDS = new Set([
  'backdrop_path',
  'poster_path',
  'overview',
  'description',
  'title',
  'name',
  'original_title',
  'original_name',
  'logo_path',
  'release_date',
  'first_air_date',
  'trailer',
]);

/**
 * Safely merges detailed provider metadata onto a base hero item without letting
 * null, undefined, or empty fields erase valid existing artwork or text.
 */
export const mergeHeroEnrichedItem = (
  baseItem: any,
  detailed: any,
  mediaType?: string
): any => {
  if (!baseItem) return detailed;
  if (!detailed || typeof detailed !== 'object') {
    return mediaType ? { ...baseItem, media_type: mediaType } : baseItem;
  }

  const merged: Record<string, any> = { ...baseItem };

  for (const [key, value] of Object.entries(detailed)) {
    if (value === undefined || value === null) {
      continue;
    }

    if (NON_EMPTY_STRING_FIELDS.has(key)) {
      if (typeof value === 'string' && value.trim().length > 0) {
        merged[key] = value;
      }
      continue;
    }

    if (Array.isArray(value)) {
      if (value.length > 0 || !Array.isArray(baseItem[key]) || baseItem[key].length === 0) {
        merged[key] = value;
      }
      continue;
    }

    merged[key] = value;
  }

  if (mediaType) {
    merged.media_type = mediaType;
  }

  if (isAnimeItem(baseItem, mediaType) || isAnimeItem(merged, mediaType)) {
    return sanitizeAnimeArtworkFields(merged, baseItem);
  }

  return merged;
};

/**
 * Enriches a single hero slide non-blockingly at HERO priority.
 * Never delays initial Hero visibility; updates the tab cache progressively once resolved.
 */
export const enrichHeroSlideItem = async (item: any): Promise<any> => {
  if (!item || !item.id) return item;

  if (item.source === 'anilist') {
    try {
      const enriched = await enrichAnimeArtwork(item, { priority: RequestPriority.HERO });
      const hasTmdbMatch = Boolean(
        enriched.tmdb_id ||
          enriched.fribb_mapping?.tmdbTvId ||
          enriched.fribb_mapping?.tmdbMovieId
      );
      if (!enriched.logo_path && hasTmdbMatch) {
        const logo = await resolveLogo(enriched, { priority: RequestPriority.HERO });
        if (logo) {
          return mergeHeroEnrichedItem(item, { ...enriched, logo_path: logo });
        }
      }
      return mergeHeroEnrichedItem(item, enriched);
    } catch {
      return item;
    }
  }

  try {
    const mediaType = item.media_type === 'tv' || item.first_air_date ? 'tv' : 'movie';
    const detailed = await fetchDetails(item.id, mediaType);
    return detailed ? mergeHeroEnrichedItem(item, detailed, mediaType) : item;
  } catch {
    return item;
  }
};

const scheduleActiveHeroEnrichment = (tab: HomeTab, initialData: TabInitialData): void => {
  if (heroEnrichedTabs.has(tab) || heroEnrichmentInFlight.has(tab)) return;
  const activeHero = initialData.heroItems[0];
  if (!activeHero) return;

  heroEnrichmentInFlight.add(tab);
  void enrichHeroSlideItem(activeHero)
    .then((enriched) => {
      const current = tabDataCache[tab];
      if (!current || !enriched || current.heroItems[0]?.id !== activeHero.id) return;

      // If an AniList Slide 0 failed enrichment transiently (tmdb_enriched=false), leave retryable
      if (activeHero.source === 'anilist' && !enriched.tmdb_enriched) {
        return;
      }

      heroEnrichedTabs.add(tab);
      const updatedHeroItems = [enriched, ...current.heroItems.slice(1)];
      const updatedData: TabInitialData = {
        ...current,
        heroItems: updatedHeroItems,
      };
      tabDataCache[tab] = updatedData;
      notifyTabSubscribers(tab, updatedData);
    })
    .finally(() => {
      heroEnrichmentInFlight.delete(tab);
    });
};

const filterTvTop10 = (items: any[]): any[] =>
  (items || []).filter((item: any) => {
    const title = item.title || item.name || '';
    return title !== 'Tagesschau' && title !== 'Paradise Hotel';
  });

/**
 * Loads ONLY the critical initial data required for the requested active tab.
 * Does NOT fetch catalogs for inactive tabs or block on optional hero/anime enrichment.
 */
export const loadTabInitialData = async (
  tab: HomeTab = 'home',
  options: { enrichActiveHero?: boolean } = {}
): Promise<TabInitialData | null> => {
  const enrichActiveHero = options.enrichActiveHero ?? true;

  const cached = tabDataCache[tab];
  if (cached) {
    if (enrichActiveHero) {
      scheduleActiveHeroEnrichment(tab, cached);
    }
    return cached;
  }

  const existing = tabInFlightPromises[tab];
  if (existing) {
    if (enrichActiveHero) {
      return existing.then((data) => {
        if (data) scheduleActiveHeroEnrichment(tab, data);
        return data;
      });
    }
    return existing;
  }

  const promise = (async (): Promise<TabInitialData | null> => {
    try {
      if (tab === 'shows') {
        let finalized = false;
        let resolvedShowsTop10: any[] | null = null;
        const top10Promise = safeFetch(() => fetchTop10()).then((res) => {
          const filtered = filterTvTop10(res.results || []);
          resolvedShowsTop10 = filtered.slice(0, 10);
          if (!finalized && resolvedShowsTop10.length > 0) {
            setCachedRail('shows_top10', resolvedShowsTop10);
            notifyTabSubscribers('shows', {
              tab: 'shows',
              heroItems: [],
              shows_top10: resolvedShowsTop10,
            });
          }
          return res;
        });
        const trendingPromise = safeFetch(() => fetchTrending());

        const [top10Data, trendingData] = await Promise.all([top10Promise, trendingPromise]);
        finalized = true;

        const filteredTvTop10 = filterTvTop10(top10Data.results || []);
        const tvTrending = (trendingData.results || []).filter(
          (i: any) => (i.media_type === 'tv' || i.first_air_date) && i.id
        );
        const tvPool = dedupeItems([...filteredTvTop10, ...tvTrending]).filter((item: any) =>
          Boolean(item.backdrop_path)
        );
        const heroShows = tvPool.slice(0, 6);
        const shows_top10 = resolvedShowsTop10 || filteredTvTop10.slice(0, 10);
        const shows_suggested = dedupeItems(tvPool).slice(2, 18);

        if (heroShows.length === 0 && shows_top10.length === 0 && shows_suggested.length === 0) {
          return null;
        }

        setCachedRail('shows_top10', shows_top10);
        setCachedRail('shows_suggested', shows_suggested);

        const data: TabInitialData = {
          tab: 'shows',
          heroItems: heroShows,
          shows_top10,
          shows_suggested,
        };
        tabDataCache.shows = data;
        if (enrichActiveHero) scheduleActiveHeroEnrichment('shows', data);
        return data;
      }

      if (tab === 'movies') {
        let finalized = false;
        let resolvedMoviesTop10: any[] | null = null;
        const movieTop10Promise = safeFetch(() => fetchMovieTop10()).then((res) => {
          resolvedMoviesTop10 = dedupeItems(res.results || []).slice(0, 10);
          if (!finalized && resolvedMoviesTop10.length > 0) {
            setCachedRail('movies_top10', resolvedMoviesTop10);
            notifyTabSubscribers('movies', {
              tab: 'movies',
              heroItems: [],
              movies_top10: resolvedMoviesTop10,
            });
          }
          return res;
        });
        const trendingPromise = safeFetch(() => fetchTrending());

        const [movieTop10Data, trendingData] = await Promise.all([movieTop10Promise, trendingPromise]);
        finalized = true;

        const movieTrending = (trendingData.results || []).filter(
          (i: any) => (i.media_type === 'movie' || i.release_date) && i.id
        );
        const moviePool = dedupeItems([
          ...(movieTop10Data.results || []),
          ...movieTrending,
        ]).filter((item: any) => Boolean(item.backdrop_path));
        const heroMovies = moviePool.slice(0, 6);
        const movies_top10 = resolvedMoviesTop10 || dedupeItems(movieTop10Data.results || []).slice(0, 10);
        const movies_suggested = dedupeItems(moviePool).slice(2, 18);

        if (
          heroMovies.length === 0 &&
          movies_top10.length === 0 &&
          movies_suggested.length === 0
        ) {
          return null;
        }

        setCachedRail('movies_top10', movies_top10);
        setCachedRail('movies_suggested', movies_suggested);

        const data: TabInitialData = {
          tab: 'movies',
          heroItems: heroMovies,
          movies_top10,
          movies_suggested,
        };
        tabDataCache.movies = data;
        if (enrichActiveHero) scheduleActiveHeroEnrichment('movies', data);
        return data;
      }

      if (tab === 'anime') {
        // Stage 1: Fetch only AniList catalog endpoints with skipTmdbImages=true (zero upfront TMDB storm)
        // Reuse single fetchTopRatedAnime(35, true) for both anime_suggested and anime_top_rated (no duplicate top100 query)
        let finalized = false;
        let earlyHeroAnime: any[] | null = null;
        let earlyAnimeTop10: any[] | null = null;

        const trendingAnimePromise = safeFetch(() => fetchTrendingAnime(15, true));
        const newlyAddedAnimePromise = safeFetch(() => fetchNewlyAddedAnime(15, true));
        const topRatedAnimePromise = safeFetch(() => fetchTopRatedAnime(35, true));

        // Publish Hero + Row 1 independently as soon as trending + newlyAdded resolve, without waiting on topRated(35)
        const heroAndTop10Promise = Promise.all([trendingAnimePromise, newlyAddedAnimePromise]).then(
          ([trendingAnimeData, newlyAddedAnimeData]) => {
            const animePool = dedupeItems([
              ...(trendingAnimeData.results || []),
              ...(newlyAddedAnimeData.results || []),
            ]).filter((a: any) => !(a.title && a.title.toLowerCase().includes('polar opposite')));
            earlyHeroAnime = animePool.slice(0, 6);
            earlyAnimeTop10 = dedupeItems(trendingAnimeData.results || []).slice(0, 10);

            if (!finalized && (earlyHeroAnime.length > 0 || earlyAnimeTop10.length > 0)) {
              setCachedRail('anime_top10', earlyAnimeTop10);
              notifyTabSubscribers('anime', {
                tab: 'anime',
                heroItems: earlyHeroAnime,
                anime_top10: earlyAnimeTop10,
              });
            }
            return [trendingAnimeData, newlyAddedAnimeData] as const;
          }
        );

        const [[trendingAnimeData, newlyAddedAnimeData], topRatedAnimeData] = await Promise.all([
          heroAndTop10Promise,
          topRatedAnimePromise,
        ]);
        finalized = true;

        const heroAnime =
          earlyHeroAnime ||
          dedupeItems([
            ...(trendingAnimeData.results || []),
            ...(newlyAddedAnimeData.results || []),
          ])
            .filter((a: any) => !(a.title && a.title.toLowerCase().includes('polar opposite')))
            .slice(0, 6);

        const animeTop10List =
          earlyAnimeTop10 || dedupeItems(trendingAnimeData.results || []).slice(0, 10);
        const top10AnimeIds = new Set(animeTop10List.map((i: any) => i.id));
        const allTopRatedAnime = dedupeItems(topRatedAnimeData.results || []);
        const animeSuggested = allTopRatedAnime.slice(0, 30);
        const masterpiecesAfterTop10 = allTopRatedAnime
          .slice(10)
          .filter((i: any) => !top10AnimeIds.has(i.id));
        const animeTopRated =
          masterpiecesAfterTop10.length > 0
            ? masterpiecesAfterTop10
            : allTopRatedAnime.filter((i: any) => !top10AnimeIds.has(i.id));

        if (
          heroAnime.length === 0 &&
          animeTop10List.length === 0 &&
          animeSuggested.length === 0
        ) {
          return null;
        }

        setCachedRail('anime_top10', animeTop10List);
        setCachedRail('anime_suggested', animeSuggested);
        setCachedRail('anime_top_rated', animeTopRated);

        const data: TabInitialData = {
          tab: 'anime',
          heroItems: heroAnime,
          anime_top10: animeTop10List,
          anime_suggested: animeSuggested,
          anime_top_rated: animeTopRated,
        };
        tabDataCache.anime = data;
        if (enrichActiveHero) scheduleActiveHeroEnrichment('anime', data);
        return data;
      }

      // Default 'home' tab: ONLY fetch the 3 essential feeds needed for Home Hero + first visible rows
      let finalized = false;
      let resolvedTrending: any[] | null = null;
      const trendingPromise = safeFetch(() => fetchTrending()).then((res) => {
        resolvedTrending = dedupeItems(res.results || []);
        if (!finalized && resolvedTrending.length > 0) {
          setCachedRail('trending', resolvedTrending);
          notifyTabSubscribers('home', {
            tab: 'home',
            heroItems: [],
            trending: resolvedTrending,
          });
        }
        return res;
      });
      const top10Promise = safeFetch(() => fetchTop10());
      const trendingAnimePromise = safeFetch(() => fetchTrendingAnime(15, true));

      const [trendingData, top10Data, trendingAnimeData] = await Promise.all([
        trendingPromise,
        top10Promise,
        trendingAnimePromise,
      ]);
      finalized = true;

      const animePool = dedupeItems(trendingAnimeData.results || []).filter(
        (a: any) => !(a.title && a.title.toLowerCase().includes('polar opposite'))
      );
      const filteredTvTop10 = filterTvTop10(top10Data.results || []);
      const tvTrending = (trendingData.results || []).filter(
        (i: any) => (i.media_type === 'tv' || i.first_air_date) && i.id
      );
      const tvPool = dedupeItems([...filteredTvTop10, ...tvTrending]).filter((item: any) =>
        Boolean(item.backdrop_path)
      );
      const moviePool = dedupeItems(
        (trendingData.results || []).filter(
          (i: any) => (i.media_type === 'movie' || i.release_date) && i.id
        )
      ).filter((item: any) => Boolean(item.backdrop_path));

      // Mixed Home Hero (2 anime + 2 TV + 2 movie, shuffled)
      const combinedHeroItems = [
        ...animePool.slice(0, 2),
        ...tvPool.slice(0, 2),
        ...moviePool.slice(0, 2),
      ];
      for (let i = combinedHeroItems.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [combinedHeroItems[i], combinedHeroItems[j]] = [
          combinedHeroItems[j],
          combinedHeroItems[i],
        ];
      }

      const top10 = mix(filteredTvTop10, trendingAnimeData.results || []).slice(0, 10);
      const trending = resolvedTrending || dedupeItems(trendingData.results || []);

      if (combinedHeroItems.length === 0 && top10.length === 0 && trending.length === 0) {
        return null;
      }

      setCachedRail('top10', top10);
      setCachedRail('trending', trending);

      const data: TabInitialData = {
        tab: 'home',
        heroItems: combinedHeroItems,
        top10,
        trending,
      };
      tabDataCache.home = data;
      if (enrichActiveHero) scheduleActiveHeroEnrichment('home', data);
      return data;
    } catch (err) {
      console.error(`Failed to load initial data for tab "${tab}"`, err);
      return null;
    } finally {
      delete tabInFlightPromises[tab];
    }
  })();

  tabInFlightPromises[tab] = promise;
  return promise;
};

/**
 * Hover/prefetch entry point for warming an inactive tab's catalog WITHOUT scheduling
 * HERO-priority metadata/logo enrichment that would compete with the active tab.
 */
export const preloadHomeData = (tab: HomeTab = 'home'): Promise<TabInitialData | null> => {
  return loadTabInitialData(tab, { enrichActiveHero: false });
};

/**
 * Resets all in-memory tab, rail, and genre caches (primarily for unit tests).
 */
export const resetHomeLoaderCache = (): void => {
  (Object.keys(tabDataCache) as HomeTab[]).forEach((k) => delete tabDataCache[k]);
  (Object.keys(tabInFlightPromises) as HomeTab[]).forEach((k) => delete tabInFlightPromises[k]);
  heroEnrichedTabs.clear();
  heroEnrichmentInFlight.clear();
  Object.keys(railCache).forEach((k) => delete railCache[k]);
  Object.keys(railPromises).forEach((k) => delete railPromises[k]);
  Object.keys(tmdbGenreCache).forEach((k) => delete tmdbGenreCache[Number(k)]);
  Object.keys(tmdbTVGenreCache).forEach((k) => delete tmdbTVGenreCache[Number(k)]);
  Object.keys(anilistGenreCache).forEach((k) => delete anilistGenreCache[k]);
  Object.keys(anilistTagCache).forEach((k) => delete anilistTagCache[k]);
};
