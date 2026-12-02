import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { validateAnilistGetRequest } from '../api/_lib/anilist.js';
import {
  buildAnilistProxyUrl,
  consolidateAnimeSearchResultsSync,
  extractAnilistNativeCover,
  fetchAnimeRelations,
  groupAnimeSearchResults,
  resetAnilistClientCache,
  resolveAnimeFranchise,
  resolveAnimeSearchPoster,
  searchAnime,
} from '../src/api/anilist.js';
import {
  buildAnimeFranchiseGroupFromNodes,
  getCachedAnimeFranchise,
  isAnimeRelationNode,
  MAX_FRANCHISE_ENTRIES,
  MAX_FRANCHISE_TRAVERSAL_DEPTH,
} from '../src/api/animeFranchise.js';
import {
  CLOSE_DELAY_MS,
  COLLAPSE_DURATION_MS,
  computeOverlayGeometryFromRect,
  dismissTitleHoverPreview,
  EXPAND_DURATION_MS,
  getTransformingCardState,
  HOVER_DELAY_MS,
  setTransformingCardState,
} from '../src/components/TitleHoverPreview.js';

const originalFetch = globalThis.fetch;

function createJsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function makeAnimeNode(overrides: {
  id: number;
  title: string;
  format?: string;
  type?: string;
  episodes?: number;
  season?: string;
  seasonYear?: number;
  startDate?: { year?: number; month?: number; day?: number };
  coverImage?: {
    extraLarge?: string | null;
    large?: string | null;
    medium?: string | null;
    color?: string | null;
  };
  edges?: Array<{ relationType: string; node: any }>;
}) {
  return {
    id: overrides.id,
    type: overrides.type ?? 'ANIME',
    format: overrides.format ?? 'TV',
    title: {
      romaji: overrides.title,
      english: overrides.title,
      native: overrides.title,
    },
    description: `${overrides.title} synopsis.`,
    coverImage: overrides.coverImage ?? {
      extraLarge: `https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx${overrides.id}.jpg`,
      large: `https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx${overrides.id}.jpg`,
      medium: `https://s4.anilist.co/file/anilistcdn/media/anime/cover/small/bx${overrides.id}.jpg`,
      color: '#e4a15d',
    },
    bannerImage: `https://s4.anilist.co/file/anilistcdn/media/anime/banner/${overrides.id}.jpg`,
    averageScore: 85,
    season: overrides.season ?? 'SPRING',
    seasonYear: overrides.seasonYear ?? overrides.startDate?.year ?? 2020,
    startDate: overrides.startDate ?? {
      year: overrides.seasonYear ?? 2020,
      month: 4,
      day: 1,
    },
    status: 'FINISHED',
    episodes: overrides.episodes ?? 12,
    genres: ['Action', 'Drama'],
    relations: {
      edges: overrides.edges ?? [],
    },
  };
}

beforeEach(() => {
  resetAnilistClientCache();
  dismissTitleHoverPreview(true);
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetAnilistClientCache();
  dismissTitleHoverPreview(true);
});

describe('Part A: Netflix-Style Same-Card Transformation Geometry & State', () => {
  it('1. computes exact anchor-to-target morph transforms so frame 0 matches the hovered card slot pixel-for-pixel', () => {
    const anchorRect = { top: 260, left: 420, width: 400, height: 225 };
    const viewport = { width: 1440, height: 900 };

    const geom = computeOverlayGeometryFromRect(anchorRect, viewport);
    assert.ok(geom);
    assert.equal(geom.isLandscapeCard, true);
    assert.equal(geom.horizontalAlignment, 'center');
    assert.equal(geom.transformOrigin, '0px 0px');
    assert.ok(geom.width > anchorRect.width);

    // At frame 0 (entering) and on exit, top-left + initialTranslate must equal anchorRect top-left,
    // and width * initialScaleX must equal anchorRect.width
    assert.equal(Math.round(geom.left + geom.initialTranslateX), anchorRect.left);
    assert.equal(Math.round(geom.top + geom.initialTranslateY), anchorRect.top);
    assert.equal(Math.round(geom.width * geom.initialScaleX), anchorRect.width);
    assert.equal(Math.round(geom.imageHeight * geom.initialScaleY), anchorRect.height);
  });

  it('2. clamps expansion cleanly at left sidebar, right viewport edge, and top/bottom viewport edges', () => {
    const viewport = { width: 1440, height: 900 };

    // First card near desktop left sidebar (left = 104px, sidebar clearance = 98px)
    const leftEdgeCard = computeOverlayGeometryFromRect(
      { top: 300, left: 104, width: 400, height: 225 },
      viewport
    );
    assert.ok(leftEdgeCard);
    assert.equal(leftEdgeCard.horizontalAlignment, 'left');
    assert.ok(leftEdgeCard.left >= 98);
    assert.equal(
      Math.round(leftEdgeCard.left + leftEdgeCard.initialTranslateX),
      104
    );

    // Last card near right viewport edge (left = 1020px, right = 1420px)
    const rightEdgeCard = computeOverlayGeometryFromRect(
      { top: 300, left: 1020, width: 400, height: 225 },
      viewport
    );
    assert.ok(rightEdgeCard);
    assert.equal(rightEdgeCard.horizontalAlignment, 'right');
    assert.ok(rightEdgeCard.left + rightEdgeCard.width <= viewport.width - 16);
    assert.equal(
      Math.round(rightEdgeCard.left + rightEdgeCard.initialTranslateX),
      1020
    );

    // Card near bottom viewport edge must shift upward so details drawer is not clipped
    const bottomEdgeCard = computeOverlayGeometryFromRect(
      { top: 720, left: 500, width: 400, height: 225 },
      viewport
    );
    assert.ok(bottomEdgeCard);
    assert.ok(
      bottomEdgeCard.top + bottomEdgeCard.totalHeight <= viewport.height - 16
    );
  });

  it('3. coordinates active transforming card state so underlying static card shell hides during morph', () => {
    assert.ok(HOVER_DELAY_MS >= 350 && HOVER_DELAY_MS <= 500);
    assert.ok(CLOSE_DELAY_MS >= 80 && CLOSE_DELAY_MS <= 200);
    assert.ok(EXPAND_DURATION_MS >= 300 && COLLAPSE_DURATION_MS >= 200);

    const fakeAnchor = {} as HTMLElement;
    assert.deepEqual(getTransformingCardState(), { anchorEl: null, id: null });

    setTransformingCardState(fakeAnchor, 'anime_16498');
    assert.deepEqual(getTransformingCardState(), {
      anchorEl: fakeAnchor,
      id: 'anime_16498',
    });

    dismissTitleHoverPreview(true);
    assert.deepEqual(getTransformingCardState(), { anchorEl: null, id: null });
  });
});

describe('Part B: AniList Relation-Based Anime Franchise Grouping', () => {
  it('1. validates GET /api/anilist?op=relations&id=<id> against the backend proxy with details cache policy', () => {
    const url = buildAnilistProxyUrl('relations', { id: 16498 });
    assert.equal(url, '/api/anilist?id=16498&op=relations');

    const parsed = new URL(url, 'https://miyoro.me');
    const validated = validateAnilistGetRequest(parsed.searchParams);
    assert.equal(validated.method, 'GET');
    assert.equal(validated.operation, 'relations');
    assert.equal(validated.policy.category, 'details');
    assert.deepEqual(validated.canonicalVariables, { id: 16498 });
  });

  it('2. groups multi-season main continuity (PREQUEL/SEQUEL) in chronological graph order and keeps movies, specials, side stories, and spin-offs distinguishable', () => {
    const s1 = makeAnimeNode({
      id: 1001,
      title: 'Hero Academia',
      format: 'TV',
      seasonYear: 2016,
      startDate: { year: 2016, month: 4, day: 3 },
    });
    const s2 = makeAnimeNode({
      id: 1002,
      title: 'Hero Academia Season 2',
      format: 'TV',
      seasonYear: 2017,
      startDate: { year: 2017, month: 4, day: 1 },
    });
    const s3 = makeAnimeNode({
      id: 1003,
      title: 'Hero Academia Season 3',
      format: 'TV',
      seasonYear: 2018,
      startDate: { year: 2018, month: 4, day: 7 },
    });
    const movie = makeAnimeNode({
      id: 2001,
      title: 'Hero Academia: Two Heroes',
      format: 'MOVIE',
      seasonYear: 2018,
    });
    const ova = makeAnimeNode({
      id: 3001,
      title: 'Hero Academia: Survival Training',
      format: 'OVA',
      seasonYear: 2017,
    });
    const summary = makeAnimeNode({
      id: 4001,
      title: 'Hero Academia Recap Special',
      format: 'SPECIAL',
      seasonYear: 2017,
    });
    const spinOff = makeAnimeNode({
      id: 5001,
      title: 'Hero Academia: Vigilantes',
      format: 'TV',
      seasonYear: 2025,
    });
    const mangaNode = {
      id: 9001,
      type: 'MANGA',
      format: 'MANGA',
      title: { english: 'Hero Academia Manga', romaji: 'Hero Academia Manga' },
    };

    s1.relations.edges = [
      { relationType: 'SEQUEL', node: s2 },
      { relationType: 'SIDE_STORY', node: ova },
      { relationType: 'SPIN_OFF', node: spinOff },
      { relationType: 'ADAPTATION', node: mangaNode },
    ];
    s2.relations.edges = [
      { relationType: 'PREQUEL', node: s1 },
      { relationType: 'SEQUEL', node: s3 },
      { relationType: 'SIDE_STORY', node: movie },
      { relationType: 'SUMMARY', node: summary },
    ];
    s3.relations.edges = [{ relationType: 'PREQUEL', node: s2 }];

    const rawMap = new Map<number, any>([
      [1001, s1],
      [1002, s2],
      [1003, s3],
    ]);

    // Even when starting from Season 3 (1003), canonical root must be Season 1 (1001)
    const groupFromS3 = buildAnimeFranchiseGroupFromNodes(1003, rawMap);
    assert.ok(groupFromS3);
    assert.equal(groupFromS3.canonicalId, 1001);
    assert.equal(groupFromS3.canonicalEntry.title, 'Hero Academia');
    assert.deepEqual(groupFromS3.mainContinuityIds, [1001, 1002, 1003]);
    assert.equal(groupFromS3.mainSeasonCount, 3);

    // Manga adaptation (id: 9001) must NEVER be included in anime franchise entries
    assert.equal(groupFromS3.allAnimeIds.includes(9001), false);
    assert.equal(isAnimeRelationNode(mangaNode, { requireExplicitAnimeType: true }), false);

    // Side content must be categorized into Movies, Specials, and Spin-offs, NOT merged as main seasons
    assert.deepEqual(
      groupFromS3.categories.mainSeries.map((e) => e.id),
      [1001, 1002, 1003]
    );
    assert.deepEqual(
      groupFromS3.categories.movies.map((e) => e.id),
      [2001]
    );
    assert.deepEqual(
      groupFromS3.categories.specials.map((e) => e.id),
      [3001, 4001]
    );
    assert.deepEqual(
      groupFromS3.categories.spinOffs.map((e) => e.id),
      [5001]
    );
  });

  it('3. handles circular relations, duplicate edges, and missing dates without infinite loops', () => {
    const a = makeAnimeNode({
      id: 7001,
      title: 'Cycle Anime Part 1',
      format: 'TV',
      seasonYear: 2021,
      startDate: { year: 2021, month: 1, day: 10 },
    });
    const b = makeAnimeNode({
      id: 7002,
      title: 'Cycle Anime Part 2',
      format: 'TV',
      seasonYear: 2022,
      startDate: { year: 2022, month: 1, day: 10 },
    });

    // Mutually contradictory circular SEQUEL + duplicate edges
    a.relations.edges = [
      { relationType: 'SEQUEL', node: b },
      { relationType: 'SEQUEL', node: b },
      { relationType: 'PREQUEL', node: b },
    ];
    b.relations.edges = [
      { relationType: 'PREQUEL', node: a },
      { relationType: 'SEQUEL', node: a },
    ];

    const rawMap = new Map<number, any>([
      [7001, a],
      [7002, b],
    ]);

    const group = buildAnimeFranchiseGroupFromNodes(7002, rawMap);
    assert.ok(group);
    assert.equal(group.canonicalId, 7001);
    assert.deepEqual(group.mainContinuityIds, [7001, 7002]);
  });

  it('4. traverses multi-hop relations via /api/anilist?op=relations with bounded depth and L1/L2 caching', async () => {
    const requestedUrls: string[] = [];

    const s1 = makeAnimeNode({ id: 101, title: 'aot Season 1', seasonYear: 2013 });
    const s2 = makeAnimeNode({ id: 102, title: 'aot Season 2', seasonYear: 2017 });
    const s3 = makeAnimeNode({ id: 103, title: 'aot Season 3', seasonYear: 2018 });
    const s4 = makeAnimeNode({ id: 104, title: 'aot Final Season', seasonYear: 2020 });

    s1.relations.edges = [{ relationType: 'SEQUEL', node: { ...s2, relations: undefined } }];
    s2.relations.edges = [
      { relationType: 'PREQUEL', node: { ...s1, relations: undefined } },
      { relationType: 'SEQUEL', node: { ...s3, relations: undefined } },
    ];
    s3.relations.edges = [
      { relationType: 'PREQUEL', node: { ...s2, relations: undefined } },
      { relationType: 'SEQUEL', node: { ...s4, relations: undefined } },
    ];
    s4.relations.edges = [
      { relationType: 'PREQUEL', node: { ...s3, relations: undefined } },
    ];

    const byId: Record<number, any> = { 101: s1, 102: s2, 103: s3, 104: s4 };

    globalThis.fetch = (async (input) => {
      const url = String(input);
      if (url.includes('raw.githubusercontent.com/Fribb')) {
        return createJsonResponse([]);
      }
      requestedUrls.push(url);
      const parsed = new URL(url, 'https://miyoro.me');
      const id = Number(parsed.searchParams.get('id'));
      return createJsonResponse({ data: { Media: byId[id] || null } });
    }) as typeof fetch;

    assert.ok(MAX_FRANCHISE_TRAVERSAL_DEPTH >= 3);
    assert.ok(MAX_FRANCHISE_ENTRIES >= 24);

    // Resolve starting from Season 4 (104) -> walks back to Season 1 (101)
    const franchise = await resolveAnimeFranchise(104);
    assert.ok(franchise);
    assert.equal(franchise.canonicalId, 101);
    assert.deepEqual(franchise.mainContinuityIds, [101, 102, 103, 104]);

    // Every member ID (101, 102, 103, 104) is now cached in L1 memory
    const fetchCountAfterFirst = requestedUrls.length;
    assert.ok(fetchCountAfterFirst >= 1);
    assert.ok(getCachedAnimeFranchise(101));
    assert.ok(getCachedAnimeFranchise(102));
    assert.ok(getCachedAnimeFranchise(103));
    assert.ok(getCachedAnimeFranchise(104));

    // Resolving for Season 2 (102) now hits L1 cache with zero extra network calls
    const cachedHit = await resolveAnimeFranchise(102);
    assert.equal(cachedHit?.canonicalId, 101);
    assert.equal(requestedUrls.length, fetchCountAfterFirst);

    // All calls must use /api/anilist?id=...&op=relations and never graphql.anilist.co
    for (const u of requestedUrls) {
      assert.equal(u.startsWith('/api/anilist?'), true);
      assert.equal(u.includes('op=relations'), true);
      assert.equal(u.includes('graphql.anilist.co'), false);
    }
  });

  it('5. consolidates duplicate main-continuity franchise entries in anime search while preserving unrelated anime', async () => {
    const jjk1 = makeAnimeNode({
      id: 113415,
      title: 'JUJUTSU KAISEN',
      seasonYear: 2020,
    });
    const jjk2 = makeAnimeNode({
      id: 145064,
      title: 'JUJUTSU KAISEN Season 2',
      seasonYear: 2023,
    });
    const jjkMovie0 = makeAnimeNode({
      id: 131573,
      title: 'JUJUTSU KAISEN 0',
      format: 'MOVIE',
      seasonYear: 2021,
    });
    const unrelatedAnime = makeAnimeNode({
      id: 999888,
      title: 'Jujutsu Quest (Unrelated)',
      seasonYear: 2019,
    });

    jjk1.relations.edges = [
      { relationType: 'SEQUEL', node: { ...jjk2, relations: undefined } },
      { relationType: 'PREQUEL', node: { ...jjkMovie0, relations: undefined } },
    ];
    jjk2.relations.edges = [
      { relationType: 'PREQUEL', node: { ...jjk1, relations: undefined } },
    ];
    jjkMovie0.relations.edges = [
      { relationType: 'SEQUEL', node: { ...jjk1, relations: undefined } },
    ];
    unrelatedAnime.relations.edges = [];

    globalThis.fetch = (async (input) => {
      const url = String(input);
      if (url.includes('raw.githubusercontent.com/Fribb')) {
        return createJsonResponse([]);
      }
      if (url.includes('op=search')) {
        return createJsonResponse({
          data: {
            Page: {
              media: [jjk2, jjk1, jjkMovie0, unrelatedAnime],
            },
          },
        });
      }
      return createJsonResponse({ data: { Media: jjk1 } });
    }) as typeof fetch;

    const searchResponse = await searchAnime('Jujutsu', 20, true);
    // JJK Season 1, JJK Season 2, and JJK 0 (connected prequel movie to TV root JJK Season 1)
    // collapse into 1 canonical franchise card (id: 113415, preferring primary TV root over prequel movie 0),
    // while unrelatedAnime (id: 999888) remains a separate result!
    assert.equal(searchResponse.results.length, 2);
    assert.equal(searchResponse.results[0].id, 113415);
    assert.equal(searchResponse.results[0].title, 'JUJUTSU KAISEN');
    assert.equal(searchResponse.results[1].id, 999888);

    const asyncGrouped = await groupAnimeSearchResults(
      searchResponse.rawResults || searchResponse.results
    );
    assert.equal(asyncGrouped.length, 2);
    assert.equal(asyncGrouped[0].id, 113415);
    assert.equal(asyncGrouped[1].id, 999888);
  });
});

describe('Part C: AniList-Native Portrait Posters in Anime Search', () => {
  it('1. strictly follows coverImage.extraLarge -> coverImage.large -> coverImage.medium priority', () => {
    // Priority 1: extraLarge
    assert.equal(
      extractAnilistNativeCover({
        coverImage: {
          extraLarge: 'https://s4.anilist.co/cover/xl.jpg',
          large: 'https://s4.anilist.co/cover/l.jpg',
          medium: 'https://s4.anilist.co/cover/m.jpg',
        },
      }),
      'https://s4.anilist.co/cover/xl.jpg'
    );

    // Priority 2: large (when extraLarge is missing)
    assert.equal(
      extractAnilistNativeCover({
        coverImage: {
          extraLarge: null,
          large: 'https://s4.anilist.co/cover/l.jpg',
          medium: 'https://s4.anilist.co/cover/m.jpg',
        },
      }),
      'https://s4.anilist.co/cover/l.jpg'
    );

    // Priority 3: medium (when extraLarge and large are missing)
    assert.equal(
      extractAnilistNativeCover({
        coverImage: {
          extraLarge: '',
          large: null,
          medium: 'https://s4.anilist.co/cover/m.jpg',
        },
      }),
      'https://s4.anilist.co/cover/m.jpg'
    );

    // Priority 4 (grouped franchise): falls back to first main-continuity entry with a valid AniList cover
    const groupedWithoutCanonicalCover = {
      id: 501,
      source: 'anilist',
      media_type: 'anime',
      coverImage: { extraLarge: null, large: null, medium: null },
      mainContinuity: [
        {
          id: 501,
          coverImage: { extraLarge: null, large: null, medium: null },
        },
        {
          id: 502,
          coverImage: {
            extraLarge: null,
            large: 'https://s4.anilist.co/cover/season2-large.jpg',
            medium: null,
          },
        },
      ],
    };
    assert.equal(
      resolveAnimeSearchPoster(groupedWithoutCanonicalCover),
      'https://s4.anilist.co/cover/season2-large.jpg'
    );

    // Priority 5: returns null when no AniList cover exists (even if a TMDB poster path is present!)
    assert.equal(
      resolveAnimeSearchPoster({
        id: 503,
        source: 'anilist',
        media_type: 'anime',
        poster_path: '/tmdb-poster-should-never-be-used.jpg',
        coverImage: { extraLarge: null, large: null, medium: null },
      }),
      null
    );
    assert.equal(
      resolveAnimeSearchPoster({
        id: 504,
        source: 'anilist',
        media_type: 'anime',
        poster_path: 'https://image.tmdb.org/t/p/w500/tmdb-poster.jpg',
        coverImage: { extraLarge: null, large: null, medium: null },
      }),
      null
    );
  });

  it('2. never overwrites anime search posters with TMDB posters even when Fribb TMDB mapping exists', async () => {
    const anilistCoverXl =
      'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx154587-frieren.jpg';
    const frierenNode = makeAnimeNode({
      id: 154587,
      title: "Frieren: Beyond Journey's End",
      coverImage: {
        extraLarge: anilistCoverXl,
        large: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx154587.jpg',
        medium: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/small/bx154587.jpg',
      },
    });

    globalThis.fetch = (async (input) => {
      const url = String(input);
      if (url.includes('raw.githubusercontent.com/Fribb')) {
        return createJsonResponse([
          {
            anilist_id: 154587,
            thetvdb_id: 424536,
            themoviedb_id: 209867,
            type: 'TV',
          },
        ]);
      }
      if (url.startsWith('/api/tmdb/')) {
        return createJsonResponse({
          poster_path: '/tmdb-frieren-poster-must-not-be-used.jpg',
          backdrop_path: '/tmdb-frieren-backdrop.jpg',
          images: { logos: [] },
        });
      }
      return createJsonResponse({
        data: { Page: { media: [frierenNode] } },
      });
    }) as typeof fetch;

    // Run searchAnime with skipTmdbImages = false so TMDB mapping & images are fetched
    const res = await searchAnime('Frieren', 20, false);
    assert.equal(res.results.length, 1);
    const card = res.results[0];

    // Poster on anime search result MUST be the AniList coverImage.extraLarge, NEVER the TMDB poster!
    assert.equal(card.poster_path, anilistCoverXl);
    assert.equal(card.anilist_poster_path, anilistCoverXl);
    assert.equal(resolveAnimeSearchPoster(card), anilistCoverXl);
    assert.equal(
      String(card.poster_path).includes('tmdb'),
      false,
      'Anime search card must never use TMDB poster'
    );
  });
});
