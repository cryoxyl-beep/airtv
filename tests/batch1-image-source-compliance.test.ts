import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import {
  enrichAnimeArtwork,
  fetchAnimeDetails,
  fetchTrendingAnime,
  resetAnilistClientCache,
} from '../src/api/anilist.js';
import { resetFribbClientCache } from '../src/api/fribb.js';
import {
  getSeedItem,
  IMAGE_BASE_URL,
  IMAGE_BASE_URL_W500,
  resetTmdbClientCache,
  setSeedItem,
} from '../src/api/tmdb.js';
import { indexedDbCache } from '../src/lib/cache/indexedDbCache.js';
import {
  formatTmdbImageUrl,
  getAnilistLandscapeCandidates,
  getAnilistPortraitCandidates,
  getLandscapeImageCandidates,
  getPortraitImageCandidates,
  hasDisplayableCardArtwork,
  resolveNextFallbackIndex,
  sanitizeAnimeArtworkFields,
} from '../src/utils/artwork.js';
import { mergeHeroEnrichedItem } from '../src/utils/homeLoader.js';
import { RequestPriority } from '../src/utils/networkPriority.js';
import Row from '../src/components/Row.js';
import Hero from '../src/components/Hero.js';
import WatchPageContent from '../src/components/WatchPage.js';

const originalFetch = globalThis.fetch;
const originalWindow = (globalThis as any).window;

function createJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
}

function installMockBrowserGlobals() {
  const localStorage = createMemoryStorage();
  const sessionStorage = createMemoryStorage();
  (globalThis as any).localStorage = localStorage;
  (globalThis as any).sessionStorage = sessionStorage;
  (globalThis as any).window = {
    localStorage,
    sessionStorage,
    innerWidth: 1440,
    location: { origin: 'https://miyoro.test' },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
  };
  return { localStorage, sessionStorage };
}

describe('MIYORO Batch 1 — Strict Image-Source Compliance', () => {
  beforeEach(async () => {
    resetAnilistClientCache();
    resetFribbClientCache();
    resetTmdbClientCache();
    await indexedDbCache.clearAll();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) {
      delete (globalThis as any).window;
      delete (globalThis as any).localStorage;
      delete (globalThis as any).sessionStorage;
    } else {
      (globalThis as any).window = originalWindow;
    }
    resetAnilistClientCache();
    resetFribbClientCache();
    resetTmdbClientCache();
  });

  it('1. Anime enrichment keeps AniList poster_path and AniList backdrop_path unchanged while resolving TMDB ID and HD clear logo', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('anime-list-mini.json')) {
        return createJsonResponse([
          { anilist_id: 21459, themoviedb_id: { tv: 65930 }, type: 'TV' },
        ]);
      }
      if (url.startsWith('/api/tmdb/tv/65930')) {
        return createJsonResponse({
          id: 65930,
          poster_path: '/tmdb-mha-poster-forbidden.jpg',
          backdrop_path: '/tmdb-mha-backdrop-forbidden.jpg',
          images: {
            logos: [
              { iso_639_1: 'en', file_path: '/tmdb-mha-clear-logo.png', vote_average: 9.8 },
            ],
          },
        });
      }
      return createJsonResponse({ results: [] });
    }) as typeof fetch;

    const baseAnime = {
      id: 21459,
      source: 'anilist',
      media_type: 'anime',
      title: 'My Hero Academia',
      coverImage: {
        extraLarge: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx21459-xl.jpg',
        large: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx21459-lg.jpg',
      },
      anilist_poster_path: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx21459-xl.jpg',
      poster_path: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx21459-xl.jpg',
      backdrop_path: 'https://s4.anilist.co/file/anilistcdn/media/anime/banner/21459-banner.jpg',
      tmdb_enriched: false,
    };

    const enriched = await enrichAnimeArtwork(baseAnime, { priority: RequestPriority.HERO });

    assert.equal(enriched.tmdb_enriched, true);
    assert.equal(enriched.tmdb_id, 65930);
    assert.equal(enriched.tmdb_type, 'tv');
    assert.equal(
      enriched.logo_path,
      'https://image.tmdb.org/t/p/w500/tmdb-mha-clear-logo.png',
      'TMDB HD clear logo must still resolve for anime'
    );
    assert.equal(
      enriched.poster_path,
      'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx21459-xl.jpg',
      'Anime poster_path must stay AniList cover after enrichment'
    );
    assert.equal(
      enriched.backdrop_path,
      'https://s4.anilist.co/file/anilistcdn/media/anime/banner/21459-banner.jpg',
      'Anime backdrop_path must stay AniList banner after enrichment'
    );
    assert.equal(
      String(enriched.poster_path).includes('tmdb'),
      false
    );
    assert.equal(
      String(enriched.backdrop_path).includes('tmdb'),
      false
    );
  });

  it('2. Anime without bannerImage uses AniList cover fallback for landscape artwork and never uses TMDB backdrop', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('anime-list-mini.json')) {
        return createJsonResponse([
          { anilist_id: 98001, themoviedb_id: { tv: 88001 }, type: 'TV' },
        ]);
      }
      if (url.startsWith('/api/anilist')) {
        return createJsonResponse({
          data: {
            Page: {
              media: [
                {
                  id: 98001,
                  title: { english: 'No Banner Anime', romaji: 'No Banner Anime' },
                  coverImage: {
                    extraLarge: 'https://s4.anilist.co/cover/98001-xl.jpg',
                    large: 'https://s4.anilist.co/cover/98001-lg.jpg',
                  },
                  bannerImage: null,
                  format: 'TV',
                  averageScore: 84,
                },
              ],
            },
          },
        });
      }
      if (url.startsWith('/api/tmdb/tv/88001')) {
        return createJsonResponse({
          id: 88001,
          poster_path: '/tmdb-88001-poster.jpg',
          backdrop_path: '/tmdb-88001-backdrop.jpg',
          images: {
            logos: [{ iso_639_1: 'en', file_path: '/tmdb-88001-logo.png', vote_average: 8.5 }],
          },
        });
      }
      return createJsonResponse({ results: [] });
    }) as typeof fetch;

    const catalog = await fetchTrendingAnime(5, true);
    assert.equal(catalog.results.length, 1);
    const initial = catalog.results[0];
    assert.equal(initial.backdrop_path, 'https://s4.anilist.co/cover/98001-xl.jpg');
    assert.equal(initial.poster_path, 'https://s4.anilist.co/cover/98001-xl.jpg');

    const enriched = await enrichAnimeArtwork(initial);
    assert.equal(enriched.backdrop_path, 'https://s4.anilist.co/cover/98001-xl.jpg');
    assert.equal(enriched.poster_path, 'https://s4.anilist.co/cover/98001-xl.jpg');
    assert.equal(enriched.tmdb_id, 88001);
    assert.equal(enriched.logo_path, 'https://image.tmdb.org/t/p/w500/tmdb-88001-logo.png');

    const landscapeCandidates = getLandscapeImageCandidates(enriched);
    assert.deepEqual(landscapeCandidates, [
      'https://s4.anilist.co/cover/98001-xl.jpg',
      'https://s4.anilist.co/cover/98001-lg.jpg',
    ]);
  });

  it('3. Top 10 Trending Anime uses original AniList cover artwork even after enrichment and seedItemStore hydration', async () => {
    const anilistCover = 'https://s4.anilist.co/cover/top10-anime-original.jpg';
    const anilistBanner = 'https://s4.anilist.co/banner/top10-anime-banner.jpg';

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('anime-list-mini.json')) {
        return createJsonResponse([
          { anilist_id: 98002, themoviedb_id: { tv: 88002 }, type: 'TV' },
        ]);
      }
      if (url.startsWith('/api/tmdb/tv/88002')) {
        return createJsonResponse({
          id: 88002,
          poster_path: '/tmdb-88002-clean-poster.jpg',
          backdrop_path: '/tmdb-88002-backdrop.jpg',
          images: { logos: [] },
        });
      }
      if (url.startsWith('/api/anilist')) {
        return createJsonResponse({
          data: {
            Page: {
              media: [
                {
                  id: 98002,
                  title: { english: 'Top 10 Anime Title', romaji: 'Top 10 Anime Title' },
                  coverImage: { extraLarge: anilistCover },
                  bannerImage: anilistBanner,
                  format: 'TV',
                  averageScore: 90,
                },
              ],
            },
          },
        });
      }
      return createJsonResponse({ results: [] });
    }) as typeof fetch;

    // Enrich first so seedItemStore is populated
    const firstFetch = await fetchTrendingAnime(1, false);
    assert.equal(firstFetch.results[0].poster_path, anilistCover);

    // Re-fetch via fast catalog path (hydrating from seedItemStore)
    const secondFetch = await fetchTrendingAnime(1, true);
    const hydrated = secondFetch.results[0];
    assert.equal(hydrated.poster_path, anilistCover);
    assert.equal(hydrated.anilist_poster_path, anilistCover);

    // Render Top 10 Row via SSR and assert rendered <img src> is the original AniList cover
    const html = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(Row, {
          title: 'Top 10 Anime',
          items: [hydrated],
          isTop10: true,
        })
      )
    );
    assert.ok(html.includes(anilistCover), 'Top 10 anime card must render original AniList cover');
    assert.equal(html.includes('image.tmdb.org'), false, 'Top 10 anime card must never render TMDB URL');
  });

  it('4. Re-normalizing an anime after seedItemStore hydration does not introduce TMDB artwork (even if seedItemStore was previously contaminated)', async () => {
    const anilistCover = 'https://s4.anilist.co/cover/98003-xl.jpg';
    const anilistBanner = 'https://s4.anilist.co/banner/98003-banner.jpg';

    // Simulate a legacy contaminated seedItemStore entry from pre-Batch-1 code
    setSeedItem('anime', 98003, {
      id: 98003,
      source: 'anilist',
      media_type: 'anime',
      tmdb_id: 88003,
      tmdb_type: 'tv',
      tmdb_enriched: true,
      title: 'Contaminated Seed Anime',
      coverImage: { extraLarge: anilistCover },
      anilist_poster_path: anilistCover,
      poster_path: '/legacy-tmdb-poster.jpg',
      backdrop_path: '/legacy-tmdb-backdrop.jpg',
      logo_path: 'https://image.tmdb.org/t/p/w500/valid-logo-88003.png',
      anilist_raw: {
        id: 98003,
        coverImage: { extraLarge: anilistCover },
        bannerImage: anilistBanner,
        relations: { edges: [] },
      },
    });

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/anilist')) {
        return createJsonResponse({
          data: {
            Page: {
              media: [
                {
                  id: 98003,
                  title: { english: 'Contaminated Seed Anime' },
                  coverImage: { extraLarge: anilistCover },
                  bannerImage: anilistBanner,
                  format: 'TV',
                },
              ],
            },
          },
        });
      }
      return createJsonResponse({ results: [] });
    }) as typeof fetch;

    // 1. Fast catalog path re-normalizes using seedItemStore
    const catalogRes = await fetchTrendingAnime(1, true);
    assert.equal(catalogRes.results[0].poster_path, anilistCover);
    assert.equal(catalogRes.results[0].backdrop_path, anilistBanner);
    assert.equal(
      catalogRes.results[0].logo_path,
      'https://image.tmdb.org/t/p/w500/valid-logo-88003.png'
    );

    // 2. fetchAnimeDetails fast-path returns sanitized artwork and cleans seedItemStore
    const detailRes = await fetchAnimeDetails(98003);
    assert.equal(detailRes.poster_path, anilistCover);
    assert.equal(detailRes.backdrop_path, anilistBanner);
    assert.equal(getSeedItem('anime', 98003)?.poster_path, anilistCover);
    assert.equal(getSeedItem('anime', 98003)?.backdrop_path, anilistBanner);
  });

  it('5. Pre-existing localStorage/IndexedDB tmdb_anime_v2_* entries containing old TMDB poster/backdrop paths cannot override AniList artwork', async () => {
    const { localStorage } = installMockBrowserGlobals();
    const anilistCover = 'https://s4.anilist.co/cover/98004-xl.jpg';
    const anilistBanner = 'https://s4.anilist.co/banner/98004-banner.jpg';

    // Inject legacy contaminated tmdb_anime_v2 cache entry in localStorage
    localStorage.setItem(
      'tmdb_anime_v2_tv_88004',
      JSON.stringify({
        poster_path: '/old-cached-tmdb-poster.jpg',
        backdrop_path: '/old-cached-tmdb-backdrop.jpg',
        logo_path: 'https://image.tmdb.org/t/p/w500/old-cached-logo-88004.png',
      })
    );

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('anime-list-mini.json')) {
        return createJsonResponse([
          { anilist_id: 98004, themoviedb_id: { tv: 88004 }, type: 'TV' },
        ]);
      }
      return createJsonResponse({ results: [] });
    }) as typeof fetch;

    const item = {
      id: 98004,
      source: 'anilist',
      media_type: 'anime',
      title: 'Legacy Cache Anime',
      coverImage: { extraLarge: anilistCover },
      anilist_poster_path: anilistCover,
      poster_path: anilistCover,
      backdrop_path: anilistBanner,
      tmdb_enriched: false,
    };

    const enriched = await enrichAnimeArtwork(item);
    assert.equal(enriched.tmdb_enriched, true);
    assert.equal(enriched.tmdb_id, 88004);
    assert.equal(enriched.poster_path, anilistCover);
    assert.equal(enriched.backdrop_path, anilistBanner);
    assert.equal(
      enriched.logo_path,
      'https://image.tmdb.org/t/p/w500/old-cached-logo-88004.png',
      'Cached HD clear logo must still be read from tmdb_anime_v2_*'
    );
  });

  it('6. Unmapped anime never uses TMDB search/multi guessing during enrichment', async () => {
    let searchMultiCalls = 0;

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('anime-list-mini.json')) {
        return createJsonResponse([
          { anilist_id: 111111, themoviedb_id: { tv: 222222 }, type: 'TV' },
        ]);
      }
      if (url.includes('/api/tmdb/search/multi')) {
        searchMultiCalls++;
        return createJsonResponse({
          results: [
            {
              id: 77777,
              media_type: 'tv',
              poster_path: '/wrong-show-poster.jpg',
              backdrop_path: '/wrong-show-backdrop.jpg',
            },
          ],
        });
      }
      return createJsonResponse({ results: [] });
    }) as typeof fetch;

    const unmapped = {
      id: 98005,
      source: 'anilist',
      media_type: 'anime',
      title: 'Brand New Original Anime',
      poster_path: 'https://s4.anilist.co/cover/98005.jpg',
      backdrop_path: 'https://s4.anilist.co/banner/98005.jpg',
      tmdb_enriched: false,
    };

    const enriched = await enrichAnimeArtwork(unmapped);
    assert.equal(searchMultiCalls, 0, 'enrichAnimeArtwork must never call TMDB search/multi');
    assert.equal(enriched.tmdb_enriched, true);
    assert.equal(enriched.tmdb_id, undefined);
    assert.equal(enriched.poster_path, 'https://s4.anilist.co/cover/98005.jpg');
    assert.equal(enriched.backdrop_path, 'https://s4.anilist.co/banner/98005.jpg');
  });

  it('7. Movies and TV series continue using TMDB posters and backdrops normally and reject AniList URLs', () => {
    const movie = {
      id: 550,
      media_type: 'movie',
      title: 'Fight Club',
      poster_path: '/pB8BM7pdSp6B6Ih7QZ4DrQ3PmJK.jpg',
      backdrop_path: '/hZkgoQYus5vegHoetLkCJzb17zJ.jpg',
    };
    const tvShow = {
      id: 1396,
      media_type: 'tv',
      name: 'Breaking Bad',
      poster_path: '/ztkUQFLlC19CCMYHW9o1zWhJRNq.jpg',
      backdrop_path: '/tsRy63Mu5cu8etL1X7ZLyf7UP1M.jpg',
    };

    assert.deepEqual(
      getLandscapeImageCandidates(movie, {
        tmdbBackdropBaseUrl: IMAGE_BASE_URL_W500,
        tmdbPosterBaseUrl: IMAGE_BASE_URL_W500,
      }),
      [
        `${IMAGE_BASE_URL_W500}/hZkgoQYus5vegHoetLkCJzb17zJ.jpg`,
        `${IMAGE_BASE_URL_W500}/pB8BM7pdSp6B6Ih7QZ4DrQ3PmJK.jpg`,
      ]
    );

    assert.deepEqual(
      getPortraitImageCandidates(tvShow, {
        tmdbPosterBaseUrl: IMAGE_BASE_URL_W500,
        tmdbBackdropBaseUrl: IMAGE_BASE_URL_W500,
      }),
      [
        `${IMAGE_BASE_URL_W500}/ztkUQFLlC19CCMYHW9o1zWhJRNq.jpg`,
        `${IMAGE_BASE_URL_W500}/tsRy63Mu5cu8etL1X7ZLyf7UP1M.jpg`,
      ]
    );

    assert.equal(
      formatTmdbImageUrl('https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx1.jpg'),
      null,
      'Movie/TV formatter must reject AniList URLs'
    );
  });

  it('8. Hover preview merge, WatchPage, and Hero rendering keep AniList artwork stable for anime and TMDB artwork for movie/TV', () => {
    const baseAnime = {
      id: 98006,
      source: 'anilist',
      media_type: 'anime',
      title: 'Frieren',
      coverImage: {
        extraLarge: 'https://s4.anilist.co/cover/frieren-xl.jpg',
        large: 'https://s4.anilist.co/cover/frieren-lg.jpg',
      },
      anilist_poster_path: 'https://s4.anilist.co/cover/frieren-xl.jpg',
      poster_path: 'https://s4.anilist.co/cover/frieren-xl.jpg',
      backdrop_path: 'https://s4.anilist.co/banner/frieren-banner.jpg',
    };

    // Simulate contaminated detail payload trying to inject TMDB artwork during merge
    const mergedHero = mergeHeroEnrichedItem(baseAnime, {
      id: 98006,
      source: 'anilist',
      poster_path: '/contaminated-tmdb-poster.jpg',
      backdrop_path: '/contaminated-tmdb-backdrop.jpg',
      logo_path: 'https://image.tmdb.org/t/p/w500/frieren-logo.png',
      overview: 'Updated description',
    });

    assert.equal(mergedHero.poster_path, 'https://s4.anilist.co/cover/frieren-xl.jpg');
    assert.equal(mergedHero.backdrop_path, 'https://s4.anilist.co/banner/frieren-banner.jpg');
    assert.equal(mergedHero.logo_path, 'https://image.tmdb.org/t/p/w500/frieren-logo.png');

    // Simulate hover preview detail merge sanitization
    const hoverMerged = sanitizeAnimeArtworkFields(
      { ...baseAnime, poster_path: '/tmdb-hover.jpg', backdrop_path: '/tmdb-hover-bg.jpg' },
      baseAnime
    );
    assert.deepEqual(getLandscapeImageCandidates(hoverMerged, { type: 'anime' }), [
      'https://s4.anilist.co/banner/frieren-banner.jpg',
      'https://s4.anilist.co/cover/frieren-xl.jpg',
      'https://s4.anilist.co/cover/frieren-lg.jpg',
    ]);

    // SSR render Hero with anime slide
    const heroHtml = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(Hero, { items: [mergedHero], isActive: true })
      )
    );
    assert.ok(heroHtml.includes('https://s4.anilist.co/banner/frieren-banner.jpg'));
    assert.equal(heroHtml.includes('/contaminated-tmdb-backdrop.jpg'), false);

    // SSR render WatchPage with anime item (even if passed contaminated TMDB backdrop)
    const watchHtml = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(WatchPageContent, {
          item: {
            ...baseAnime,
            backdrop_path: '/contaminated-tmdb-backdrop.jpg',
            poster_path: '/contaminated-tmdb-poster.jpg',
          },
          type: 'anime',
        })
      )
    );
    assert.ok(watchHtml.includes('https://s4.anilist.co/cover/frieren-xl.jpg'));
    assert.equal(watchHtml.includes('/contaminated-tmdb-backdrop.jpg'), false);
    assert.equal(watchHtml.includes('image.tmdb.org/t/p/original/contaminated'), false);
  });

  it('9. Image load failure fallback chains stay strictly within the same provider and terminate cleanly without loops', () => {
    // Anime landscape failure chain: banner -> extraLarge -> large -> medium -> null (neutral placeholder)
    const animeItem = {
      id: 98007,
      source: 'anilist',
      media_type: 'anime',
      bannerImage: 'https://s4.anilist.co/banner/98007.jpg',
      coverImage: {
        extraLarge: 'https://s4.anilist.co/cover/98007-xl.jpg',
        large: 'https://s4.anilist.co/cover/98007-lg.jpg',
        medium: 'https://s4.anilist.co/cover/98007-md.jpg',
      },
      backdrop_path: '/should-be-ignored-tmdb.jpg',
      poster_path: 'https://image.tmdb.org/t/p/w500/should-be-ignored-tmdb.jpg',
    };

    const animeLandscape = getAnilistLandscapeCandidates(animeItem);
    assert.deepEqual(animeLandscape, [
      'https://s4.anilist.co/banner/98007.jpg',
      'https://s4.anilist.co/cover/98007-xl.jpg',
      'https://s4.anilist.co/cover/98007-lg.jpg',
      'https://s4.anilist.co/cover/98007-md.jpg',
    ]);
    assert.ok(animeLandscape.every((u) => !u.includes('tmdb')));

    // Bounded step-through terminates cleanly at null
    let idx: number | null = 0;
    const visited: string[] = [];
    while (idx !== null) {
      visited.push(animeLandscape[idx]);
      idx = resolveNextFallbackIndex(idx, animeLandscape.length);
    }
    assert.deepEqual(visited, animeLandscape);
    assert.equal(resolveNextFallbackIndex(null, animeLandscape.length), null);

    // Anime portrait failure chain: extraLarge -> large -> medium -> null
    const animePortrait = getAnilistPortraitCandidates(animeItem);
    assert.deepEqual(animePortrait, [
      'https://s4.anilist.co/cover/98007-xl.jpg',
      'https://s4.anilist.co/cover/98007-lg.jpg',
      'https://s4.anilist.co/cover/98007-md.jpg',
    ]);

    // Movie backdrop failure chain: TMDB backdrop -> TMDB poster -> null
    const movieItem = {
      id: 551,
      media_type: 'movie',
      backdrop_path: '/movie-551-backdrop.jpg',
      poster_path: '/movie-551-poster.jpg',
    };
    const movieLandscape = getLandscapeImageCandidates(movieItem, {
      tmdbBackdropBaseUrl: IMAGE_BASE_URL,
      tmdbPosterBaseUrl: IMAGE_BASE_URL,
    });
    assert.deepEqual(movieLandscape, [
      `${IMAGE_BASE_URL}/movie-551-backdrop.jpg`,
      `${IMAGE_BASE_URL}/movie-551-poster.jpg`,
    ]);
    assert.equal(resolveNextFallbackIndex(0, movieLandscape.length), 1);
    assert.equal(resolveNextFallbackIndex(1, movieLandscape.length), null);
  });

  it('10. Row.tsx preserves valid items missing landscape backdrops using same-provider fallbacks and avoids stuck skeletons when all items lack artwork', () => {
    // Anime with coverImage only (no bannerImage, no backdrop_path) + Movie with poster_path only (no backdrop_path)
    const animeCoverOnly = {
      id: 98008,
      source: 'anilist',
      media_type: 'anime',
      title: 'Cover Only Anime',
      coverImage: { extraLarge: 'https://s4.anilist.co/cover/98008.jpg' },
      poster_path: 'https://s4.anilist.co/cover/98008.jpg',
      backdrop_path: null,
    };
    const moviePosterOnly = {
      id: 552,
      media_type: 'movie',
      title: 'Poster Only Movie',
      poster_path: '/movie-552-poster.jpg',
      backdrop_path: null,
    };

    assert.equal(hasDisplayableCardArtwork(animeCoverOnly, false), true);
    assert.equal(hasDisplayableCardArtwork(moviePosterOnly, false), true);

    const populatedRowHtml = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(Row, {
          title: 'Mixed Fallback Row',
          items: [animeCoverOnly, moviePosterOnly],
          isTop10: false,
        })
      )
    );
    assert.ok(
      populatedRowHtml.includes('https://s4.anilist.co/cover/98008.jpg'),
      'Anime missing bannerImage must still render in landscape Row with AniList cover fallback'
    );
    assert.ok(
      populatedRowHtml.includes(`${IMAGE_BASE_URL_W500}/movie-552-poster.jpg`),
      'Movie missing backdrop_path must still render in landscape Row with TMDB poster fallback'
    );
    assert.equal(
      populatedRowHtml.includes('animate-pulse'),
      false,
      'Row with valid fallback items must not render loading skeletons'
    );

    // Non-empty items array where EVERY item lacks valid artwork must return empty markup (NOT stuck skeletons!)
    const invalidOnlyRowHtml = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(Row, {
          title: 'Invalid Artwork Row',
          items: [
            { id: 9991, source: 'anilist', media_type: 'anime', poster_path: '/forbidden-tmdb.jpg', backdrop_path: '/forbidden-tmdb-bg.jpg' },
            { id: 9992, media_type: 'movie', poster_path: null, backdrop_path: null },
          ],
          isTop10: false,
        })
      )
    );
    assert.equal(
      invalidOnlyRowHtml,
      '',
      'Row whose provided items all lack valid same-provider artwork must not remain stuck as skeletons'
    );
  });

  it('11. Card artwork URL remains identical before and after enrichAnimeArtwork resolves', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('anime-list-mini.json')) {
        return createJsonResponse([
          { anilist_id: 98009, themoviedb_id: { tv: 88009 }, type: 'TV' },
        ]);
      }
      if (url.startsWith('/api/tmdb/tv/88009')) {
        return createJsonResponse({
          id: 88009,
          poster_path: '/tmdb-88009-poster-swap.jpg',
          backdrop_path: '/tmdb-88009-backdrop-swap.jpg',
          images: {
            logos: [{ iso_639_1: 'en', file_path: '/tmdb-88009-logo.png', vote_average: 9.2 }],
          },
        });
      }
      return createJsonResponse({ results: [] });
    }) as typeof fetch;

    const initialAnime = {
      id: 98009,
      source: 'anilist',
      media_type: 'anime',
      title: 'Stable Artwork Anime',
      coverImage: { extraLarge: 'https://s4.anilist.co/cover/98009-xl.jpg' },
      anilist_poster_path: 'https://s4.anilist.co/cover/98009-xl.jpg',
      poster_path: 'https://s4.anilist.co/cover/98009-xl.jpg',
      backdrop_path: 'https://s4.anilist.co/banner/98009-banner.jpg',
      tmdb_enriched: false,
    };

    const initialLandscapeUrl = getLandscapeImageCandidates(initialAnime)[0];
    const initialPortraitUrl = getPortraitImageCandidates(initialAnime)[0];

    const enrichedAnime = await enrichAnimeArtwork(initialAnime);

    const postEnrichmentLandscapeUrl = getLandscapeImageCandidates(enrichedAnime)[0];
    const postEnrichmentPortraitUrl = getPortraitImageCandidates(enrichedAnime)[0];

    assert.equal(postEnrichmentLandscapeUrl, initialLandscapeUrl);
    assert.equal(postEnrichmentPortraitUrl, initialPortraitUrl);
    assert.equal(enrichedAnime.logo_path, 'https://image.tmdb.org/t/p/w500/tmdb-88009-logo.png');
  });
});
