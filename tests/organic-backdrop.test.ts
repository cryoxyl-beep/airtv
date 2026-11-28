import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CACHE_DB_NAME,
  CACHE_STORE_NAME,
  indexedDbCache,
} from '../src/lib/cache/indexedDbCache';
import {
  FRIBB_CACHE_KEY,
  resetFribbClientCache,
} from '../src/api/fribb';
import {
  IMAGE_BASE_URL,
  IMAGE_BASE_URL_W500,
  IMAGE_BASE_URL_W780,
  buildTmdbBackdropUrl,
  extractBestLogoPath,
  extractBestOrganicBackdropPath,
  fetchDetails,
  fetchTVSeason,
  fetchTmdbOrganicImages,
  fetchTrending,
  getCachedLogo,
  getCachedOrganicBackdrop,
  getSyncItemTmdbTarget,
  hasCachedLogoEntry,
  isValidTmdbBackdropRecord,
  markOrganicBackdropFailed,
  normalizeTmdbBackdropRecord,
  resetTmdbClientCache,
  resolveItemTmdbTarget,
  resolveLogo,
  resolveOrganicBackdrop,
  selectBestOrganicBackdrop,
} from '../src/api/tmdb';
import { buildAnimeEpisodeList } from '../src/api/animeResolver';
import { resetTvdbClientCache } from '../src/api/tvdb';
import { validateTmdbRequest } from '../api/_lib/tmdb';

/**
 * In-memory IDBFactory mock for testing L2 IndexedDB persistence and stale-while-revalidate.
 */
function createMockIdbFactory() {
  const databases = new Map<
    string,
    {
      version: number;
      stores: Map<string, { keyPath: string; indexes: Set<string>; records: Map<string, any> }>;
    }
  >();

  const factory: IDBFactory & {
    __inspectStore: (storeName?: string) => Map<string, any>;
  } = {
    cmp: (a: any, b: any) => (a < b ? -1 : a > b ? 1 : 0),
    databases: async () =>
      Array.from(databases.entries()).map(([name, db]) => ({ name, version: db.version })),
    deleteDatabase: (name: string) => {
      databases.delete(name);
      const req: any = { result: undefined, error: null, onsuccess: null, onerror: null };
      queueMicrotask(() => req.onsuccess?.({ target: req }));
      return req as IDBOpenDBRequest;
    },
    open: (name: string, version = 1) => {
      const req: any = {
        result: null,
        error: null,
        transaction: null,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null,
      };

      queueMicrotask(() => {
        let dbEntry = databases.get(name);
        const needsUpgrade = !dbEntry || dbEntry.version < version;
        if (!dbEntry) {
          dbEntry = { version, stores: new Map() };
          databases.set(name, dbEntry);
        } else if (needsUpgrade) {
          dbEntry.version = version;
        }

        const createObjectStoreWrapper = (storeName: string, tx?: any) => {
          const storeData = dbEntry!.stores.get(storeName);
          if (!storeData) {
            throw new Error(`ObjectStore ${storeName} not found`);
          }

          return {
            name: storeName,
            keyPath: storeData.keyPath,
            indexNames: {
              contains: (idxName: string) => storeData.indexes.has(idxName),
              length: storeData.indexes.size,
              item: (i: number) => Array.from(storeData.indexes)[i] ?? null,
            },
            createIndex: (idxName: string) => {
              storeData.indexes.add(idxName);
              return {} as IDBIndex;
            },
            get: (key: string) => {
              const getReq: any = { result: undefined, error: null, onsuccess: null, onerror: null };
              queueMicrotask(() => {
                const found = storeData.records.get(key);
                getReq.result = found !== undefined ? structuredClone(found) : undefined;
                getReq.onsuccess?.({ target: getReq });
              });
              return getReq as IDBRequest;
            },
            getAll: () => {
              const allReq: any = { result: [], error: null, onsuccess: null, onerror: null };
              queueMicrotask(() => {
                allReq.result = Array.from(storeData.records.values()).map((v) =>
                  structuredClone(v)
                );
                allReq.onsuccess?.({ target: allReq });
              });
              return allReq as IDBRequest;
            },
            put: (value: any) => {
              const putReq: any = { result: undefined, error: null, onsuccess: null, onerror: null };
              const cloned = structuredClone(value);
              const primaryKey = cloned[storeData.keyPath];
              storeData.records.set(String(primaryKey), cloned);
              queueMicrotask(() => {
                putReq.result = primaryKey;
                putReq.onsuccess?.({ target: putReq });
              });
              return putReq as IDBRequest;
            },
            delete: (key: string) => {
              const delReq: any = { result: undefined, error: null, onsuccess: null, onerror: null };
              storeData.records.delete(String(key));
              queueMicrotask(() => {
                delReq.onsuccess?.({ target: delReq });
              });
              return delReq as IDBRequest;
            },
            clear: () => {
              const clearReq: any = { result: undefined, error: null, onsuccess: null, onerror: null };
              storeData.records.clear();
              queueMicrotask(() => {
                clearReq.onsuccess?.({ target: clearReq });
              });
              return clearReq as IDBRequest;
            },
          };
        };

        const dbInstance: any = {
          name,
          version: dbEntry.version,
          onversionchange: null,
          onclose: null,
          objectStoreNames: {
            contains: (sName: string) => dbEntry!.stores.has(sName),
            length: dbEntry.stores.size,
            item: (i: number) => Array.from(dbEntry!.stores.keys())[i] ?? null,
          },
          createObjectStore: (sName: string, opts?: { keyPath?: string }) => {
            const keyPath = opts?.keyPath || 'id';
            dbEntry!.stores.set(sName, {
              keyPath,
              indexes: new Set(),
              records: new Map(),
            });
            return createObjectStoreWrapper(sName);
          },
          transaction: (storeName: string | string[], mode: IDBTransactionMode = 'readonly') => {
            const targetStore = Array.isArray(storeName) ? storeName[0] : storeName;
            const tx: any = {
              mode,
              error: null,
              _aborted: false,
              oncomplete: null,
              onerror: null,
              onabort: null,
              objectStore: (sName: string) => createObjectStoreWrapper(sName || targetStore, tx),
            };
            setTimeout(() => {
              if (!tx._aborted) {
                tx.oncomplete?.({ target: tx });
              }
            }, 2);
            return tx as IDBTransaction;
          },
          close: () => {
            dbInstance.onclose?.();
          },
        };

        req.result = dbInstance;
        if (needsUpgrade) {
          req.transaction = {
            objectStore: (sName: string) => createObjectStoreWrapper(sName),
          };
          req.onupgradeneeded?.({ target: req });
          req.transaction = null;
        }
        req.onsuccess?.({ target: req });
      });

      return req as IDBOpenDBRequest;
    },
    __inspectStore: (storeName = CACHE_STORE_NAME) => {
      const db = databases.get(CACHE_DB_NAME);
      return db?.stores.get(storeName)?.records ?? new Map();
    },
  };

  return factory;
}

test('1 & 2 & 9 & 10. Movie and TV organic backdrop selection routes through /api/tmdb/{movie|tv}/{id}/images?include_image_language=en%2Cnull and never calls api.themoviedb.org directly', async () => {
  const idb = createMockIdbFactory();
  indexedDbCache.resetRuntimeState();
  indexedDbCache.configure({ idbFactory: idb });
  resetTmdbClientCache();

  const originalFetch = globalThis.fetch;
  const calledUrls: string[] = [];

  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calledUrls.push(url);
      assert.equal(url.includes('api.themoviedb.org'), false, 'Never call TMDB directly from browser');

      // Verify backend proxy validator accepts this exact proxy request
      const parsed = new URL(url, 'https://miyoro.me');
      const validation = validateTmdbRequest(parsed.pathname, parsed.searchParams, url);
      assert.equal(validation.routeName, 'media-assets', `Proxy validator rejected ${url}`);

      if (url === '/api/tmdb/movie/27205/images?include_image_language=en%2Cnull') {
        return new Response(
          JSON.stringify({
            id: 27205,
            backdrops: [
              {
                file_path: '/inception_en_backdrop.jpg',
                width: 1920,
                height: 1080,
                aspect_ratio: 1.778,
                iso_639_1: 'en',
                vote_average: 8.8,
                vote_count: 14,
              },
            ],
            logos: [
              {
                file_path: '/inception_logo.png',
                iso_639_1: 'en',
                vote_average: 9.0,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url === '/api/tmdb/tv/1396/images?include_image_language=en%2Cnull') {
        return new Response(
          JSON.stringify({
            id: 1396,
            backdrops: [
              {
                file_path: '/breaking_bad_en_backdrop.jpg',
                width: 3840,
                height: 2160,
                aspect_ratio: 1.778,
                iso_639_1: 'en',
                vote_average: 9.2,
                vote_count: 25,
              },
            ],
            logos: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    const movieItem = { id: 27205, media_type: 'movie', title: 'Inception' };
    const movieBackdrop = await resolveOrganicBackdrop(movieItem);
    assert.equal(movieBackdrop, `${IMAGE_BASE_URL_W780}/inception_en_backdrop.jpg`);
    assert.equal(getCachedOrganicBackdrop(movieItem), `${IMAGE_BASE_URL_W780}/inception_en_backdrop.jpg`);
    assert.equal(getCachedOrganicBackdrop(movieItem, 'w1280'), 'https://image.tmdb.org/t/p/w1280/inception_en_backdrop.jpg');

    const tvItem = { id: 1396, media_type: 'tv', name: 'Breaking Bad' };
    const tvBackdrop = await resolveOrganicBackdrop(tvItem);
    assert.equal(tvBackdrop, `${IMAGE_BASE_URL_W780}/breaking_bad_en_backdrop.jpg`);

    assert.deepEqual(calledUrls, [
      '/api/tmdb/movie/27205/images?include_image_language=en%2Cnull',
      '/api/tmdb/tv/1396/images?include_image_language=en%2Cnull',
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    resetTmdbClientCache();
  }
});

test('3 & 4 & 5 & 6. English backdrop preference, language-neutral backdrop support, empty backdrop arrays, and invalid record filtering', () => {
  // 3. English-language backdrop preference over language-neutral and other languages
  const englishPreferred = selectBestOrganicBackdrop([
    {
      file_path: '/clean_neutral.jpg',
      width: 3840,
      height: 2160,
      aspect_ratio: 1.778,
      iso_639_1: null,
      vote_average: 9.9,
      vote_count: 100,
    },
    {
      file_path: '/english_titled_backdrop.jpg',
      width: 1920,
      height: 1080,
      aspect_ratio: 1.778,
      iso_639_1: 'en',
      vote_average: 6.5,
      vote_count: 3,
    },
  ]);
  assert.ok(englishPreferred);
  assert.equal(englishPreferred.file_path, '/english_titled_backdrop.jpg');

  // Among multiple English backdrops, highest scored 16:9 HD image wins deterministically
  const bestEnglish = selectBestOrganicBackdrop([
    {
      file_path: '/en_low_vote.jpg',
      width: 1280,
      height: 720,
      aspect_ratio: 1.778,
      iso_639_1: 'en',
      vote_average: 5.1,
      vote_count: 1,
    },
    {
      file_path: '/en_high_quality.jpg',
      width: 1920,
      height: 1080,
      aspect_ratio: 1.778,
      iso_639_1: 'en',
      vote_average: 8.9,
      vote_count: 18,
    },
  ]);
  assert.equal(bestEnglish?.file_path, '/en_high_quality.jpg');

  // 4. Language-neutral backdrop support when no English backdrop exists
  const neutralSelected = selectBestOrganicBackdrop([
    {
      file_path: '/fr_backdrop.jpg',
      width: 1920,
      height: 1080,
      aspect_ratio: 1.778,
      iso_639_1: 'fr',
      vote_average: 9.0,
      vote_count: 20,
    },
    {
      file_path: '/neutral_backdrop.jpg',
      width: 1920,
      height: 1080,
      aspect_ratio: 1.778,
      iso_639_1: null,
      vote_average: 7.5,
      vote_count: 5,
    },
  ]);
  assert.equal(neutralSelected?.file_path, '/neutral_backdrop.jpg');

  // 5. Empty backdrop arrays
  assert.equal(selectBestOrganicBackdrop([]), null);
  assert.equal(selectBestOrganicBackdrop(null), null);
  assert.equal(selectBestOrganicBackdrop(undefined), null);
  assert.equal(extractBestOrganicBackdropPath([]), null);

  // 6. Invalid image records rejected
  const invalidCandidates = [
    null,
    undefined,
    {},
    // Missing or malformed file_path
    { file_path: '', width: 1920, height: 1080, aspect_ratio: 1.778 },
    { file_path: 'no_leading_slash.jpg', width: 1920, height: 1080, aspect_ratio: 1.778 },
    { file_path: '/bad_extension.gif', width: 1920, height: 1080, aspect_ratio: 1.778 },
    { file_path: 'https://evil.example.com/x.jpg', width: 1920, height: 1080, aspect_ratio: 1.778 },
    // Portrait dimensions (width <= height)
    { file_path: '/portrait_poster.jpg', width: 1000, height: 1500, aspect_ratio: 0.667 },
    // Below minimum landscape resolution (< 720x400)
    { file_path: '/tiny_thumb.jpg', width: 640, height: 360, aspect_ratio: 1.778 },
    // Aspect ratio outside landscape bounds [1.5, 2.1]
    { file_path: '/ultra_narrow.jpg', width: 2400, height: 800, aspect_ratio: 3.0 },
  ];

  for (const invalid of invalidCandidates) {
    assert.equal(isValidTmdbBackdropRecord(invalid), false);
    assert.equal(normalizeTmdbBackdropRecord(invalid), null);
  }
  assert.equal(selectBestOrganicBackdrop(invalidCandidates), null);

  // URL builder prevents malformed paths or duplicate base prefixes
  assert.equal(buildTmdbBackdropUrl(null), null);
  assert.equal(buildTmdbBackdropUrl('invalid.jpg'), null);
  assert.equal(
    buildTmdbBackdropUrl('/valid_path.webp', 'w780'),
    'https://image.tmdb.org/t/p/w780/valid_path.webp'
  );
  assert.equal(
    buildTmdbBackdropUrl('https://image.tmdb.org/t/p/w780/already_prefixed.jpg', 'w1280'),
    'https://image.tmdb.org/t/p/w1280/already_prefixed.jpg'
  );
});

test('7 & 8. Anime items resolve TMDB movie vs TV ID via Fribb mapping and safely fall back when no TMDB mapping exists (never using AniList ID as TMDB ID)', async () => {
  const idb = createMockIdbFactory();
  indexedDbCache.resetRuntimeState();
  indexedDbCache.configure({ idbFactory: idb });
  resetTmdbClientCache();
  resetFribbClientCache();

  const originalFetch = globalThis.fetch;
  const tmdbRequestedPaths: string[] = [];

  try {
    // Seed Fribb mappings in L2 IndexedDB:
    // - AniList 154587 (Frieren) -> TMDB TV 209867
    // - AniList 21519 (Your Name) -> TMDB Movie 372058
    // - AniList 999999 -> Unmapped anime
    await indexedDbCache.set('fribb', FRIBB_CACHE_KEY, [
      {
        anilist_id: 154587,
        tvdb_id: 424536,
        themoviedb_id: 209867,
        type: 'TV',
      },
      {
        anilist_id: 21519,
        themoviedb_id: 372058,
        type: 'MOVIE',
      },
    ]);

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      tmdbRequestedPaths.push(url);

      if (url === '/api/tmdb/tv/209867/images?include_image_language=en%2Cnull') {
        return new Response(
          JSON.stringify({
            id: 209867,
            backdrops: [
              {
                file_path: '/frieren_tmdb_tv_backdrop.jpg',
                width: 1920,
                height: 1080,
                aspect_ratio: 1.778,
                iso_639_1: 'en',
                vote_average: 9.1,
                vote_count: 19,
              },
            ],
            logos: [{ file_path: '/frieren_logo.png', iso_639_1: 'en', vote_average: 9 }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url === '/api/tmdb/movie/372058/images?include_image_language=en%2Cnull') {
        return new Response(
          JSON.stringify({
            id: 372058,
            backdrops: [
              {
                file_path: '/your_name_tmdb_movie_backdrop.jpg',
                width: 1920,
                height: 1080,
                aspect_ratio: 1.778,
                iso_639_1: 'en',
                vote_average: 9.4,
                vote_count: 32,
              },
            ],
            logos: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    // Anime TV item (AniList ID 154587 -> TMDB TV 209867)
    const animeTvItem = {
      id: 154587,
      source: 'anilist',
      media_type: 'anime',
      format: 'TV',
      title: 'Frieren: Beyond Journey’s End',
    };
    assert.equal(
      getSyncItemTmdbTarget(animeTvItem),
      null,
      'Unresolved anime item must not synchronously guess AniList ID as TMDB ID'
    );

    const resolvedTvTarget = await resolveItemTmdbTarget(animeTvItem);
    assert.deepEqual(resolvedTvTarget, { id: 209867, type: 'tv' });

    const frierenBackdrop = await resolveOrganicBackdrop(animeTvItem);
    assert.equal(frierenBackdrop, `${IMAGE_BASE_URL_W780}/frieren_tmdb_tv_backdrop.jpg`);
    // Synchronous cache lookup now works via fribbResolvedTargetMemory
    assert.equal(
      getCachedOrganicBackdrop(animeTvItem),
      `${IMAGE_BASE_URL_W780}/frieren_tmdb_tv_backdrop.jpg`
    );

    // Anime Movie item (AniList ID 21519 -> TMDB Movie 372058)
    const animeMovieItem = {
      id: 21519,
      source: 'anilist',
      media_type: 'anime',
      format: 'MOVIE',
      title: 'Your Name.',
    };
    const resolvedMovieTarget = await resolveItemTmdbTarget(animeMovieItem);
    assert.deepEqual(resolvedMovieTarget, { id: 372058, type: 'movie' });

    const yourNameBackdrop = await resolveOrganicBackdrop(animeMovieItem);
    assert.equal(yourNameBackdrop, `${IMAGE_BASE_URL_W780}/your_name_tmdb_movie_backdrop.jpg`);

    // 7. Missing TMDB mapping for anime (AniList ID 999999)
    const unmappedAnimeItem = {
      id: 999999,
      source: 'anilist',
      media_type: 'anime',
      format: 'TV',
      title: 'Unmapped Anime',
    };
    const unmappedTarget = await resolveItemTmdbTarget(unmappedAnimeItem);
    assert.equal(unmappedTarget, null);
    const unmappedBackdrop = await resolveOrganicBackdrop(unmappedAnimeItem);
    assert.equal(unmappedBackdrop, null);

    // Confirm AniList IDs (154587, 21519, 999999) were NEVER sent to /api/tmdb/*
    assert.deepEqual(tmdbRequestedPaths, [
      '/api/tmdb/tv/209867/images?include_image_language=en%2Cnull',
      '/api/tmdb/movie/372058/images?include_image_language=en%2Cnull',
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    resetTmdbClientCache();
    resetFribbClientCache();
  }
});

test('11 & 12 & 13. IndexedDB L2 cache reuse, concurrent request deduplication, and stale-while-revalidate background refresh', async () => {
  const idb = createMockIdbFactory();
  let currentNow = 1_700_000_000_000;
  indexedDbCache.resetRuntimeState();
  indexedDbCache.configure({
    idbFactory: idb,
    now: () => currentNow,
  });
  resetTmdbClientCache();

  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  let currentBackdropPath = '/initial_organic_backdrop.jpg';

  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/tmdb/movie/603/images?include_image_language=en%2Cnull') {
        fetchCount++;
        await new Promise((r) => setTimeout(r, 15));
        return new Response(
          JSON.stringify({
            id: 603,
            backdrops: [
              {
                file_path: currentBackdropPath,
                width: 1920,
                height: 1080,
                aspect_ratio: 1.778,
                iso_639_1: 'en',
                vote_average: 8.7,
                vote_count: 22,
              },
            ],
            logos: [{ file_path: '/matrix_logo.png', iso_639_1: 'en', vote_average: 8.5 }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const matrixItem = { id: 603, media_type: 'movie', title: 'The Matrix' };

    // 12. Concurrent request deduplication: 5 parallel calls issue only 1 network request
    const [b1, b2, b3, b4, b5] = await Promise.all([
      resolveOrganicBackdrop(matrixItem),
      resolveOrganicBackdrop(matrixItem),
      resolveOrganicBackdrop(matrixItem),
      resolveOrganicBackdrop(matrixItem),
      fetchTmdbOrganicImages(603, 'movie'),
    ]);

    assert.equal(fetchCount, 1, 'Concurrent calls for same item must deduplicate into 1 network request');
    assert.equal(b1, `${IMAGE_BASE_URL_W780}/initial_organic_backdrop.jpg`);
    assert.equal(b2, b1);
    assert.equal(b3, b1);
    assert.equal(b4, b1);
    assert.equal(b5?.selectedBackdropPath, '/initial_organic_backdrop.jpg');

    // Wait for async IndexedDB L2 write
    await new Promise((r) => setTimeout(r, 20));

    // 11. Clear L1 memory cache; next call must hit L2 IndexedDB with 0 network requests
    resetTmdbClientCache();
    assert.equal(getCachedOrganicBackdrop(matrixItem), undefined);

    const fromL2 = await resolveOrganicBackdrop(matrixItem);
    assert.equal(fetchCount, 1, 'Fresh L2 IndexedDB entry must be reused without network fetch');
    assert.equal(fromL2, `${IMAGE_BASE_URL_W780}/initial_organic_backdrop.jpg`);
    // Synchronous L1 getter is hydrated after L2 read
    assert.equal(getCachedOrganicBackdrop(matrixItem), `${IMAGE_BASE_URL_W780}/initial_organic_backdrop.jpg`);

    // 13. Stale cache background refresh: advance clock by +8 hours (past 6h fresh TTL, within 24h max age)
    resetTmdbClientCache();
    currentNow += 8 * 60 * 60 * 1000;
    currentBackdropPath = '/refreshed_organic_backdrop.jpg';

    const staleImmediate = await resolveOrganicBackdrop(matrixItem);
    assert.equal(
      staleImmediate,
      `${IMAGE_BASE_URL_W780}/initial_organic_backdrop.jpg`,
      'Stale L2 entry must return immediately without blocking'
    );

    // Wait for background revalidation to finish
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(fetchCount, 2, 'Stale L2 hit must trigger 1 background refresh request');

    const afterRefresh = await resolveOrganicBackdrop(matrixItem);
    assert.equal(afterRefresh, `${IMAGE_BASE_URL_W780}/refreshed_organic_backdrop.jpg`);
  } finally {
    globalThis.fetch = originalFetch;
    resetTmdbClientCache();
  }
});

test('14 & 15 & 16 & 17. TMDB request failure fallback, empty backdrop caching, image onError failure fallback, and preservation of existing HD clear-logo fallback', async () => {
  const idb = createMockIdbFactory();
  indexedDbCache.resetRuntimeState();
  indexedDbCache.configure({ idbFactory: idb });
  resetTmdbClientCache();

  const originalFetch = globalThis.fetch;

  try {
    // 14. TMDB request failure (HTTP 500) returns null and never caches failed response in L1 or L2
    globalThis.fetch = (async () => {
      return new Response(JSON.stringify({ error: 'Upstream error' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const failingItem = { id: 901, media_type: 'movie', title: 'Failing Movie' };
    const failedResult = await resolveOrganicBackdrop(failingItem);
    assert.equal(failedResult, null);
    assert.equal(getCachedOrganicBackdrop(failingItem), undefined, 'Failed request must not poison L1 cache');
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(
      await indexedDbCache.get('tmdb', 'organic_images_v1_movie_901'),
      null,
      'Failed request must not be persisted to L2 IndexedDB'
    );

    // Empty backdrops response (valid 200 with backdrops: [] and a valid clear logo) caches null backdropPath and primes clear logo
    let emptyBackdropFetchCount = 0;
    globalThis.fetch = (async () => {
      emptyBackdropFetchCount++;
      return new Response(
        JSON.stringify({
          id: 902,
          backdrops: [],
          logos: [{ file_path: '/fallback_clear_logo.png', iso_639_1: 'en', vote_average: 8.2 }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const fallbackItem = {
      id: 902,
      media_type: 'movie',
      title: 'Fallback Logo Movie',
      backdrop_path: '/standard_item_backdrop.jpg',
    };
    const emptyOrganic = await resolveOrganicBackdrop(fallbackItem);
    assert.equal(emptyOrganic, null, 'Empty backdrops array must resolve to null for fallback');
    assert.equal(getCachedOrganicBackdrop(fallbackItem), null);

    // 16 & 17. Existing HD clear-logo composition is primed from the same /images response with 0 extra fetches
    assert.equal(hasCachedLogoEntry(fallbackItem), true);
    assert.equal(getCachedLogo(fallbackItem), `${IMAGE_BASE_URL_W500}/fallback_clear_logo.png`);
    const resolvedFallbackLogo = await resolveLogo(fallbackItem);
    assert.equal(resolvedFallbackLogo, `${IMAGE_BASE_URL_W500}/fallback_clear_logo.png`);
    assert.equal(emptyBackdropFetchCount, 1);

    // 15. Image loading failure fallback: markOrganicBackdropFailed prevents re-selecting a broken organic image URL
    globalThis.fetch = (async () => {
      return new Response(
        JSON.stringify({
          id: 903,
          backdrops: [
            {
              file_path: '/broken_cdn_backdrop.jpg',
              width: 1920,
              height: 1080,
              aspect_ratio: 1.778,
              iso_639_1: 'en',
              vote_average: 8.0,
              vote_count: 5,
            },
          ],
          logos: [{ file_path: '/working_logo.png', iso_639_1: 'en', vote_average: 8.0 }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const brokenImageItem = { id: 903, media_type: 'tv', name: 'Broken CDN Image Show' };
    const initialOrganicUrl = await resolveOrganicBackdrop(brokenImageItem);
    assert.equal(initialOrganicUrl, `${IMAGE_BASE_URL_W780}/broken_cdn_backdrop.jpg`);

    // Simulate <img onError> callback invoking markOrganicBackdropFailed
    markOrganicBackdropFailed(brokenImageItem, initialOrganicUrl);

    assert.equal(
      getCachedOrganicBackdrop(brokenImageItem),
      null,
      'After image load error, synchronous cache must return null so UI renders clear-logo fallback'
    );
    assert.equal(
      await resolveOrganicBackdrop(brokenImageItem),
      null,
      'After image load error, async resolver must return null without infinite retry loop'
    );
    // And fallback clear logo remains available
    assert.equal(getCachedLogo(brokenImageItem), `${IMAGE_BASE_URL_W500}/working_logo.png`);
  } finally {
    globalThis.fetch = originalFetch;
    resetTmdbClientCache();
  }
});

test('18 & 19 & 20. No regressions to portrait posters, episode thumbnails, or WatchPage/PlayerPage metadata flows', async () => {
  const idb = createMockIdbFactory();
  indexedDbCache.resetRuntimeState();
  indexedDbCache.configure({ idbFactory: idb });
  resetTmdbClientCache();
  resetFribbClientCache();
  resetTvdbClientCache();

  const originalFetch = globalThis.fetch;

  try {
    await indexedDbCache.set('fribb', FRIBB_CACHE_KEY, [
      {
        anilist_id: 101,
        tvdb_id: 202,
        themoviedb_id: 303,
        type: 'TV',
      },
    ]);

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/tmdb/trending/all/day')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: 10,
                media_type: 'movie',
                title: 'Portrait Poster Movie',
                poster_path: '/portrait_poster.jpg',
                backdrop_path: '/landscape_backdrop.jpg',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith('/api/tmdb/tv/303/season/1')) {
        return new Response(
          JSON.stringify({
            id: 1,
            season_number: 1,
            episodes: [
              {
                id: 1001,
                episode_number: 1,
                name: 'Episode 1',
                still_path: '/ep1_still.jpg',
                overview: 'First episode overview',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith('/api/tmdb/tv/303')) {
        return new Response(
          JSON.stringify({
            id: 303,
            name: 'WatchPage Series',
            backdrop_path: '/watch_hero_backdrop.jpg',
            poster_path: '/watch_poster.jpg',
            seasons: [{ season_number: 1, episode_count: 1 }],
            images: {
              logos: [{ iso_639_1: 'en', file_path: '/watch_hero_logo.png', vote_average: 9 }],
            },
            videos: { results: [] },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith('/api/tvdb')) {
        return new Response(
          JSON.stringify({
            status: 'success',
            data: {
              episodes: [
                {
                  id: 5001,
                  seasonNumber: 1,
                  number: 1,
                  name: 'Episode 1',
                  image: 'https://artworks.thetvdb.com/banners/ep1.jpg',
                },
              ],
            },
            links: { next: null },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }) as typeof fetch;

    // 18. Portrait poster paths and constants remain untouched
    assert.equal(IMAGE_BASE_URL, 'https://image.tmdb.org/t/p/w1280');
    assert.equal(IMAGE_BASE_URL_W500, 'https://image.tmdb.org/t/p/w500');
    assert.equal(IMAGE_BASE_URL_W780, 'https://image.tmdb.org/t/p/w780');
    const trending = await fetchTrending();
    assert.equal(trending.results[0].poster_path, '/portrait_poster.jpg');

    // 19. Episode thumbnails via buildAnimeEpisodeList remain intact
    const episodes = await buildAnimeEpisodeList(
      101,
      1,
      [{ title: 'Episode 1 - Stream', thumbnail: 'https://img.anilist.co/ep1.jpg' }],
      'https://img.anilist.co/banner.jpg'
    );
    assert.equal(episodes.length, 1);
    assert.equal(episodes[0].episode_number, 1);
    assert.ok(episodes[0].still_path);

    // 20. WatchPage / PlayerPage fetchDetails, extractBestLogoPath, and fetchTVSeason remain intact
    const details = await fetchDetails(303, 'tv');
    assert.equal(details.name, 'WatchPage Series');
    assert.equal(extractBestLogoPath(details.images.logos), '/watch_hero_logo.png');
    const season1 = await fetchTVSeason(303, 1);
    assert.equal(season1.episodes.length, 1);
    assert.equal(season1.episodes[0].still_path, '/ep1_still.jpg');
  } finally {
    globalThis.fetch = originalFetch;
    resetTmdbClientCache();
    resetFribbClientCache();
    resetTvdbClientCache();
  }
});
