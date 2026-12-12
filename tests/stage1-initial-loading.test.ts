import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, beforeEach, afterEach } from 'node:test';

import {
  PriorityTaskQueue,
  QueueDisposedError,
  RequestPriority,
  getActiveVisibilityListenerCountForTests,
  getAnimeEnrichmentConcurrency,
  getCardObserverRootMargin,
  getLogoQueueConcurrency,
  getNetworkProfile,
  getRailPreloadRootMargin,
  setNetworkProfileOverrideForTests,
} from '../src/utils/networkPriority';
import {
  loadTabInitialData,
  preloadHomeData,
  loadRailOnDemand,
  getTmdbGenre,
  getTmdbTVGenre,
  getAnilistGenre,
  getAnilistTag,
  getCachedRail,
  enrichHeroSlideItem,
  mergeHeroEnrichedItem,
  subscribeTabUpdates,
  resetHomeLoaderCache,
} from '../src/utils/homeLoader';
import {
  fetchTrendingAnime,
  fetchAnimeDetails,
  searchAnime,
  enrichAnimeArtwork,
  animeEnrichmentQueue,
  resetAnilistClientCache,
} from '../src/api/anilist';
import {
  resolveLogo,
  preloadLogosForItems,
  primeLogoCache,
  getSeedItem,
  logoQueue,
  resetTmdbClientCache,
} from '../src/api/tmdb';
import {
  resetFribbClientCache,
  resolveAnimeMappingWithStatus,
} from '../src/api/fribb';
import {
  extractHeroAmbientColor,
  resetAmbientColorCache,
  DEFAULT_AMBIENT_COLOR,
} from '../src/utils/ambientColor';
import { indexedDbCache } from '../src/lib/cache/indexedDbCache';
import {
  getHeroTrailerIdentity,
  shouldResolveHeroLogo,
  resolveHeroTrailerTransition,
  shouldRunHeroTrailerLifecycle,
} from '../src/components/Hero';
import { shouldResolveCardLogo } from '../src/components/Row';
import {
  getLandingVisibleColumnCount,
  isLandingPosterInitiallyVisible,
  LANDING_EAGER_POSTERS_PER_COLUMN,
} from '../src/pages/Landing';
import { shouldActivateLazyRailObserver } from '../src/pages/Home';

function createJsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createMockCatalogFetch(options: {
  requestedUrls: string[];
  detailsGate?: Promise<void>;
  delayTmdbImageMs?: number;
  tmdbImageFailures?: Set<number>;
  maxConcurrentTracker?: { current: number; max: number };
}) {
  const {
    requestedUrls,
    detailsGate,
    delayTmdbImageMs = 0,
    tmdbImageFailures = new Set<number>(),
    maxConcurrentTracker,
  } = options;

  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    requestedUrls.push(url);

    // Fribb mapping JSON
    if (url.includes('anime-list-mini.json')) {
      return createJsonResponse([
        { anilist_id: 101, themoviedb_id: { tv: 90101 }, type: 'TV' },
        { anilist_id: 102, themoviedb_id: { tv: 90102 }, type: 'TV' },
        { anilist_id: 103, themoviedb_id: { tv: 90103 }, type: 'TV' },
        { anilist_id: 104, themoviedb_id: { tv: 90104 }, type: 'TV' },
        { anilist_id: 105, themoviedb_id: { tv: 90105 }, type: 'TV' },
        { anilist_id: 106, themoviedb_id: { tv: 90106 }, type: 'TV' },
        { anilist_id: 107, themoviedb_id: { tv: 90107 }, type: 'TV' },
        { anilist_id: 108, themoviedb_id: { tv: 90108 }, type: 'TV' },
      ]);
    }

    // AniList proxy
    if (url.startsWith('/api/anilist')) {
      const parsed = new URL(url, 'https://miyoro.local');
      const op = parsed.searchParams.get('op');
      const count = op === 'topRated' ? 12 : 4;
      const baseId = op === 'newlyAdded' ? 200 : op === 'topRated' ? 300 : 100;
      const media = Array.from({ length: count }, (_, idx) => ({
        id: baseId + idx + 1,
        title: {
          english: `Anime ${op} ${idx + 1}`,
          romaji: `Anime ${op} ${idx + 1}`,
        },
        description: 'Sample anime description',
        bannerImage: `https://s4.anilist.co/banner/${baseId + idx + 1}.jpg`,
        coverImage: {
          extraLarge: `https://s4.anilist.co/cover/${baseId + idx + 1}.jpg`,
          color: '#e50914',
        },
        averageScore: 86,
        format: 'TV',
        episodes: 12,
        genres: ['Action'],
        startDate: { year: 2025, month: 4, day: 1 },
      }));
      return createJsonResponse({ data: { Page: { media } } });
    }

    // TMDB trending all/day
    if (url.startsWith('/api/tmdb/trending/all/day')) {
      return createJsonResponse({
        results: [
          {
            id: 501,
            media_type: 'movie',
            title: 'Trending Movie 1',
            backdrop_path: '/movie-501-bg.jpg',
            poster_path: '/movie-501-poster.jpg',
            release_date: '2025-02-01',
            vote_average: 8.1,
          },
          {
            id: 502,
            media_type: 'movie',
            title: 'Trending Movie 2',
            backdrop_path: '/movie-502-bg.jpg',
            poster_path: '/movie-502-poster.jpg',
            release_date: '2025-03-01',
            vote_average: 7.9,
          },
          {
            id: 601,
            media_type: 'tv',
            name: 'Trending Show 1',
            backdrop_path: '/tv-601-bg.jpg',
            poster_path: '/tv-601-poster.jpg',
            first_air_date: '2025-01-10',
            vote_average: 8.5,
          },
          {
            id: 602,
            media_type: 'tv',
            name: 'Trending Show 2',
            backdrop_path: '/tv-602-bg.jpg',
            poster_path: '/tv-602-poster.jpg',
            first_air_date: '2025-01-20',
            vote_average: 8.3,
          },
        ],
      });
    }

    // TMDB TV Top 10 (/api/tmdb/tv/popular or /api/tmdb/trending/tv/day)
    if (url.startsWith('/api/tmdb/tv/popular') || url.startsWith('/api/tmdb/trending/tv')) {
      return createJsonResponse({
        results: [
          {
            id: 701,
            media_type: 'tv',
            name: 'Top TV 1',
            backdrop_path: '/tv-701-bg.jpg',
            poster_path: '/tv-701-poster.jpg',
            first_air_date: '2024-09-01',
            vote_average: 8.8,
          },
          {
            id: 702,
            media_type: 'tv',
            name: 'Top TV 2',
            backdrop_path: '/tv-702-bg.jpg',
            poster_path: '/tv-702-poster.jpg',
            first_air_date: '2024-10-01',
            vote_average: 8.4,
          },
        ],
      });
    }

    // TMDB Movie Top 10
    if (url.startsWith('/api/tmdb/movie/popular') || url.startsWith('/api/tmdb/trending/movie')) {
      return createJsonResponse({
        results: [
          {
            id: 801,
            media_type: 'movie',
            title: 'Top Movie 1',
            backdrop_path: '/movie-801-bg.jpg',
            poster_path: '/movie-801-poster.jpg',
            release_date: '2024-11-01',
            vote_average: 8.7,
          },
          {
            id: 802,
            media_type: 'movie',
            title: 'Top Movie 2',
            backdrop_path: '/movie-802-bg.jpg',
            poster_path: '/movie-802-poster.jpg',
            release_date: '2024-12-01',
            vote_average: 8.2,
          },
        ],
      });
    }

    // TMDB discover genres
    if (url.startsWith('/api/tmdb/discover/')) {
      return createJsonResponse({
        results: [
          {
            id: 951,
            media_type: url.includes('/tv') ? 'tv' : 'movie',
            title: 'Genre Item 1',
            backdrop_path: '/genre-951-bg.jpg',
            poster_path: '/genre-951-poster.jpg',
          },
        ],
      });
    }

    // TMDB details or anime enrichment (append_to_response=images)
    const detailMatch = url.match(/^\/api\/tmdb\/(movie|tv)\/(\d+)(\?.*)?$/);
    if (detailMatch && !url.includes('/images')) {
      const id = Number(detailMatch[2]);
      const isAnimeEnrich = url.includes('append_to_response=images') && !url.includes('credits');
      if (isAnimeEnrich && maxConcurrentTracker) {
        maxConcurrentTracker.current++;
        maxConcurrentTracker.max = Math.max(maxConcurrentTracker.max, maxConcurrentTracker.current);
      }

      try {
        if (isAnimeEnrich && delayTmdbImageMs > 0) {
          await new Promise((r) => setTimeout(r, delayTmdbImageMs));
        } else if (detailsGate) {
          await detailsGate;
        }

        if (tmdbImageFailures.has(id)) {
          return createJsonResponse({ error: { message: 'Failed' } }, 500);
        }

        return createJsonResponse({
          id,
          title: `Detailed ${id}`,
          name: `Detailed ${id}`,
          runtime: 122,
          backdrop_path: `/tmdb-${id}-backdrop.jpg`,
          poster_path: `/tmdb-${id}-poster.jpg`,
          images: {
            logos: [{ iso_639_1: 'en', file_path: `/logo-${id}.png`, vote_average: 9.5 }],
          },
        });
      } finally {
        if (isAnimeEnrich && maxConcurrentTracker) {
          maxConcurrentTracker.current--;
        }
      }
    }

    // TMDB images endpoint (logo resolution)
    const imagesMatch = url.match(/^\/api\/tmdb\/(movie|tv)\/(\d+)\/images$/);
    if (imagesMatch) {
      const id = Number(imagesMatch[2]);
      if (delayTmdbImageMs > 0) {
        await new Promise((r) => setTimeout(r, delayTmdbImageMs));
      }
      if (tmdbImageFailures.has(id)) {
        return createJsonResponse({ error: { message: 'Upstream error' } }, 500);
      }
      return createJsonResponse({
        logos: [{ iso_639_1: 'en', file_path: `/logo-${id}.png`, vote_average: 9 }],
      });
    }

    return createJsonResponse({ results: [], logos: [] });
  }) as typeof fetch;
}

describe('Stage 1 — Initial Loading Performance Optimization', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    setNetworkProfileOverrideForTests(null);
    resetHomeLoaderCache();
    resetAnilistClientCache();
    resetTmdbClientCache();
    resetFribbClientCache();
    resetAmbientColorCache();
    indexedDbCache.resetRuntimeState();
    indexedDbCache.configure({ idbFactory: null });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setNetworkProfileOverrideForTests(null);
  });

  describe('Part A: Active-Tab-First Initial Loading & Progressive Hero', () => {
    it('loads ONLY Home active-tab catalog (3 requests), does not fetch Movies/TV-topRated/Anime-top100, and does not block Hero on details or anime TMDB enrichment', async () => {
      const requestedUrls: string[] = [];
      let releaseDetails!: () => void;
      const detailsGate = new Promise<void>((resolve) => {
        releaseDetails = resolve;
      });
      globalThis.fetch = createMockCatalogFetch({
        requestedUrls,
        detailsGate,
      });

      let enrichedCallbackFired = false;
      const unsubscribe = subscribeTabUpdates('home', (updated) => {
        if (updated.heroItems.length > 0) {
          enrichedCallbackFired = true;
        }
      });

      const homeData = await loadTabInitialData('home');

      // Initial render MUST resolve while hero details/enrichment gate is still blocked
      assert.equal(
        enrichedCallbackFired,
        false,
        'Initial Home data must resolve BEFORE optional hero enrichment completes'
      );
      assert.ok(homeData, 'Home data should resolve');
      assert.equal(homeData.tab, 'home');
      assert.ok(homeData.heroItems.length > 0, 'Hero items should be available immediately');
      assert.ok((homeData.top10?.length ?? 0) > 0, 'Row 1 (Trending Now) should populate immediately');
      assert.ok((homeData.trending?.length ?? 0) > 0, 'Row 2 (Suggested For You) should populate immediately');

      // Verify exact startup catalog requests — strictly 3 active-tab feeds, ZERO inactive tab feeds, ZERO genre rails, ZERO anime TMDB fan-out
      const catalogUrls = requestedUrls.filter(
        (u) =>
          u.startsWith('/api/tmdb/trending/') ||
          u.startsWith('/api/tmdb/tv/') ||
          u.startsWith('/api/tmdb/movie/') ||
          u.startsWith('/api/tmdb/discover/') ||
          u.startsWith('/api/anilist')
      );

      assert.equal(
        catalogUrls.some((u) => u.includes('/movie/popular') || u.includes('/movie/top_rated')),
        false,
        'Home initial load must NOT request Movies tab catalog endpoints'
      );
      assert.equal(
        catalogUrls.some((u) => u.includes('/tv/top_rated')),
        false,
        'Home initial load must NOT request TV top_rated catalog endpoint'
      );
      assert.equal(
        catalogUrls.some((u) => u.includes('op=newlyAdded') || u.includes('op=topRated') || u.includes('op=top100')),
        false,
        'Home initial load must NOT request Anime tab newlyAdded/topRated/top100 endpoints'
      );
      assert.equal(
        catalogUrls.some((u) => u.includes('/discover/')),
        false,
        'Home initial load must NOT preload offscreen genre rails'
      );

      // Release hero enrichment gate and confirm progressive update fires cleanly
      releaseDetails();
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(
        enrichedCallbackFired,
        true,
        'Active Hero Slide 0 should progressively enrich in background and notify subscribers'
      );
      unsubscribe();
    });

    it('loads tab-specific catalogs on demand when switching tabs and deduplicates/reuses cache across repeated navigations', async () => {
      const requestedUrls: string[] = [];
      globalThis.fetch = createMockCatalogFetch({ requestedUrls });

      // 1. Load Home first (disable background hero enrichment to isolate exact catalog calls)
      const [home1, home2] = await Promise.all([
        loadTabInitialData('home', { enrichActiveHero: false }),
        loadTabInitialData('home', { enrichActiveHero: false }),
      ]);
      assert.strictEqual(home1, home2, 'Concurrent Home tab loads must deduplicate');
      assert.equal(requestedUrls.length, 3, 'Cold Home tab requires strictly 3 catalog requests');

      // Re-entering Home reuses cache with 0 new requests
      await loadTabInitialData('home', { enrichActiveHero: false });
      assert.equal(requestedUrls.length, 3, 'Cached Home tab must make 0 additional network requests');

      // 2. Switch to Shows tab: reuses cached fetchTrending + fetchTop10 -> 0 extra network calls!
      const showsData = await loadTabInitialData('shows', { enrichActiveHero: false });
      assert.ok(showsData && showsData.heroItems.length > 0);
      assert.equal(
        requestedUrls.length,
        3,
        'Switching to Shows tab should reuse cached TMDB trending + top10 with 0 duplicate calls'
      );

      // 3. Switch to Movies tab: only fetches movie top10 (1 new call, reuses trending!)
      const moviesData = await loadTabInitialData('movies', { enrichActiveHero: false });
      assert.ok(moviesData && moviesData.heroItems.length > 0);
      assert.equal(
        requestedUrls.length,
        4,
        'Switching to Movies tab should only add 1 new request (movie top10) and reuse trending cache'
      );

      // 4. Switch to Anime tab: fetches newlyAdded + topRated (reuses trending anime, eliminates duplicate top100, 0 TMDB calls!)
      const beforeAnimeCount = requestedUrls.length;
      const animeData = await loadTabInitialData('anime', { enrichActiveHero: false });
      assert.ok(animeData && animeData.heroItems.length > 0);
      assert.ok((animeData.anime_suggested?.length ?? 0) > 0);
      const animeUrls = requestedUrls.slice(beforeAnimeCount);
      assert.equal(
        animeUrls.some((u) => u.includes('op=top100')),
        false,
        'Anime tab must not make redundant top100 query duplicating topRated'
      );
      assert.equal(
        animeUrls.some((u) => u.startsWith('/api/tmdb/')),
        false,
        'Anime tab initial load must make 0 TMDB enrichment requests'
      );
      assert.equal(
        animeUrls.length,
        2,
        'Anime tab should only fetch newlyAdded + topRated (reusing trending anime cache)'
      );
    });
  });

  describe('Part B: On-Demand Rail Loading, Caching & Hidden-Document Behavior', () => {
    it('loads offscreen rails strictly on demand, deduplicates concurrent loads, reuses cache, and skips upfront TMDB enrichment on anime genre/tag rails', async () => {
      const requestedUrls: string[] = [];
      globalThis.fetch = createMockCatalogFetch({ requestedUrls });

      // Nothing fetched before rail approaches viewport
      assert.equal(getCachedRail('anime_action'), null);
      assert.equal(requestedUrls.length, 0);

      let loaderInvocations = 0;
      const railLoader = async () => {
        loaderInvocations++;
        const res = await getAnilistGenre('Action');
        return res.results;
      };

      // Concurrent trigger deduplicates
      const [r1, r2] = await Promise.all([
        loadRailOnDemand('anime_action', railLoader),
        loadRailOnDemand('anime_action', railLoader),
      ]);
      assert.equal(loaderInvocations, 1, 'Concurrent rail loads must deduplicate');
      assert.ok(r1.length > 0 && r2.length === r1.length);

      // Scrolling away and returning reuses cached rail with 0 additional requests
      const countAfterLoad = requestedUrls.length;
      const r3 = await loadRailOnDemand('anime_action', railLoader);
      assert.equal(loaderInvocations, 1, 'Returning to a loaded rail must reuse cache');
      assert.equal(requestedUrls.length, countAfterLoad);
      assert.deepEqual(r3, r1);

      // Verify anime genre & tag rails make ZERO upfront TMDB calls
      await getAnilistTag('Isekai');
      assert.equal(
        requestedUrls.some((u) => u.startsWith('/api/tmdb/')),
        false,
        'Anime genre and tag rails must not trigger upfront TMDB enrichment calls'
      );
    });

    it('pauses BACKGROUND queue tasks while document.hidden is true while still allowing HERO/VISIBLE tasks', async () => {
      const originalDocument = (globalThis as any).document;
      let visibilityListener: (() => void) | null = null;
      let hidden = true;

      (globalThis as any).document = {
        get hidden() {
          return hidden;
        },
        addEventListener(event: string, fn: () => void) {
          if (event === 'visibilitychange') visibilityListener = fn;
        },
        removeEventListener() {},
      };

      try {
        const queue = new PriorityTaskQueue({
          maxConcurrency: 2,
          pauseBackgroundWhenHidden: true,
        });
        const executed: string[] = [];

        const bgPromise = queue.enqueue(
          async () => {
            executed.push('bg');
            return 'bg';
          },
          { priority: RequestPriority.BACKGROUND, key: 'bg-task' }
        );

        const heroPromise = queue.enqueue(
          async () => {
            executed.push('hero');
            return 'hero';
          },
          { priority: RequestPriority.HERO, key: 'hero-task' }
        );

        await heroPromise;
        await new Promise((r) => setTimeout(r, 20));
        assert.deepEqual(
          executed,
          ['hero'],
          'BACKGROUND tasks must pause while document is hidden, while HERO tasks proceed'
        );

        // Reveal document and dispatch visibilitychange
        hidden = false;
        visibilityListener?.();
        await bgPromise;
        assert.deepEqual(executed, ['hero', 'bg'], 'Paused BACKGROUND tasks resume once visible');
      } finally {
        (globalThis as any).document = originalDocument;
      }
    });
  });

  describe('Part C: Demand-Driven Bounded Anime Enrichment', () => {
    it('returns AniList catalog immediately without TMDB calls, enforces bounded enrichment concurrency, prioritizes visible items, deduplicates by ID, and preserves fallbacks on error', async () => {
      const requestedUrls: string[] = [];
      const tracker = { current: 0, max: 0 };
      const failures = new Set<number>([90105]);

      globalThis.fetch = createMockCatalogFetch({
        requestedUrls,
        delayTmdbImageMs: 25,
        tmdbImageFailures: failures,
        maxConcurrentTracker: tracker,
      });

      // 1. Fast catalog path: 0 TMDB requests, 0 Fribb requests
      const catalog = await fetchTrendingAnime(8, true);
      assert.equal(catalog.results.length, 4);
      assert.equal(
        requestedUrls.filter((u) => u.startsWith('/api/tmdb/') || u.includes('anime-list-mini')).length,
        0,
        'skipTmdbImages=true must return immediately with 0 TMDB and 0 Fribb requests'
      );
      assert.ok(catalog.results[0].poster_path?.startsWith('https://s4.anilist.co/'));
      assert.ok(catalog.results[0].backdrop_path?.startsWith('https://s4.anilist.co/'));

      // 2. Bounded concurrency + deduplication on 8 distinct anime items
      const syntheticItems = Array.from({ length: 8 }, (_, i) => ({
        id: 101 + i,
        source: 'anilist',
        media_type: 'anime',
        title: `Anime ${101 + i}`,
        poster_path: `https://s4.anilist.co/cover/${101 + i}.jpg`,
        backdrop_path: `https://s4.anilist.co/banner/${101 + i}.jpg`,
        anilist_poster_path: `https://s4.anilist.co/cover/${101 + i}.jpg`,
        tmdb_enriched: false,
      }));

      // Duplicate call for item 101 simultaneously
      const [e1a, e1b, ...rest] = await Promise.all([
        enrichAnimeArtwork(syntheticItems[0], { priority: RequestPriority.HERO }),
        enrichAnimeArtwork(syntheticItems[0], { priority: RequestPriority.VISIBLE_CARD }),
        ...syntheticItems.slice(1).map((item) =>
          enrichAnimeArtwork(item, { priority: RequestPriority.BACKGROUND })
        ),
      ]);

      assert.equal(e1a.backdrop_path, 'https://s4.anilist.co/banner/101.jpg');
      assert.equal(e1b.backdrop_path, 'https://s4.anilist.co/banner/101.jpg');
      assert.equal(e1a.poster_path, 'https://s4.anilist.co/cover/101.jpg');
      assert.equal(e1a.tmdb_id, 90101);
      assert.equal(e1b.tmdb_id, 90101);
      assert.equal(
        requestedUrls.filter((u) => u.includes('/tv/90101')).length,
        1,
        'Concurrent enrichment for the same anime ID must deduplicate to 1 TMDB request'
      );
      assert.ok(
        tracker.max <= 3,
        `Anime TMDB enrichment concurrency must be bounded (<= 3), observed max=${tracker.max}`
      );

      // Item 105 (mapped to failing TMDB 90105) must preserve AniList fallback artwork cleanly
      const failedItemResult = rest[3];
      assert.equal(failedItemResult.id, 105);
      assert.equal(
        failedItemResult.backdrop_path,
        'https://s4.anilist.co/banner/105.jpg',
        'TMDB failure must preserve AniList banner fallback artwork'
      );
      assert.equal(
        failedItemResult.poster_path,
        'https://s4.anilist.co/cover/105.jpg',
        'TMDB failure must preserve AniList cover fallback artwork'
      );
    });

    it('adapts concurrency and observer margins safely under constrained network conditions', () => {
      assert.equal(getNetworkProfile().constrained, false);
      assert.equal(getLogoQueueConcurrency(), 2);
      assert.equal(getAnimeEnrichmentConcurrency(), 3);
      assert.equal(getRailPreloadRootMargin(), '250px 0px');
      assert.equal(getCardObserverRootMargin(), '220px');

      setNetworkProfileOverrideForTests({ saveData: true, effectiveType: '2g' });
      assert.equal(getNetworkProfile().constrained, true);
      assert.equal(getLogoQueueConcurrency(), 1);
      assert.equal(getAnimeEnrichmentConcurrency(), 1);
      assert.equal(getRailPreloadRootMargin(), '100px 0px');
      assert.equal(getCardObserverRootMargin(), '100px');
    });
  });

  describe('Part D: Priority-Aware HD Clear Logo Pipeline & Cache-First Lookup', () => {
    it('checks L1 memory and L2 IndexedDB BEFORE entering logoQueue, preempts BACKGROUND with HERO priority, and clears cleanly on failure', async () => {
      // Configure a spec-compliant in-memory mock IndexedDB store with a pre-cached logo
      const storeMap = new Map<string, any>();
      const fakeIdb = {
        open() {
          const req: any = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
          queueMicrotask(() => {
            const db: any = {
              objectStoreNames: { contains: () => true },
              createObjectStore() {
                return { createIndex() {} };
              },
              close() {},
              transaction() {
                const tx: any = {
                  error: null,
                  oncomplete: null,
                  onerror: null,
                  onabort: null,
                  objectStore() {
                    return {
                      get(id: string) {
                        const r: any = { result: undefined, error: null, onsuccess: null, onerror: null };
                        queueMicrotask(() => {
                          r.result = storeMap.get(id);
                          r.onsuccess?.({ target: r });
                          tx.oncomplete?.();
                        });
                        return r;
                      },
                      put(val: any) {
                        const r: any = { result: val?.id, error: null, onsuccess: null, onerror: null };
                        queueMicrotask(() => {
                          storeMap.set(val.id, structuredClone(val));
                          r.onsuccess?.({ target: r });
                          tx.oncomplete?.();
                        });
                        return r;
                      },
                      delete(id: string) {
                        const r: any = { result: undefined, error: null, onsuccess: null, onerror: null };
                        queueMicrotask(() => {
                          storeMap.delete(id);
                          r.onsuccess?.({ target: r });
                          tx.oncomplete?.();
                        });
                        return r;
                      },
                      getAll() {
                        const r: any = { result: Array.from(storeMap.values()), error: null, onsuccess: null, onerror: null };
                        queueMicrotask(() => {
                          r.onsuccess?.({ target: r });
                          tx.oncomplete?.();
                        });
                        return r;
                      },
                    };
                  },
                };
                return tx;
              },
            };
            req.result = db;
            req.onsuccess?.({ target: req });
          });
          return req;
        },
      } as unknown as IDBFactory;

      indexedDbCache.resetRuntimeState();
      indexedDbCache.configure({ idbFactory: fakeIdb, now: () => 1_700_000_000_000 });

      // Seed L2 IndexedDB with a cached logo for movie 77001
      await indexedDbCache.set('tmdb', 'hd_logo_movie_77001', {
        url: 'https://image.tmdb.org/t/p/w500/cached-l2-logo.png',
        source: 'TMDB',
        version: 'v2',
        timestamp: 1_700_000_000_000,
      });

      const executionOrder: string[] = [];
      let releaseBlockers!: () => void;
      const blockerGate = new Promise<void>((resolve) => {
        releaseBlockers = resolve;
      });

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        executionOrder.push(url);
        if (url.includes('/77099/images')) {
          return createJsonResponse({ error: { message: 'Boom' } }, 500);
        }
        return createJsonResponse({
          logos: [{ iso_639_1: 'en', file_path: `/fetched-${url.split('/')[4]}.png`, vote_average: 9 }],
        });
      }) as typeof fetch;

      // Saturate logoQueue with 2 blocked in-flight tasks so queue has 0 free slots
      const blocker1 = logoQueue.enqueue(() => blockerGate, {
        priority: RequestPriority.VISIBLE_CARD,
        key: 'blocker-1',
      });
      const blocker2 = logoQueue.enqueue(() => blockerGate, {
        priority: RequestPriority.VISIBLE_CARD,
        key: 'blocker-2',
      });

      // 1. L2 IndexedDB hit MUST resolve IMMEDIATELY even while logoQueue is completely blocked!
      const l2Logo = await resolveLogo(
        { id: 77001, media_type: 'movie', title: 'L2 Cached Movie' },
        { priority: RequestPriority.VISIBLE_CARD }
      );
      assert.equal(l2Logo, 'https://image.tmdb.org/t/p/w500/cached-l2-logo.png');
      assert.equal(
        executionOrder.length,
        0,
        'L2 IndexedDB logo hit must resolve before entering network queue and trigger 0 network fetches'
      );

      // 2. Enqueue a BACKGROUND logo first, then a HERO logo while queue is blocked
      const bgLogoPromise = resolveLogo(
        { id: 77002, media_type: 'movie', title: 'Background Movie' },
        { priority: RequestPriority.BACKGROUND }
      );
      const heroLogoPromise = resolveLogo(
        { id: 77003, media_type: 'movie', title: 'Hero Movie' },
        { priority: RequestPriority.HERO }
      );

      // Allow L2 check microtasks to finish so both enter the queue before releasing blockers
      await new Promise((r) => setTimeout(r, 15));
      releaseBlockers();
      await Promise.all([blocker1, blocker2, bgLogoPromise, heroLogoPromise]);

      assert.equal(
        executionOrder[0],
        '/api/tmdb/movie/77003/images',
        `HERO logo must preempt queued BACKGROUND logo; actual order: ${JSON.stringify(executionOrder)}`
      );

      // 3. Failed logo fetch resolves cleanly to null (never leaves card stuck)
      const failedLogo = await resolveLogo(
        { id: 77099, media_type: 'movie', title: 'Failing Logo Movie' },
        { priority: RequestPriority.VISIBLE_CARD }
      );
      assert.equal(failedLogo, null);

      // 4. Constrained connections skip optional background preloadLogosForItems
      setNetworkProfileOverrideForTests({ saveData: true });
      const countBeforeConstrainedPreload = executionOrder.length;
      await preloadLogosForItems(
        [{ id: 77050, media_type: 'movie', title: 'Skip On SaveData' }],
        { priority: RequestPriority.BACKGROUND }
      );
      assert.equal(executionOrder.length, countBeforeConstrainedPreload);

      // 5. primeLogoCache caches without throwing or forcing speculative downloads
      primeLogoCache('movie', 77060, '/primed.png');
      const primedHit = await resolveLogo({ id: 77060, media_type: 'movie', title: 'Primed' });
      assert.equal(primedHit, 'https://image.tmdb.org/t/p/w500/primed.png');
    });
  });

  describe('Part E & F: Deferred Ambient Color, Hero Priority & Landing Image Discipline', () => {
    it('reuses AniList coverImage.color synchronously with zero extra downloads and skips secondary CORS download on constrained connections', async () => {
      const animeItem = {
        id: 555,
        source: 'anilist',
        backdrop_path: 'https://s4.anilist.co/banner/555.jpg',
        anilist_raw: { coverImage: { color: '#3b82f6' } },
      };

      const ambient = await extractHeroAmbientColor(animeItem);
      assert.notDeepEqual(
        ambient,
        DEFAULT_AMBIENT_COLOR,
        'AniList coverImage.color should produce a tuned ambient color immediately with zero image downloads'
      );

      setNetworkProfileOverrideForTests({ effectiveType: '2g' });
      const tmdbItemOn2g = {
        id: 556,
        media_type: 'movie',
        backdrop_path: '/movie-556-bg.jpg',
      };
      const fallbackOn2g = await extractHeroAmbientColor(tmdbItemOn2g);
      assert.deepEqual(
        fallbackOn2g,
        DEFAULT_AMBIENT_COLOR,
        'Constrained connections should skip optional CORS ambient image downloads'
      );
    });

    it('verifies Stage 1 component contracts across Home, Hero, Row, Landing, App, and main', () => {
      const readSrc = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

      const homeSrc = readSrc('src/pages/Home.tsx');
      assert.equal(
        homeSrc.includes('remainingRailsPreloaded'),
        false,
        'Home.tsx must no longer contain the 35-rail background preloader'
      );
      assert.equal(
        homeSrc.includes('preloadHeroAmbientColors'),
        false,
        'Home.tsx must not bulk-preload ambient colors for all tabs'
      );
      assert.equal(
        homeSrc.includes('getRailPreloadRootMargin()'),
        true,
        'LazyRail must use configurable network-aware rootMargin'
      );

      const heroSrc = readSrc('src/components/Hero.tsx');
      assert.equal(
        heroSrc.includes('preloadLogosForItems'),
        false,
        'Hero.tsx must not preload logos for all 6 slides on mount'
      );
      assert.equal(
        heroSrc.includes('loading={isSlideActive ? "eager" : "lazy"}'),
        true,
        'Hero.tsx must mark only the active hero slide eager'
      );
      assert.equal(
        heroSrc.includes('fetchPriority={isSlideActive ? "high" : "low"}'),
        true,
        'Hero.tsx must set fetchPriority high only on the active hero slide'
      );

      const rowSrc = readSrc('src/components/Row.tsx');
      assert.equal(
        rowSrc.includes('rootMargin: "1200px"'),
        false,
        'Row.tsx must not use an aggressive 1200px observer rootMargin'
      );
      assert.equal(
        rowSrc.includes('getCardObserverRootMargin()'),
        true,
        'Row.tsx must use tighter network-aware card observer rootMargin'
      );
      assert.equal(
        rowSrc.includes('enrichAnimeArtwork'),
        true,
        'Row.tsx must trigger bounded demand-driven anime enrichment for visible anime cards'
      );

      const landingSrc = readSrc('src/pages/Landing.tsx');
      assert.equal(
        landingSrc.includes('preloadImageUrls'),
        false,
        'Landing.tsx must not run redundant eager preloadImageUrls'
      );
      assert.equal(
        landingSrc.includes('preloadHomeData'),
        false,
        'Landing.tsx must not unconditionally fire preloadHomeData on landing load'
      );
      assert.equal(
        landingSrc.includes("loading={isInitiallyVisible ? 'eager' : 'lazy'}"),
        true,
        'Landing.tsx must mark offscreen and duplicated posters loading=lazy'
      );
      assert.equal(
        landingSrc.includes('getLandingVisibleColumnCount'),
        true,
        'Landing.tsx must mount only viewport-visible poster columns'
      );

      const appSrc = readSrc('src/App.tsx');
      assert.equal(
        appSrc.includes('preloadHomeData()'),
        false,
        'App.tsx must not unconditionally preload Home data on boot for all routes'
      );

      const mainSrc = readSrc('src/main.tsx');
      assert.equal(
        mainSrc.includes('preloadFribbMapping'),
        false,
        'main.tsx must not eagerly download Fribb mapping JSON at app startup'
      );
    });
  });

  describe('Controlled Stage 1 Request-Count Benchmark (Mock Network)', () => {
    it('demonstrates dramatic request reduction on cold initial Home load vs pre-Stage-1 waterfall', async () => {
      const requestedUrls: string[] = [];
      globalThis.fetch = createMockCatalogFetch({ requestedUrls });

      await loadTabInitialData('home', { enrichActiveHero: false });

      const totalInitialRequests = requestedUrls.length;
      const animeTmdbEnrichmentRequests = requestedUrls.filter(
        (u) => u.includes('append_to_response=images')
      ).length;
      const offscreenLogoRequests = requestedUrls.filter((u) => u.endsWith('/images')).length;
      const startupGenreTagRequests = requestedUrls.filter(
        (u) => u.includes('/discover/') || u.includes('op=byGenre') || u.includes('op=byTag')
      ).length;

      assert.equal(totalInitialRequests, 3, 'Cold initial Home load makes strictly 3 catalog requests');
      assert.equal(animeTmdbEnrichmentRequests, 0, 'Zero TMDB anime enrichment requests during initial catalog load');
      assert.equal(offscreenLogoRequests, 0, 'Zero offscreen logo requests during initial Home load');
      assert.equal(startupGenreTagRequests, 0, 'Zero genre/tag rail requests at startup');
    });
  });

  describe('Part G: Audit Corrections & Regression Hardening (Behavioral)', () => {
    it('1. preserves stable Hero trailer identity across progressive Slide 0 enrichment and changes only on genuine slide change', async () => {
      const requestedUrls: string[] = [];
      let releaseDetails!: () => void;
      const detailsGate = new Promise<void>((resolve) => {
        releaseDetails = resolve;
      });
      globalThis.fetch = createMockCatalogFetch({ requestedUrls, detailsGate });

      let enrichedHeroUpdate: any = null;
      const unsub = subscribeTabUpdates('home', (updated) => {
        if (updated.heroItems.length > 0) {
          enrichedHeroUpdate = updated;
        }
      });

      const initialHome = await loadTabInitialData('home');
      assert.ok(initialHome && initialHome.heroItems.length >= 2);

      const slide0Before = initialHome.heroItems[0];
      const slide1 = initialHome.heroItems[1];
      const identityBefore = getHeroTrailerIdentity(slide0Before);

      releaseDetails();
      await new Promise((r) => setTimeout(r, 40));
      unsub();

      assert.ok(enrichedHeroUpdate, 'Progressive Slide 0 enrichment update should fire');
      assert.notStrictEqual(
        enrichedHeroUpdate.heroItems,
        initialHome.heroItems,
        'Enrichment publishes a new heroItems array reference'
      );

      const slide0After = enrichedHeroUpdate.heroItems[0];
      const identityAfter = getHeroTrailerIdentity(slide0After);
      assert.deepEqual(
        identityAfter,
        identityBefore,
        'Metadata enrichment for Slide 0 must NOT alter trailer identity dependencies'
      );

      // Switching to a genuinely different slide MUST produce a different trailer identity
      const slide1Identity = getHeroTrailerIdentity(slide1);
      assert.notDeepEqual(
        slide1Identity,
        identityBefore,
        'Switching to a different Hero slide must change trailer identity'
      );

      // Also verify Hero.tsx trailer effect no longer depends on the outer items array reference
      const heroSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/Hero.tsx'), 'utf8');
      assert.equal(
        heroSrc.includes('[activeIndex, items, isActive]'),
        false,
        'Hero trailer useEffect must not depend on the outer items array reference'
      );
      assert.equal(
        heroSrc.includes('[trailerItemId, trailerItemSource, trailerItemMediaType, isActive]'),
        true,
        'Hero slide-reset trailer useEffect must depend strictly on stable active-item identity (without anilistTrailer) and isActive'
      );
      assert.equal(
        heroSrc.includes('[trailerKey, isActive]'),
        true,
        'Hero iframe listener and fallback timer useEffect must depend strictly on [trailerKey, isActive]'
      );
    });

    it('2. completes fetchTrendingAnime and searchAnime with skipTmdbImages=false while document.hidden=true without waiting for visibilitychange', async () => {
      const originalDocument = (globalThis as any).document;
      (globalThis as any).document = {
        hidden: true,
        addEventListener() {},
        removeEventListener() {},
      };

      try {
        const requestedUrls: string[] = [];
        globalThis.fetch = (async (input: RequestInfo | URL) => {
          const url = String(input);
          requestedUrls.push(url);
          if (url.includes('anime-list-mini.json')) {
            return createJsonResponse(
              Array.from({ length: 8 }, (_, idx) => ({
                anilist_id: 1001 + idx,
                themoviedb_id: { tv: 91001 + idx },
                type: 'TV',
              }))
            );
          }
          if (url.startsWith('/api/anilist')) {
            const media = Array.from({ length: 8 }, (_, idx) => ({
              id: 1001 + idx,
              title: { english: `Hidden Anime ${idx + 1}`, romaji: `Hidden Anime ${idx + 1}` },
              coverImage: { extraLarge: `https://s4.anilist.co/cover/${1001 + idx}.jpg` },
              bannerImage: `https://s4.anilist.co/banner/${1001 + idx}.jpg`,
              format: 'TV',
              averageScore: 84,
            }));
            return createJsonResponse({ data: { Page: { media } } });
          }
          if (url.startsWith('/api/tmdb/tv/')) {
            const id = Number(url.match(/\/tv\/(\d+)/)?.[1] || 0);
            return createJsonResponse({
              id,
              poster_path: `/p-${id}.jpg`,
              backdrop_path: `/b-${id}.jpg`,
              images: { logos: [] },
            });
          }
          return createJsonResponse({ results: [] });
        }) as typeof fetch;

        // Race against a short timeout: if items idx >= 4 were paused at BACKGROUND, this would hang
        const timeout = new Promise<never>((_, rej) =>
          setTimeout(() => rej(new Error('Hidden-tab anime catalog/search stalled!')), 1500)
        );

        const trending = await Promise.race([fetchTrendingAnime(8, false), timeout]);
        assert.equal(trending.results.length, 8, 'fetchTrendingAnime must resolve all 8 items while hidden');

        const searched = await Promise.race([searchAnime('Hidden Anime', 8, false), timeout]);
        assert.equal(searched.results.length, 8, 'searchAnime must resolve all 8 items while hidden');
      } finally {
        (globalThis as any).document = originalDocument;
      }
    });

    it('3. marks the true initially visible Landing posters eager in both column directions across 2, 3, and 4 responsive columns', () => {
      assert.equal(getLandingVisibleColumnCount(375), 2);
      assert.equal(getLandingVisibleColumnCount(768), 3);
      assert.equal(getLandingVisibleColumnCount(1024), 4);
      assert.equal(getLandingVisibleColumnCount(1440), 4);

      const posters = Array.from({ length: 40 }, (_, i) => ({ id: i + 1 }));

      for (const colCount of [2, 3, 4]) {
        const cols: any[][] = Array.from({ length: colCount }, () => []);
        posters.forEach((p, i) => cols[i % colCount].push(p));

        cols.forEach((col, colIdx) => {
          const dupLen = col.length * 2;
          const eagerIndices: number[] = [];
          for (let idx = 0; idx < dupLen; idx++) {
            if (isLandingPosterInitiallyVisible(colIdx, idx, col.length, LANDING_EAGER_POSTERS_PER_COLUMN)) {
              eagerIndices.push(idx);
            }
          }

          if (colIdx % 2 === 0) {
            // Starts at y='0%' -> indices 0, 1, 2
            assert.deepEqual(
              eagerIndices,
              [0, 1, 2],
              `Even column ${colIdx} (${colCount} cols) must mark [0,1,2] eager`
            );
          } else {
            // Starts at y='-50%' -> indices col.length, col.length+1, col.length+2
            assert.deepEqual(
              eagerIndices,
              [col.length, col.length + 1, col.length + 2],
              `Odd column ${colIdx} (${colCount} cols) must mark [-50% start] indices eager, not [0,1,2]`
            );
            assert.equal(
              isLandingPosterInitiallyVisible(colIdx, 0, col.length),
              false,
              `Odd column ${colIdx} index 0 is offscreen above viewport and must be lazy`
            );
          }
        });
      }
    });

    it('4. promotes queued anime enrichment tasks using their actual queue keys when a BACKGROUND call is promoted to HERO', async () => {
      const tmdbExecutionOrder: number[] = [];
      let releaseBlockers!: () => void;
      const blockerGate = new Promise<void>((resolve) => {
        releaseBlockers = resolve;
      });

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('anime-list-mini.json')) {
          return createJsonResponse([
            { anilist_id: 201, themoviedb_id: { tv: 92001 }, type: 'TV' },
            { anilist_id: 202, themoviedb_id: { tv: 92002 }, type: 'TV' },
          ]);
        }
        const match = url.match(/\/api\/tmdb\/tv\/(\d+)/);
        if (match) {
          const id = Number(match[1]);
          tmdbExecutionOrder.push(id);
          return createJsonResponse({
            id,
            poster_path: `/p-${id}.jpg`,
            backdrop_path: `/b-${id}.jpg`,
            images: { logos: [] },
          });
        }
        return createJsonResponse({ results: [] });
      }) as typeof fetch;

      // Saturate all 3 animeEnrichmentQueue slots
      const b1 = animeEnrichmentQueue.enqueue(() => blockerGate, { priority: RequestPriority.VISIBLE_CARD, key: 'b1' });
      const b2 = animeEnrichmentQueue.enqueue(() => blockerGate, { priority: RequestPriority.VISIBLE_CARD, key: 'b2' });
      const b3 = animeEnrichmentQueue.enqueue(() => blockerGate, { priority: RequestPriority.VISIBLE_CARD, key: 'b3' });

      const itemA = {
        id: 201,
        source: 'anilist',
        media_type: 'anime',
        title: 'Anime A',
        poster_path: 'https://s4.anilist.co/cover/201.jpg',
        backdrop_path: 'https://s4.anilist.co/banner/201.jpg',
        tmdb_enriched: false,
      };
      const itemB = {
        id: 202,
        source: 'anilist',
        media_type: 'anime',
        title: 'Anime B',
        poster_path: 'https://s4.anilist.co/cover/202.jpg',
        backdrop_path: 'https://s4.anilist.co/banner/202.jpg',
        tmdb_enriched: false,
      };

      // Enqueue itemA then itemB at BACKGROUND priority
      const pA = enrichAnimeArtwork(itemA, { priority: RequestPriority.BACKGROUND });
      const pB1 = enrichAnimeArtwork(itemB, { priority: RequestPriority.BACKGROUND });

      // Wait until both have resolved Fribb and entered animeEnrichmentQueue behind blockers
      await new Promise((r) => setTimeout(r, 25));

      // Promote itemB to HERO via duplicate enrichAnimeArtwork call
      const pB2 = enrichAnimeArtwork(itemB, { priority: RequestPriority.HERO });

      releaseBlockers();
      const [, , , resA, resB1, resB2] = await Promise.all([b1, b2, b3, pA, pB1, pB2]);

      assert.equal(resA.backdrop_path, 'https://s4.anilist.co/banner/201.jpg');
      assert.equal(resB1.backdrop_path, 'https://s4.anilist.co/banner/202.jpg');
      assert.equal(resB2.backdrop_path, 'https://s4.anilist.co/banner/202.jpg');
      assert.equal(resA.tmdb_id, 92001);
      assert.equal(resB1.tmdb_id, 92002);
      assert.equal(resB2.tmdb_id, 92002);
      assert.deepEqual(
        tmdbExecutionOrder,
        [92002, 92001],
        `Promoted HERO anime (92002) must execute ahead of BACKGROUND anime (92001); got ${JSON.stringify(tmdbExecutionOrder)}`
      );
    });

    it('5. starts a hidden-paused BACKGROUND task immediately when promoted through enqueue() without waiting for visibilitychange', async () => {
      const originalDocument = (globalThis as any).document;
      (globalThis as any).document = {
        hidden: true,
        addEventListener() {},
        removeEventListener() {},
      };

      try {
        const queue = new PriorityTaskQueue({ maxConcurrency: 2, pauseBackgroundWhenHidden: true });
        let runCount = 0;

        const p1 = queue.enqueue(
          async () => {
            runCount++;
            return 'promoted-value';
          },
          { priority: RequestPriority.BACKGROUND, key: 'hidden-key' }
        );

        await new Promise((r) => setTimeout(r, 20));
        assert.equal(runCount, 0, 'BACKGROUND task must remain paused while document.hidden is true');

        // Re-enqueue same key at HERO priority while still hidden
        const p2 = queue.enqueue(
          async () => {
            runCount++;
            return 'duplicate-should-not-run';
          },
          { priority: RequestPriority.HERO, key: 'hidden-key' }
        );

        const [r1, r2] = await Promise.race([
          Promise.all([p1, p2]),
          new Promise<never>((_, rej) =>
            setTimeout(() => rej(new Error('enqueue() promotion stalled while document.hidden')), 500)
          ),
        ]);

        assert.equal(r1, 'promoted-value');
        assert.equal(r2, 'promoted-value');
        assert.equal(runCount, 1, 'Deduplicated promoted task must execute exactly once');
        queue.dispose();
      } finally {
        (globalThis as any).document = originalDocument;
      }
    });

    it('6. prevents duplicate TMDB search/multi for confirmed unmapped anime while keeping transient search failures retryable', async () => {
      let searchMultiCalls = 0;
      let shouldFailSearch = false;

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('anime-list-mini.json')) {
          return createJsonResponse([
            { anilist_id: 999999, themoviedb_id: { tv: 999999 }, type: 'TV' },
          ]);
        }
        if (url.includes('/api/tmdb/search/multi')) {
          searchMultiCalls++;
          if (shouldFailSearch) {
            return createJsonResponse({ error: { message: 'Temporary failure' } }, 500);
          }
          if (url.includes('Recoverable')) {
            return createJsonResponse({
              results: [{ id: 88400, media_type: 'tv' }],
            });
          }
          return createJsonResponse({ results: [] });
        }
        if (url.includes('/api/tmdb/tv/88400/images')) {
          return createJsonResponse({
            logos: [{ iso_639_1: 'en', file_path: '/recovered-logo.png', vote_average: 9 }],
          });
        }
        return createJsonResponse({ results: [], logos: [] });
      }) as typeof fetch;

      // Part A: Confirmed unmapped anime through enrichAnimeArtwork -> RowCard guard
      const unmappedAnime = {
        id: 55001,
        source: 'anilist',
        media_type: 'anime',
        title: 'Obscure OVA Original',
        poster_path: 'https://s4.anilist.co/cover/55001.jpg',
        backdrop_path: 'https://s4.anilist.co/banner/55001.jpg',
        tmdb_enriched: false,
      };
      const enriched = await enrichAnimeArtwork(unmappedAnime);
      assert.equal(enriched.tmdb_enriched, true);
      assert.equal(enriched.tmdb_id, undefined);
      assert.equal(enriched.backdrop_path, 'https://s4.anilist.co/banner/55001.jpg', 'AniList artwork stays intact');
      assert.equal(
        shouldResolveCardLogo(enriched),
        false,
        'RowCard must skip resolveLogo after enrichment confirms no TMDB ID match'
      );
      assert.equal(
        searchMultiCalls,
        0,
        'Unmapped anime enrichment must never perform unverified TMDB search/multi guessing'
      );

      // Part B: Direct resolveLogo calls on a confirmed unmapped anime negatively cache after 1 search
      const unmappedForLogo = {
        id: 55002,
        source: 'anilist',
        media_type: 'anime',
        title: 'Another Obscure OVA',
      };
      const logo1 = await resolveLogo(unmappedForLogo);
      const callsAfterFirst = searchMultiCalls;
      const logo2 = await resolveLogo(unmappedForLogo);
      assert.equal(logo1, null);
      assert.equal(logo2, null);
      assert.equal(
        searchMultiCalls,
        callsAfterFirst,
        'Confirmed unmapped anime must hit negative logo cache and not repeat search/multi'
      );

      // Part C: Transient 500 during search/multi must NOT become a permanent negative cache entry
      shouldFailSearch = true;
      const transientAnime = {
        id: 55003,
        source: 'anilist',
        media_type: 'anime',
        title: 'Recoverable Anime Title',
      };
      const firstAttempt = await resolveLogo(transientAnime);
      assert.equal(firstAttempt, null);

      shouldFailSearch = false;
      const retryAttempt = await resolveLogo(transientAnime);
      assert.equal(
        retryAttempt,
        'https://image.tmdb.org/t/p/w500/recovered-logo.png',
        'Transient search/multi failure must remain retryable once TMDB recovers'
      );
    });

    it('7. evicts transient genre/tag fetch failures so subsequent retries succeed and successful results remain cached', async () => {
      let failMode = true;
      const counts = { movie: 0, tv: 0, animeGenre: 0, animeTag: 0 };

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/tmdb/discover/movie')) {
          counts.movie++;
          if (failMode) return createJsonResponse({ error: 'boom' }, 500);
          return createJsonResponse({ results: [{ id: 1, title: 'Action Movie' }] });
        }
        if (url.startsWith('/api/tmdb/discover/tv')) {
          counts.tv++;
          if (failMode) return createJsonResponse({ error: 'boom' }, 500);
          return createJsonResponse({ results: [{ id: 2, name: 'Drama Show' }] });
        }
        if (url.startsWith('/api/anilist') && url.includes('op=byGenre')) {
          counts.animeGenre++;
          if (failMode) return createJsonResponse({ error: 'boom' }, 500);
          return createJsonResponse({
            data: { Page: { media: [{ id: 3, title: { english: 'Action Anime' }, coverImage: { large: 'c.jpg' } }] } },
          });
        }
        if (url.startsWith('/api/anilist') && url.includes('op=byTag')) {
          counts.animeTag++;
          if (failMode) return createJsonResponse({ error: 'boom' }, 500);
          return createJsonResponse({
            data: { Page: { media: [{ id: 4, title: { english: 'Isekai Anime' }, coverImage: { large: 'd.jpg' } }] } },
          });
        }
        return createJsonResponse({ results: [] });
      }) as typeof fetch;

      // First attempts fail transiently -> resolve to empty without permanently caching
      const [mFail, tvFail, agFail, atFail] = await Promise.all([
        getTmdbGenre(28),
        getTmdbTVGenre(18),
        getAnilistGenre('Action'),
        getAnilistTag('Isekai'),
      ]);
      assert.equal(mFail.results.length, 0);
      assert.equal(tvFail.results.length, 0);
      assert.equal(agFail.results.length, 0);
      assert.equal(atFail.results.length, 0);

      // Recover and retry -> all 4 must fetch again and succeed
      failMode = false;
      const [mOk, tvOk, agOk, atOk] = await Promise.all([
        getTmdbGenre(28),
        getTmdbTVGenre(18),
        getAnilistGenre('Action'),
        getAnilistTag('Isekai'),
      ]);
      assert.equal(mOk.results.length, 1);
      assert.equal(tvOk.results.length, 1);
      assert.equal(agOk.results.length, 1);
      assert.equal(atOk.results.length, 1);

      const snapshot = { ...counts };
      // Third call must reuse cached successful promises (0 extra requests)
      await Promise.all([
        getTmdbGenre(28),
        getTmdbTVGenre(18),
        getAnilistGenre('Action'),
        getAnilistTag('Isekai'),
      ]);
      assert.deepEqual(counts, snapshot, 'Successful genre/tag fetches must remain cached');
    });

    it('8. keeps Row 2 trending source reference stable across Hero enrichment updates', async () => {
      const requestedUrls: string[] = [];
      let releaseDetails!: () => void;
      const detailsGate = new Promise<void>((resolve) => {
        releaseDetails = resolve;
      });
      globalThis.fetch = createMockCatalogFetch({ requestedUrls, detailsGate });

      let enrichedSnapshot: any = null;
      const unsub = subscribeTabUpdates('home', (updated) => {
        if (updated.heroItems.length > 0) enrichedSnapshot = updated;
      });

      const initialHome = await loadTabInitialData('home');
      assert.ok(initialHome && Array.isArray(initialHome.trending));

      releaseDetails();
      await new Promise((r) => setTimeout(r, 40));
      unsub();

      assert.ok(enrichedSnapshot);
      assert.strictEqual(
        enrichedSnapshot.trending,
        initialHome.trending,
        'Hero enrichment must preserve trending array reference so memoized Row 2 initialItems stays stable'
      );

      // Verify Home.tsx passes memoized suggestedTrendingItems instead of inline .slice(4)
      const homeSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/Home.tsx'), 'utf8');
      assert.equal(
        homeSrc.includes('initialItems={initialData.trending?.slice(4)}'),
        false,
        'Home.tsx must not pass an unmemoized .slice(4) inline to LazyRail'
      );
      assert.equal(
        homeSrc.includes('initialItems={suggestedTrendingItems}'),
        true,
        'Home.tsx must pass memoized suggestedTrendingItems to Row 2'
      );
    });

    it('9. blocks below-the-fold LazyRail observer before initial tab data is ready and publishes anime Hero + Row 1 progressively before topRated finishes', async () => {
      // Tall viewport rail gating: must stay inactive until initialDataReady=true
      assert.equal(
        shouldActivateLazyRailObserver({ isHomeActive: true, initialDataReady: false, hasItems: false }),
        false,
        'LazyRail must not activate IntersectionObserver before initial tab data settles'
      );
      assert.equal(
        shouldActivateLazyRailObserver({ isHomeActive: true, initialDataReady: true, hasItems: false }),
        true,
        'LazyRail must activate normally once initial tab data is ready'
      );
      assert.equal(
        shouldActivateLazyRailObserver({ isHomeActive: false, initialDataReady: true, hasItems: false }),
        false,
        'LazyRail must stay inactive when tab is hidden'
      );

      // Progressive independent publish on anime tab: Hero + Row 1 arrive while topRated(35) is still gated
      let releaseTopRated!: () => void;
      const topRatedGate = new Promise<void>((resolve) => {
        releaseTopRated = resolve;
      });
      const baseFetch = createMockCatalogFetch({ requestedUrls: [] });
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('op=topRated')) {
          await topRatedGate;
        }
        return baseFetch(input);
      }) as typeof fetch;

      let earlyAnimeUpdate: any = null;
      const unsub = subscribeTabUpdates('anime', (updated) => {
        if (!earlyAnimeUpdate && updated.heroItems.length > 0) {
          earlyAnimeUpdate = updated;
        }
      });

      const animePromise = loadTabInitialData('anime', { enrichActiveHero: false });
      await new Promise((r) => setTimeout(r, 25));

      assert.ok(earlyAnimeUpdate, 'Anime Hero + Row 1 must publish before slow topRated feed finishes');
      assert.ok(earlyAnimeUpdate.heroItems.length > 0);
      assert.ok((earlyAnimeUpdate.anime_top10?.length ?? 0) > 0);

      releaseTopRated();
      const finalAnime = await animePromise;
      unsub();

      assert.ok(finalAnime);
      assert.strictEqual(
        finalAnime.heroItems,
        earlyAnimeUpdate.heroItems,
        'Final anime TabInitialData must reuse exact heroItems reference so Hero never resets'
      );
      assert.ok((finalAnime.anime_suggested?.length ?? 0) > 0);
    });

    it('10. ensures Sidebar hover warming skips HERO enrichment and active navigation schedules Slide 0 enrichment exactly once', async () => {
      const requestedUrls: string[] = [];
      globalThis.fetch = createMockCatalogFetch({ requestedUrls });

      // Hovering /movies warms catalog ONLY (no detail/logo/HERO calls)
      await preloadHomeData('movies');
      await new Promise((r) => setTimeout(r, 30));

      const detailCallsAfterHover = requestedUrls.filter(
        (u) => /^\/api\/tmdb\/(movie|tv)\/\d+(\?|$)/.test(u) && !u.includes('/popular')
      );
      assert.equal(
        detailCallsAfterHover.length,
        0,
        `preloadHomeData hover warming must make 0 HERO detail enrichment calls; got ${JSON.stringify(detailCallsAfterHover)}`
      );

      const countBeforeNav = requestedUrls.length;
      // User clicks /movies -> reuses cached catalog AND schedules Slide 0 enrichment once
      await loadTabInitialData('movies', { enrichActiveHero: true });
      await new Promise((r) => setTimeout(r, 40));

      const newUrlsAfterActivate = requestedUrls.slice(countBeforeNav);
      assert.equal(
        newUrlsAfterActivate.some((u) => u.includes('/movie/popular') || u.includes('/trending/all/day')),
        false,
        'Activating hover-warmed tab must reuse catalog cache with 0 duplicate catalog calls'
      );
      const detailCallsAfterActivate = newUrlsAfterActivate.filter((u) =>
        /^\/api\/tmdb\/(movie|tv)\/\d+/.test(u)
      );
      assert.equal(
        detailCallsAfterActivate.length,
        1,
        'Activating hover-warmed tab must schedule Slide 0 enrichment once'
      );

      // Re-entering /movies again must NOT re-run Slide 0 enrichment
      const countAfterFirstActivate = requestedUrls.length;
      await loadTabInitialData('movies', { enrichActiveHero: true });
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(
        requestedUrls.length,
        countAfterFirstActivate,
        'Repeated activation must not re-run Slide 0 enrichment'
      );
    });

    it('11. keeps transient anime enrichment failures retryable and upgrades seedItemStore when fetchAnimeDetails provides relations', async () => {
      let failTmdb = true;
      let anilistDetailCalls = 0;

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('anime-list-mini.json')) {
          return createJsonResponse([{ anilist_id: 301, themoviedb_id: { tv: 93001 }, type: 'TV' }]);
        }
        if (url.startsWith('/api/tmdb/tv/93001')) {
          if (failTmdb) return createJsonResponse({ error: 'upstream 503' }, 503);
          return createJsonResponse({
            id: 93001,
            poster_path: '/tmdb-301-poster.jpg',
            backdrop_path: '/tmdb-301-bg.jpg',
            images: { logos: [{ iso_639_1: 'en', file_path: '/tmdb-301-logo.png', vote_average: 9 }] },
          });
        }
        if (url.startsWith('/api/anilist') && url.includes('op=details')) {
          anilistDetailCalls++;
          return createJsonResponse({
            data: {
              Media: {
                id: 301,
                title: { english: 'Relations Anime', romaji: 'Relations Anime' },
                coverImage: { extraLarge: 'https://s4.anilist.co/cover/301.jpg' },
                bannerImage: 'https://s4.anilist.co/banner/301.jpg',
                format: 'TV',
                averageScore: 88,
                relations: {
                  edges: [
                    { relationType: 'SEQUEL', node: { id: 302, format: 'TV', title: { romaji: 'Season 2' } } },
                  ],
                },
              },
            },
          });
        }
        return createJsonResponse({ results: [] });
      }) as typeof fetch;

      const baseCatalogAnime = {
        id: 301,
        source: 'anilist',
        media_type: 'anime',
        title: 'Relations Anime',
        poster_path: 'https://s4.anilist.co/cover/301.jpg',
        backdrop_path: 'https://s4.anilist.co/banner/301.jpg',
        tmdb_enriched: false,
      };

      // 1. Transient failure -> preserves AniList fallback and leaves tmdb_enriched=false
      const failed = await enrichAnimeArtwork(baseCatalogAnime);
      assert.equal(failed.tmdb_enriched, false, 'Transient TMDB error must not mark tmdb_enriched=true');
      assert.equal(failed.backdrop_path, 'https://s4.anilist.co/banner/301.jpg');
      assert.equal(getSeedItem('anime', 301), null, 'Transient failure must not persist enriched state to seedItemStore');

      // 2. TMDB recovers -> retry succeeds and seeds catalog record (without relations), preserving AniList artwork
      failTmdb = false;
      const recovered = await enrichAnimeArtwork(failed);
      assert.equal(recovered.tmdb_enriched, true);
      assert.equal(recovered.tmdb_id, 93001);
      assert.equal(recovered.backdrop_path, 'https://s4.anilist.co/banner/301.jpg');
      assert.equal(recovered.poster_path, 'https://s4.anilist.co/cover/301.jpg');
      assert.equal(recovered.logo_path, 'https://image.tmdb.org/t/p/w500/tmdb-301-logo.png');
      assert.ok(getSeedItem('anime', 301)?.tmdb_enriched);

      // 3. User opens Watch page -> fetchAnimeDetails hydrates relations INTO seedItemStore
      const detailed1 = await fetchAnimeDetails(301);
      assert.ok(detailed1?.anilist_raw?.relations?.edges?.length === 1);
      assert.ok(
        getSeedItem('anime', 301)?.anilist_raw?.relations?.edges?.length === 1,
        'fetchAnimeDetails must upgrade seedItemStore with relations even if catalog already enriched the item'
      );
      assert.equal(anilistDetailCalls, 1);

      // 4. Subsequent fetchAnimeDetails(301) reuses hydrated seedItemStore with 0 extra network calls
      const detailed2 = await fetchAnimeDetails(301);
      assert.ok(detailed2?.anilist_raw?.relations?.edges?.length === 1);
      assert.equal(anilistDetailCalls, 1, 'Second fetchAnimeDetails must hit seedItemStore fast path');
    });

    it('12. preserves HERO logo priority across async L2 IndexedDB misses and safely merges Hero metadata without clobbering valid fields', async () => {
      // Part A: Safe Hero merge
      const baseHero = {
        id: 900,
        media_type: 'movie',
        title: 'Original Title',
        backdrop_path: '/valid-backdrop.jpg',
        poster_path: '/valid-poster.jpg',
        overview: 'Valid overview from trending feed.',
        genre_ids: [28],
      };
      const merged = mergeHeroEnrichedItem(
        baseHero,
        {
          id: 900,
          backdrop_path: null,
          poster_path: '',
          overview: '   ',
          runtime: 138,
          genres: [{ id: 28, name: 'Action' }],
          logo_path: 'https://image.tmdb.org/t/p/w500/hero-900.png',
        },
        'movie'
      );
      assert.equal(merged.backdrop_path, '/valid-backdrop.jpg', 'Null detail backdrop_path must not erase base backdrop');
      assert.equal(merged.poster_path, '/valid-poster.jpg', 'Empty detail poster_path must not erase base poster');
      assert.equal(merged.overview, 'Valid overview from trending feed.', 'Whitespace detail overview must not erase base overview');
      assert.equal(merged.runtime, 138, 'Authoritative runtime must be applied');
      assert.equal(merged.logo_path, 'https://image.tmdb.org/t/p/w500/hero-900.png', 'Authoritative logo_path must be applied');
      assert.deepEqual(merged.genres, [{ id: 28, name: 'Action' }]);

      // Part B: L2 IndexedDB promotion race in resolveLogo
      let releaseL2Get!: () => void;
      const l2Gate = new Promise<void>((resolve) => {
        releaseL2Get = resolve;
      });
      const fakeSlowIdb = {
        open() {
          const req: any = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
          queueMicrotask(() => {
            const db: any = {
              objectStoreNames: { contains: () => true },
              createObjectStore() { return { createIndex() {} }; },
              close() {},
              transaction() {
                const tx: any = {
                  error: null, oncomplete: null, onerror: null, onabort: null,
                  objectStore() {
                    return {
                      get(id: string) {
                        const r: any = { result: undefined, error: null, onsuccess: null, onerror: null };
                        const complete = () => {
                          r.result = undefined;
                          r.onsuccess?.({ target: r });
                          tx.oncomplete?.();
                        };
                        if (id.includes('77100')) {
                          void l2Gate.then(complete);
                        } else {
                          queueMicrotask(complete);
                        }
                        return r;
                      },
                      put(val: any) {
                        const r: any = { result: val?.id, error: null, onsuccess: null, onerror: null };
                        queueMicrotask(() => {
                          r.onsuccess?.({ target: r });
                          tx.oncomplete?.();
                        });
                        return r;
                      },
                      getAll() {
                        const r: any = { result: [], error: null, onsuccess: null, onerror: null };
                        queueMicrotask(() => {
                          r.onsuccess?.({ target: r });
                          tx.oncomplete?.();
                        });
                        return r;
                      },
                    };
                  },
                };
                return tx;
              },
            };
            req.result = db;
            req.onsuccess?.({ target: req });
          });
          return req;
        },
      } as unknown as IDBFactory;

      indexedDbCache.resetRuntimeState();
      indexedDbCache.configure({ idbFactory: fakeSlowIdb });

      const executionOrder: string[] = [];
      let releaseBlockers!: () => void;
      const blockerGate = new Promise<void>((resolve) => {
        releaseBlockers = resolve;
      });

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        executionOrder.push(url);
        return createJsonResponse({
          logos: [{ iso_639_1: 'en', file_path: `/logo-${url.split('/')[4]}.png`, vote_average: 9 }],
        });
      }) as typeof fetch;

      // Saturate logoQueue (concurrency 2)
      const b1 = logoQueue.enqueue(() => blockerGate, { priority: RequestPriority.VISIBLE_CARD, key: 'l2-b1' });
      const b2 = logoQueue.enqueue(() => blockerGate, { priority: RequestPriority.VISIBLE_CARD, key: 'l2-b2' });

      // Queue a VISIBLE_CARD logo (77101)
      const visibleCardLogo = resolveLogo(
        { id: 77101, media_type: 'movie', title: 'Visible Card' },
        { priority: RequestPriority.VISIBLE_CARD }
      );
      await new Promise((r) => setTimeout(r, 15));

      // Start BACKGROUND logo (77100) — pauses inside slow L2 IndexedDB get() BEFORE entering logoQueue
      const bgRaceLogo = resolveLogo(
        { id: 77100, media_type: 'movie', title: 'Race Hero Movie' },
        { priority: RequestPriority.BACKGROUND }
      );
      // Immediately promote 77100 to HERO while it is STILL awaiting IndexedDB
      const heroRaceLogo = resolveLogo(
        { id: 77100, media_type: 'movie', title: 'Race Hero Movie' },
        { priority: RequestPriority.HERO }
      );

      // Release L2 miss -> 77100 should enter logoQueue at HERO priority (ahead of 77101 VISIBLE_CARD)
      releaseL2Get();
      await new Promise((r) => setTimeout(r, 20));
      releaseBlockers();

      const [, , , urlA, urlB] = await Promise.all([b1, b2, visibleCardLogo, bgRaceLogo, heroRaceLogo]);
      assert.equal(urlA, 'https://image.tmdb.org/t/p/w500/logo-77100.png');
      assert.equal(urlB, urlA);
      assert.equal(
        executionOrder[0],
        '/api/tmdb/movie/77100/images',
        `HERO priority promoted during async L2 lookup must run before VISIBLE_CARD; got ${JSON.stringify(executionOrder)}`
      );
    });

    it('13. prevents BACKGROUND starvation under sustained VISIBLE_CARD load without delaying HERO, and shares/cleans up visibility listeners', async () => {
      // Part A: Bounded fairness without delaying HERO
      const queue = new PriorityTaskQueue({
        maxConcurrency: 1,
        backgroundStarvationLimit: 3,
      });

      const order: string[] = [];
      let releaseInitial!: () => void;
      const initialGate = new Promise<void>((resolve) => {
        releaseInitial = resolve;
      });

      const blocker = queue.enqueue(() => initialGate, { priority: RequestPriority.HERO, key: 'init' });
      const bg = queue.enqueue(async () => { order.push('bg'); }, { priority: RequestPriority.BACKGROUND, key: 'bg' });
      const cards = Array.from({ length: 5 }, (_, i) =>
        queue.enqueue(async () => { order.push(`card-${i + 1}`); }, { priority: RequestPriority.VISIBLE_CARD, key: `c-${i}` })
      );
      const hero = queue.enqueue(async () => { order.push('hero'); }, { priority: RequestPriority.HERO, key: 'hero-1' });

      releaseInitial();
      await Promise.all([blocker, bg, hero, ...cards]);

      assert.equal(order[0], 'hero', 'HERO must always execute first ahead of all other work');
      const bgPosition = order.indexOf('bg');
      assert.ok(
        bgPosition > 0 && bgPosition < order.length - 1,
        `BACKGROUND task must not starve behind all 5 VISIBLE_CARD tasks (threshold=3); order=${JSON.stringify(order)}`
      );

      // Part B: Shared visibility listener lifecycle across multiple queues
      const originalDocument = (globalThis as any).document;
      let addedListeners = 0;
      let removedListeners = 0;
      let hidden = true;
      let activeHandler: (() => void) | null = null;

      (globalThis as any).document = {
        get hidden() { return hidden; },
        addEventListener(event: string, fn: () => void) {
          if (event === 'visibilitychange') {
            addedListeners++;
            activeHandler = fn;
          }
        },
        removeEventListener(event: string, fn: () => void) {
          if (event === 'visibilitychange' && activeHandler === fn) {
            removedListeners++;
            activeHandler = null;
          }
        },
      };

      try {
        const q1 = new PriorityTaskQueue({ maxConcurrency: 1, pauseBackgroundWhenHidden: true });
        const q2 = new PriorityTaskQueue({ maxConcurrency: 1, pauseBackgroundWhenHidden: true });

        const p1 = q1.enqueue(async () => 'q1', { priority: RequestPriority.BACKGROUND });
        const p2 = q2.enqueue(async () => 'q2', { priority: RequestPriority.BACKGROUND });

        assert.equal(addedListeners, 1, 'Multiple paused queues must share a single visibilitychange listener');
        assert.equal(getActiveVisibilityListenerCountForTests(), 1);

        hidden = false;
        activeHandler?.();
        await Promise.all([p1, p2]);

        assert.equal(removedListeners, 1, 'Shared visibilitychange listener must detach once paused queues resume');
        assert.equal(getActiveVisibilityListenerCountForTests(), 0);
        q1.dispose();
        q2.dispose();
      } finally {
        (globalThis as any).document = originalDocument;
      }
    });
  });

  describe('Part H: Final Six Edge-Case Corrections (Behavioral)', () => {
    it('H1. classifies Fribb outcomes as FOUND / NOT_FOUND / UNAVAILABLE and keeps transient Fribb outages retryable without negative caching', async () => {
      // Case 1: Valid dataset -> FOUND for mapped ID, NOT_FOUND for absent ID (allows fallback search & negative cache when confirmed empty)
      let searchCalls = 0;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('anime-list-mini.json')) {
          return createJsonResponse([
            { anilist_id: 71001, themoviedb_id: { tv: 97101 }, type: 'TV' },
          ]);
        }
        if (url.includes('/api/tmdb/search/multi')) {
          searchCalls++;
          return createJsonResponse({ results: [] });
        }
        return createJsonResponse({ results: [], logos: [] });
      }) as typeof fetch;

      const foundRes = await resolveAnimeMappingWithStatus(71001);
      assert.equal(foundRes.status, 'FOUND');
      assert.equal(foundRes.mapping?.tmdbTvId, 97101);

      const notFoundRes = await resolveAnimeMappingWithStatus(71002);
      assert.equal(notFoundRes.status, 'NOT_FOUND');
      assert.equal(notFoundRes.mapping?.mappingFound, false);

      // Confirmed unmapped anime (valid dataset + empty fallback search) -> tmdb_enriched=true + negative logo cache
      const confirmedUnmapped = {
        id: 71002,
        source: 'anilist',
        media_type: 'anime',
        title: 'Confirmed Missing Mapping OVA',
        poster_path: 'https://s4.anilist.co/cover/71002.jpg',
        backdrop_path: 'https://s4.anilist.co/banner/71002.jpg',
        tmdb_enriched: false,
      };
      const enrichedMissing = await enrichAnimeArtwork(confirmedUnmapped);
      assert.equal(enrichedMissing.tmdb_enriched, true);
      assert.equal(searchCalls, 0, 'Unmapped anime enrichment must never invoke unverified TMDB search/multi');
      const repeatedLogo = await resolveLogo(confirmedUnmapped);
      assert.equal(repeatedLogo, null);
      assert.equal(searchCalls, 0, 'Confirmed NOT_FOUND must hit negative logo cache without invoking search/multi');

      // Case 2: Simulated network error on Fribb dataset -> UNAVAILABLE, NOT tmdb_enriched, NOT negatively cached, retry recovers!
      resetFribbClientCache();
      resetAnilistClientCache();
      resetTmdbClientCache();

      let fribbMode: 'network-error' | 'http-503' | 'ok' = 'network-error';
      let tmdbDetailsCalls = 0;
      let tmdbLogoCalls = 0;

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('anime-list-mini.json')) {
          if (fribbMode === 'network-error') {
            throw new Error('Simulated Fribb network reset');
          }
          if (fribbMode === 'http-503') {
            return createJsonResponse({ error: 'Service Unavailable' }, 503);
          }
          return createJsonResponse([
            { anilist_id: 72001, themoviedb_id: { tv: 97201 }, type: 'TV' },
            { anilist_id: 72002, themoviedb_id: { tv: 97202 }, type: 'TV' },
          ]);
        }
        if (url.includes('/api/tmdb/search/multi')) {
          return createJsonResponse({ results: [] });
        }
        if (url.startsWith('/api/tmdb/tv/97201') && !url.includes('/images')) {
          tmdbDetailsCalls++;
          return createJsonResponse({
            id: 97201,
            poster_path: '/recovered-72001-p.jpg',
            backdrop_path: '/recovered-72001-b.jpg',
            images: { logos: [{ iso_639_1: 'en', file_path: '/recovered-72001-logo.png', vote_average: 9 }] },
          });
        }
        if (url.startsWith('/api/tmdb/tv/97202/images')) {
          tmdbLogoCalls++;
          return createJsonResponse({
            logos: [{ iso_639_1: 'en', file_path: '/recovered-72002-logo.png', vote_average: 9 }],
          });
        }
        return createJsonResponse({ results: [], logos: [] });
      }) as typeof fetch;

      // Network throw -> UNAVAILABLE
      const netErrStatus = await resolveAnimeMappingWithStatus(72001);
      assert.equal(netErrStatus.status, 'UNAVAILABLE');
      assert.equal(netErrStatus.mapping, null);

      const anime72001 = {
        id: 72001,
        source: 'anilist',
        media_type: 'anime',
        title: 'Fribb Outage Anime 1',
        poster_path: 'https://s4.anilist.co/cover/72001.jpg',
        backdrop_path: 'https://s4.anilist.co/banner/72001.jpg',
        tmdb_enriched: false,
      };
      const duringNetOutage = await enrichAnimeArtwork(anime72001);
      assert.equal(
        duringNetOutage.tmdb_enriched,
        false,
        'Fribb network outage must NOT mark item as tmdb_enriched=true'
      );
      assert.equal(
        getSeedItem('anime', 72001),
        null,
        'Fribb network outage must NOT persist failed enrichment into seedItemStore'
      );

      // HTTP 503 -> UNAVAILABLE and resolveLogo must NOT negatively cache anime_logo_72002 = null
      fribbMode = 'http-503';
      const http503Status = await resolveAnimeMappingWithStatus(72002);
      assert.equal(http503Status.status, 'UNAVAILABLE');
      assert.equal(http503Status.mapping, null);

      const anime72002 = {
        id: 72002,
        source: 'anilist',
        media_type: 'anime',
        title: 'Fribb Outage Anime 2',
      };
      const logoDuring503 = await resolveLogo(anime72002);
      assert.equal(logoDuring503, null);

      // Now Fribb recovers -> BOTH enrichAnimeArtwork(72001) and resolveLogo(72002) MUST retry and succeed!
      fribbMode = 'ok';
      const recoveredStatus = await resolveAnimeMappingWithStatus(72001);
      assert.equal(recoveredStatus.status, 'FOUND');
      assert.equal(recoveredStatus.mapping?.tmdbTvId, 97201);

      const recoveredEnriched = await enrichAnimeArtwork(duringNetOutage);
      assert.equal(recoveredEnriched.tmdb_enriched, true);
      assert.equal(recoveredEnriched.tmdb_id, 97201);
      assert.equal(recoveredEnriched.backdrop_path, 'https://s4.anilist.co/banner/72001.jpg');
      assert.equal(recoveredEnriched.poster_path, 'https://s4.anilist.co/cover/72001.jpg');
      assert.equal(
        recoveredEnriched.logo_path,
        'https://image.tmdb.org/t/p/w500/recovered-72001-logo.png'
      );
      assert.equal(tmdbDetailsCalls, 1);

      const recoveredLogo = await resolveLogo(anime72002);
      assert.equal(
        recoveredLogo,
        'https://image.tmdb.org/t/p/w500/recovered-72002-logo.png',
        'Transient Fribb HTTP 503 must NOT have negatively cached anime_logo_72002'
      );
      assert.equal(tmdbLogoCalls, 1);
    });

    it('H2. prevents duplicate search/multi requests for unmapped anime Hero slides while preserving TMDB Hero immediacy and transient retryability', async () => {
      // Unit assertions for shouldResolveHeroLogo
      assert.equal(
        shouldResolveHeroLogo({ id: 501, media_type: 'movie', title: 'TMDB Hero' }),
        true,
        'TMDB Hero items must resolve logos immediately without waiting for enrichment'
      );
      assert.equal(
        shouldResolveHeroLogo({ id: 73001, source: 'anilist', media_type: 'anime', title: 'Unenriched Anime', tmdb_enriched: false }),
        false,
        'Unenriched AniList Hero items must NOT start an independent search/multi lookup'
      );
      assert.equal(
        shouldResolveHeroLogo({ id: 73001, source: 'anilist', media_type: 'anime', title: 'Confirmed Missing', tmdb_enriched: true }),
        false,
        'Confirmed unmapped AniList Hero items must NOT repeat logo search'
      );
      assert.equal(
        shouldResolveHeroLogo({ id: 73001, source: 'anilist', media_type: 'anime', title: 'Mapped Anime', tmdb_id: 97301, tmdb_enriched: true }),
        true,
        'Mapped AniList Hero items with tmdb_id (and no in-flight enrichment) may resolve directly by tmdb_id'
      );

      // Behavioral concurrency proof: unmapped anime Slide 0 triggers 0 /api/tmdb/search/multi calls
      // across enrichment + coalesced resolveLogo
      let searchMultiCalls = 0;
      let releaseFribb!: () => void;
      const fribbGate = new Promise<void>((resolve) => {
        releaseFribb = resolve;
      });

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('anime-list-mini.json')) {
          await fribbGate;
          return createJsonResponse([
            { anilist_id: 999999, themoviedb_id: { tv: 999999 }, type: 'TV' },
          ]);
        }
        if (url.includes('/api/tmdb/search/multi')) {
          searchMultiCalls++;
          return createJsonResponse({ results: [] });
        }
        return createJsonResponse({ results: [], logos: [] });
      }) as typeof fetch;

      const heroAnimeSlide0 = {
        id: 73002,
        source: 'anilist',
        media_type: 'anime',
        title: 'Unmapped Hero Anime Slide 0',
        poster_path: 'https://s4.anilist.co/cover/73002.jpg',
        backdrop_path: 'https://s4.anilist.co/banner/73002.jpg',
        tmdb_enriched: false,
      };

      const enrichmentPromise = enrichHeroSlideItem(heroAnimeSlide0);
      // Wait for enrichment to enter in-flight Fribb lookup
      await new Promise((r) => setTimeout(r, 20));

      // While enrichment is in flight, shouldResolveHeroLogo MUST return false even if a tmdb_id were present,
      // AND a concurrent resolveLogo call must coalesce onto the in-flight enrichment instead of calling search/multi.
      assert.equal(
        shouldResolveHeroLogo({ ...heroAnimeSlide0, tmdb_id: 99999 }),
        false,
        'Hero must not start independent logo lookup while anime enrichment is in flight'
      );
      const concurrentLogoPromise = resolveLogo(heroAnimeSlide0, { priority: RequestPriority.HERO });

      releaseFribb();
      const [enrichedSlide, logoResult] = await Promise.all([enrichmentPromise, concurrentLogoPromise]);

      assert.equal(enrichedSlide.tmdb_enriched, true);
      assert.equal(enrichedSlide.backdrop_path, 'https://s4.anilist.co/banner/73002.jpg');
      assert.equal(logoResult, null);
      assert.equal(
        searchMultiCalls,
        0,
        `Unmapped anime Slide 0 must execute 0 /api/tmdb/search/multi calls across enrichment + resolveLogo; got ${searchMultiCalls}`
      );

      // Transient Fribb failure on Anime Hero tab remains retryable on next active load
      resetHomeLoaderCache();
      resetFribbClientCache();
      resetAnilistClientCache();
      resetTmdbClientCache();

      let failFribb = true;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('anime-list-mini.json')) {
          if (failFribb) return createJsonResponse({ error: '503' }, 503);
          return createJsonResponse([
            { anilist_id: 73010, themoviedb_id: { tv: 97310 }, type: 'TV' },
          ]);
        }
        if (url.startsWith('/api/anilist')) {
          return createJsonResponse({
            data: {
              Page: {
                media: [
                  {
                    id: 73010,
                    title: { english: 'Retryable Hero Anime', romaji: 'Retryable Hero Anime' },
                    coverImage: { extraLarge: 'https://s4.anilist.co/cover/73010.jpg' },
                    bannerImage: 'https://s4.anilist.co/banner/73010.jpg',
                    format: 'TV',
                    averageScore: 86,
                  },
                ],
              },
            },
          });
        }
        if (url.startsWith('/api/tmdb/tv/97310')) {
          return createJsonResponse({
            id: 97310,
            poster_path: '/hero-97310-p.jpg',
            backdrop_path: '/hero-97310-b.jpg',
            images: { logos: [{ iso_639_1: 'en', file_path: '/hero-97310-logo.png', vote_average: 9 }] },
          });
        }
        return createJsonResponse({ results: [], logos: [] });
      }) as typeof fetch;

      await loadTabInitialData('anime', { enrichActiveHero: true });
      await new Promise((r) => setTimeout(r, 40));

      // Now Fribb recovers; re-activating anime tab must retry Slide 0 enrichment and publish logo/backdrop
      failFribb = false;
      let recoveredHeroSlide: any = null;
      const unsub = subscribeTabUpdates('anime', (updated) => {
        if (updated.heroItems[0]?.tmdb_enriched) {
          recoveredHeroSlide = updated.heroItems[0];
        }
      });

      await loadTabInitialData('anime', { enrichActiveHero: true });
      await new Promise((r) => setTimeout(r, 40));
      unsub();

      assert.ok(recoveredHeroSlide, 'Transiently failed Anime Hero Slide 0 must retry and enrich once Fribb recovers');
      assert.equal(recoveredHeroSlide.tmdb_id, 97310);
      assert.equal(recoveredHeroSlide.backdrop_path, 'https://s4.anilist.co/banner/73010.jpg');
      assert.equal(recoveredHeroSlide.poster_path, 'https://s4.anilist.co/cover/73010.jpg');
      assert.equal(
        recoveredHeroSlide.logo_path,
        'https://image.tmdb.org/t/p/w500/hero-97310-logo.png'
      );
    });

    it('H3. decouples Hero trailer lifecycle from AniList trailer arrival and prevents premature fallback timers when trailerKey is null', () => {
      const slide0WithoutTrailer = {
        id: 801,
        source: 'anilist',
        media_type: 'anime',
        title: 'Anime Slide 0',
        trailer: null,
      };
      const slide0WithPopulatedTrailer = {
        ...slide0WithoutTrailer,
        overview: 'Enriched synopsis',
        logo_path: 'https://image.tmdb.org/t/p/w500/logo-801.png',
        trailer: 'yt-trailer-801',
      };
      const slide1Different = {
        id: 802,
        source: 'anilist',
        media_type: 'anime',
        title: 'Anime Slide 1',
        trailer: 'yt-trailer-802',
      };

      // 1. AniList trailer transitioning null -> populated must NOT change slide trailer identity
      assert.deepEqual(
        getHeroTrailerIdentity(slide0WithPopulatedTrailer),
        getHeroTrailerIdentity(slide0WithoutTrailer),
        'Populating AniList trailer or metadata must NOT change HeroTrailerIdentity'
      );
      assert.equal(
        'anilistTrailer' in (getHeroTrailerIdentity(slide0WithPopulatedTrailer) as any),
        false,
        'HeroTrailerIdentity must not include anilistTrailer'
      );

      // 2. Switching to a genuinely different slide MUST change trailer identity
      assert.notDeepEqual(
        getHeroTrailerIdentity(slide1Different),
        getHeroTrailerIdentity(slide0WithoutTrailer),
        'Genuine slide switch must produce a different HeroTrailerIdentity'
      );

      // 3. No 8s fallback timer or YouTube listener while trailerKey is null or tab is inactive
      assert.equal(shouldRunHeroTrailerLifecycle(null, true), false);
      assert.equal(shouldRunHeroTrailerLifecycle('', true), false);
      assert.equal(shouldRunHeroTrailerLifecycle('   ', true), false);
      assert.equal(shouldRunHeroTrailerLifecycle('yt-trailer-801', false), false);
      assert.equal(shouldRunHeroTrailerLifecycle('yt-trailer-801', true), true);

      // 4. Non-destructive AniList trailer population: populates when null, NEVER tears down an active trailerKey
      assert.equal(resolveHeroTrailerTransition(null, 'yt-trailer-801'), 'yt-trailer-801');
      assert.equal(
        resolveHeroTrailerTransition('yt-active-existing', 'yt-trailer-801'),
        'yt-active-existing',
        'Late AniList trailer update must NOT replace or tear down an already-active trailerKey'
      );
      assert.equal(resolveHeroTrailerTransition(null, '   '), null);

      // 5. Verify Hero.tsx guards the 8s fallback timer / message listener with shouldRunHeroTrailerLifecycle
      const heroSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/Hero.tsx'), 'utf8');
      assert.equal(heroSrc.includes('if (!shouldRunHeroTrailerLifecycle(trailerKey, isActive))'), true);
      assert.equal(heroSrc.includes('resolveHeroTrailerTransition(prev, activeAnilistTrailer)'), true);
    });

    it('H4. marks [0..2] eager across ALL columns in Landing reduced-motion mode while preserving animated alternating offsets', () => {
      const posters = Array.from({ length: 40 }, (_, i) => ({ id: i + 1 }));

      for (const colCount of [2, 3, 4]) {
        const cols: any[][] = Array.from({ length: colCount }, () => []);
        posters.forEach((p, i) => cols[i % colCount].push(p));

        cols.forEach((col, colIdx) => {
          const dupLen = col.length * 2;
          const reducedMotionEager: number[] = [];
          const animatedEager: number[] = [];

          for (let idx = 0; idx < dupLen; idx++) {
            if (
              isLandingPosterInitiallyVisible(
                colIdx,
                idx,
                col.length,
                LANDING_EAGER_POSTERS_PER_COLUMN,
                true
              )
            ) {
              reducedMotionEager.push(idx);
            }
            if (
              isLandingPosterInitiallyVisible(
                colIdx,
                idx,
                col.length,
                LANDING_EAGER_POSTERS_PER_COLUMN,
                false
              )
            ) {
              animatedEager.push(idx);
            }
          }

          // Under prefersReducedMotion=true, every column starts statically at y='0%'
          assert.deepEqual(
            reducedMotionEager,
            [0, 1, 2],
            `Reduced-motion column ${colIdx} (${colCount} cols) must mark [0,1,2] eager`
          );
          assert.equal(
            isLandingPosterInitiallyVisible(colIdx, col.length, col.length, LANDING_EAGER_POSTERS_PER_COLUMN, true),
            false,
            `Reduced-motion column ${colIdx} second-half start (${col.length}) is offscreen and must be lazy`
          );

          // Under prefersReducedMotion=false, even columns start at 0% and odd columns start at -50%
          const expectedAnimated = colIdx % 2 === 0 ? [0, 1, 2] : [col.length, col.length + 1, col.length + 2];
          assert.deepEqual(animatedEager, expectedAnimated);
        });
      }

      // Verify Landing.tsx passes prefersReducedMotion into isLandingPosterInitiallyVisible
      const landingSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/Landing.tsx'), 'utf8');
      assert.equal(landingSrc.includes('Boolean(prefersReducedMotion)'), true);
    });

    it('H5. protects description, release_date, first_air_date, and trailer from empty/null/whitespace overwrites in mergeHeroEnrichedItem', () => {
      const baseItem = {
        id: 950,
        source: 'anilist',
        media_type: 'anime',
        title: 'Base Anime Title',
        name: 'Base Anime Name',
        backdrop_path: 'https://s4.anilist.co/banner/950.jpg',
        poster_path: 'https://s4.anilist.co/cover/950.jpg',
        overview: 'Base overview text',
        description: 'Base rich description text',
        release_date: '2024-04-01',
        first_air_date: '2024-04-01',
        trailer: 'yt-base-trailer',
        logo_path: 'https://image.tmdb.org/t/p/w500/base-logo.png',
      };

      // All empty/null/undefined/whitespace values must preserve base fields
      for (const badVal of [null, undefined, '', '   ']) {
        const merged = mergeHeroEnrichedItem(baseItem, {
          id: 950,
          description: badVal,
          release_date: badVal,
          first_air_date: badVal,
          trailer: badVal,
          overview: badVal,
          backdrop_path: badVal,
          poster_path: badVal,
          title: badVal,
          name: badVal,
          logo_path: badVal,
        });

        assert.equal(merged.description, 'Base rich description text');
        assert.equal(merged.release_date, '2024-04-01');
        assert.equal(merged.first_air_date, '2024-04-01');
        assert.equal(merged.trailer, 'yt-base-trailer');
        assert.equal(merged.overview, 'Base overview text');
        assert.equal(merged.backdrop_path, 'https://s4.anilist.co/banner/950.jpg');
        assert.equal(merged.poster_path, 'https://s4.anilist.co/cover/950.jpg');
        assert.equal(merged.title, 'Base Anime Title');
        assert.equal(merged.name, 'Base Anime Name');
        assert.equal(merged.logo_path, 'https://image.tmdb.org/t/p/w500/base-logo.png');
      }

      // Valid non-empty string values MUST still apply normally
      const updated = mergeHeroEnrichedItem(baseItem, {
        id: 950,
        description: 'Updated description from details',
        release_date: '2024-05-15',
        first_air_date: '2024-05-12',
        trailer: 'yt-updated-trailer',
      });
      assert.equal(updated.description, 'Updated description from details');
      assert.equal(updated.release_date, '2024-05-15');
      assert.equal(updated.first_air_date, '2024-05-12');
      assert.equal(updated.trailer, 'yt-updated-trailer');
    });

    it('H6. enforces PriorityTaskQueue disposed lifecycle safety across running tasks, hidden BACKGROUND work, repeated dispose(), and sibling queues', async () => {
      const originalDocument = (globalThis as any).document;
      let hidden = true;
      let addedListeners = 0;
      let removedListeners = 0;
      let activeHandler: (() => void) | null = null;

      (globalThis as any).document = {
        get hidden() { return hidden; },
        addEventListener(event: string, fn: () => void) {
          if (event === 'visibilitychange') {
            addedListeners++;
            activeHandler = fn;
          }
        },
        removeEventListener(event: string, fn: () => void) {
          if (event === 'visibilitychange' && activeHandler === fn) {
            removedListeners++;
            activeHandler = null;
          }
        },
      };

      try {
        const disposedQueue = new PriorityTaskQueue({ maxConcurrency: 1, pauseBackgroundWhenHidden: true });
        const siblingQueue = new PriorityTaskQueue({ maxConcurrency: 1, pauseBackgroundWhenHidden: true });

        let releaseRunning!: () => void;
        const runningGate = new Promise<void>((resolve) => {
          releaseRunning = resolve;
        });

        let queuedBgExecuted = false;
        let siblingBgExecuted = false;

        // 1. Start a HERO task (runs immediately even when hidden) + enqueue a BACKGROUND task on disposedQueue
        const runningPromise = disposedQueue.enqueue(
          async () => {
            await runningGate;
            return 'running-settled-cleanly';
          },
          { priority: RequestPriority.HERO, key: 'running-task' }
        );
        const queuedBgPromise = disposedQueue.enqueue(
          async () => {
            queuedBgExecuted = true;
            return 'should-never-run';
          },
          { priority: RequestPriority.BACKGROUND, key: 'queued-bg-task' }
        );

        // Also enqueue a hidden BACKGROUND task on siblingQueue to verify isolation
        const siblingBgPromise = siblingQueue.enqueue(
          async () => {
            siblingBgExecuted = true;
            return 'sibling-ok';
          },
          { priority: RequestPriority.BACKGROUND, key: 'sibling-bg' }
        );

        await new Promise((r) => setTimeout(r, 15));
        assert.equal(addedListeners, 1, 'Shared visibility listener should be active for siblingQueue');
        assert.equal(getActiveVisibilityListenerCountForTests(), 1);

        // 2. Dispose disposedQueue while running task is still active and BACKGROUND task is queued
        disposedQueue.dispose();
        assert.equal(disposedQueue.isDisposed(), true);

        // Repeated dispose() must be completely safe / idempotent
        disposedQueue.dispose();
        disposedQueue.dispose();

        // Queued task on disposedQueue must settle cleanly (reject with QueueDisposedError, never hang)
        await assert.rejects(
          queuedBgPromise,
          (err: unknown) => err instanceof QueueDisposedError,
          'Queued task on disposed queue must reject with QueueDisposedError'
        );
        assert.equal(queuedBgExecuted, false);

        // New enqueue() after dispose() must reject cleanly without re-registering listeners
        await assert.rejects(
          disposedQueue.enqueue(async () => 'nope', { priority: RequestPriority.BACKGROUND }),
          (err: unknown) => err instanceof QueueDisposedError
        );

        // 3. Finish the already-running task after disposal:
        //    - its promise settles cleanly
        //    - finishing it does NOT restart processNext() or re-register visibility listener
        releaseRunning();
        const runningResult = await runningPromise;
        assert.equal(runningResult, 'running-settled-cleanly');

        // 4. Sibling active queue must still hold the shared listener and wake cleanly when visible
        assert.equal(getActiveVisibilityListenerCountForTests(), 1, 'Sibling active queue must keep shared listener alive');
        assert.equal(siblingBgExecuted, false);

        hidden = false;
        activeHandler?.();
        const siblingResult = await siblingBgPromise;
        assert.equal(siblingResult, 'sibling-ok');
        assert.equal(siblingBgExecuted, true);
        assert.equal(getActiveVisibilityListenerCountForTests(), 0, 'Shared listener must detach cleanly once all active queues finish');
        assert.equal(removedListeners, 1);

        // 5. Verify disposing a solo queue with paused hidden BACKGROUND work detaches listener cleanly -> 0
        hidden = true;
        const soloQueue = new PriorityTaskQueue({ maxConcurrency: 1, pauseBackgroundWhenHidden: true });
        const soloBg = soloQueue.enqueue(async () => 'solo', { priority: RequestPriority.BACKGROUND });
        assert.equal(getActiveVisibilityListenerCountForTests(), 1);

        soloQueue.dispose();
        await assert.rejects(soloBg, (err: unknown) => err instanceof QueueDisposedError);
        assert.equal(
          getActiveVisibilityListenerCountForTests(),
          0,
          'Disposing solo paused queue must detach visibility listener immediately'
        );

        siblingQueue.dispose();
      } finally {
        (globalThis as any).document = originalDocument;
      }
    });
  });
});
