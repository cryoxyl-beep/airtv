import { resolveAnimeMappingWithStatus, preloadFribbMapping } from './fribb';
import {
  extractBestLogoPath,
  primeLogoCache,
  IMAGE_BASE_URL_W500,
  setSeedItem,
  getSeedItem,
  registerInFlightAnimeEnrichment,
  markAnimeLogoUnavailable,
} from './tmdb';
import { isValidTmdbId, tmdbProxyFetch } from './tmdbProxy';
import { indexedDbCache } from '../lib/cache/indexedDbCache';
import {
  getAnilistExplicitBannerUrl,
  sanitizeAnimeArtworkFields,
} from '../utils/artwork';
import {
  PriorityTaskQueue,
  RequestPriority,
  getAnimeEnrichmentConcurrency,
  isConstrainedConnection,
} from '../utils/networkPriority';
import {
  consolidateAnimeSearchResultsSync,
  extractAnilistNativeCover,
  fetchAnimeRelations,
  groupAnimeSearchResults,
  isValidAnilistPortraitUrl,
  resetAnimeFranchiseCache,
  resolveAnimeFranchise,
  resolveAnimeSearchPoster,
} from './animeFranchise';

export {
  consolidateAnimeSearchResultsSync,
  extractAnilistNativeCover,
  fetchAnimeRelations,
  groupAnimeSearchResults,
  isValidAnilistPortraitUrl,
  resetAnimeFranchiseCache,
  resolveAnimeFranchise,
  resolveAnimeSearchPoster,
};

export const ANILIST_PROXY_PATH = '/api/anilist';
export const ANILIST_SESSION_CACHE_PREFIX = 'anilist_v3_';
export const ANILIST_MIN_PER_PAGE = 1;
export const ANILIST_MAX_PER_PAGE = 50;
export const ANILIST_MIN_PAGE = 1;
export const ANILIST_MAX_PAGE = 500;
export const ANILIST_MIN_ID = 1;
export const ANILIST_MAX_ID = 2_147_483_647;
export const ANILIST_MAX_SEARCH_LENGTH = 120;
export const ANILIST_MAX_GENRE_TAG_LENGTH = 64;

export type AnilistClientOperation =
  | 'trending'
  | 'newlyAdded'
  | 'details'
  | 'relations'
  | 'byGenre'
  | 'byTag'
  | 'topRated'
  | 'top100'
  | 'search';

export type AnilistQueryParamValue = string | number | null | undefined;
export type AnilistQueryParams = Record<string, AnilistQueryParamValue>;

const CONTROL_CHAR_GLOBAL_REGEX = /[\u0000-\u001f\u007f]/g;
const GENRE_VALIDATION_REGEX = /^[A-Za-z0-9][A-Za-z0-9\s-]*$/;
const TAG_VALIDATION_REGEX = /^[A-Za-z0-9][A-Za-z0-9\s'\/-]*$/;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export class AnilistHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'AnilistHttpError';
    this.status = status;
  }
}

/**
 * Clamps `perPage` to `/api/anilist`'s valid integer bounds (`1..50`).
 */
export function clampAnilistPerPage(perPage: unknown, defaultPerPage: number): number {
  const numeric = typeof perPage === 'number' ? perPage : Number(perPage);
  if (!Number.isFinite(numeric)) {
    return defaultPerPage;
  }
  const intVal = Math.trunc(numeric);
  return Math.min(Math.max(intVal, ANILIST_MIN_PER_PAGE), ANILIST_MAX_PER_PAGE);
}

/**
 * Clamps `page` to `/api/anilist`'s valid integer bounds (`1..500`).
 */
export function clampAnilistPage(page: unknown, defaultPage = 1): number {
  const numeric = typeof page === 'number' ? page : Number(page);
  if (!Number.isFinite(numeric)) {
    return defaultPage;
  }
  const intVal = Math.trunc(numeric);
  return Math.min(Math.max(intVal, ANILIST_MIN_PAGE), ANILIST_MAX_PAGE);
}

/**
 * Validates an AniList media ID against `/api/anilist`'s positive 32-bit signed integer bounds.
 */
export function isValidAnilistId(id: unknown): id is number {
  return (
    typeof id === 'number' &&
    Number.isInteger(id) &&
    id >= ANILIST_MIN_ID &&
    id <= ANILIST_MAX_ID
  );
}

/**
 * Sanitizes an anime search query for `GET /api/anilist?op=search`:
 * - Strips ASCII control characters rejected by `/api/anilist`.
 * - Trims leading/trailing whitespace.
 * - Caps length to `ANILIST_MAX_SEARCH_LENGTH` (120 chars).
 * - Returns `null` when empty so callers short-circuit without making a 400 request.
 */
export function sanitizeAnilistSearchQuery(rawSearch: unknown): string | null {
  if (typeof rawSearch !== 'string') return null;
  const cleaned = rawSearch.replace(CONTROL_CHAR_GLOBAL_REGEX, ' ').trim();
  if (cleaned.length === 0) return null;
  const bounded = cleaned.slice(0, ANILIST_MAX_SEARCH_LENGTH).trim();
  return bounded.length > 0 ? bounded : null;
}

/**
 * Validates and normalizes a `genre` value against `/api/anilist`'s `byGenre` rule.
 */
export function sanitizeAnilistGenre(rawGenre: unknown): string | null {
  if (typeof rawGenre !== 'string') return null;
  const cleaned = rawGenre.replace(CONTROL_CHAR_GLOBAL_REGEX, '').trim();
  if (
    cleaned.length === 0 ||
    cleaned.length > ANILIST_MAX_GENRE_TAG_LENGTH ||
    !GENRE_VALIDATION_REGEX.test(cleaned)
  ) {
    return null;
  }
  return cleaned;
}

/**
 * Validates and normalizes a `tag` value against `/api/anilist`'s `byTag` rule.
 */
export function sanitizeAnilistTag(rawTag: unknown): string | null {
  if (typeof rawTag !== 'string') return null;
  const cleaned = rawTag.replace(CONTROL_CHAR_GLOBAL_REGEX, '').trim();
  if (
    cleaned.length === 0 ||
    cleaned.length > ANILIST_MAX_GENRE_TAG_LENGTH ||
    !TAG_VALIDATION_REGEX.test(cleaned)
  ) {
    return null;
  }
  return cleaned;
}

/**
 * Builds a deterministic `GET /api/anilist?...` URL with all query parameter keys
 * (`op` plus operation variables) sorted lexicographically for optimal Vercel CDN cache hits.
 */
export function buildAnilistProxyUrl(
  operation: AnilistClientOperation,
  params: AnilistQueryParams = {}
): string {
  const entries: Array<[string, string]> = [['op', operation]];

  for (const [key, rawValue] of Object.entries(params)) {
    if (key === 'op' || rawValue === undefined || rawValue === null) continue;
    const valueStr = String(rawValue);
    if (valueStr.length === 0) continue;
    entries.push([key, valueStr]);
  }

  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const searchParams = new URLSearchParams();
  for (const [key, value] of entries) {
    searchParams.set(key, value);
  }

  return `${ANILIST_PROXY_PATH}?${searchParams.toString()}`;
}

/**
 * Determines whether an AniList proxy error is transient and safe to retry.
 * Permanent client errors (400, 401, 403, 404, 405, 422) are NEVER retried.
 */
export function isTransientAnilistError(error: unknown): boolean {
  if (error instanceof AnilistHttpError) {
    return error.status === 408 || error.status === 429 || error.status >= 500;
  }
  return true;
}

interface TmdbAnimeMediaCache {
  poster_path: string | null;
  backdrop_path: string | null;
  logo_path: string | null;
}

type TmdbAnimeMediaFetchResult =
  | { status: 'ok'; data: TmdbAnimeMediaCache }
  | { status: 'not_found' }
  | { status: 'transient_error' };

interface InFlightTmdbMediaEntry {
  promise: Promise<TmdbAnimeMediaFetchResult>;
  priority: RequestPriority;
}

interface InFlightAnimeEnrichmentEntry {
  promise: Promise<any>;
  priority: RequestPriority;
  activeQueueKeys: Set<string>;
  activeTmdbMediaKey: string | null;
}

export const animeEnrichmentQueue = new PriorityTaskQueue({
  maxConcurrency: getAnimeEnrichmentConcurrency,
  pauseBackgroundWhenHidden: true,
});

const tmdbMediaMemoryCache = new Map<string, TmdbAnimeMediaCache>();
const inFlightTmdbMedia = new Map<string, InFlightTmdbMediaEntry>();
const inFlightAnimeEnrichment = new Map<string, InFlightAnimeEnrichmentEntry>();
const backgroundRefreshTmdbMedia = new Map<string, Promise<void>>();
const anilistResponseCache = new Map<string, any>();
const inFlightAniList = new Map<string, Promise<any>>();
const backgroundRefreshAniList = new Map<string, Promise<void>>();

/** Clears the in-memory AniList and TMDB anime artwork caches (primarily for unit tests). */
export function resetAnilistClientCache(): void {
  tmdbMediaMemoryCache.clear();
  inFlightTmdbMedia.clear();
  inFlightAnimeEnrichment.clear();
  backgroundRefreshTmdbMedia.clear();
  anilistResponseCache.clear();
  inFlightAniList.clear();
  backgroundRefreshAniList.clear();
  resetAnimeFranchiseCache();
}

export function isValidAnilistGraphqlPayload(
  json: unknown
): json is { data: Record<string, any> } {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return false;
  const candidate = json as Record<string, any>;
  if (Array.isArray(candidate.errors) && candidate.errors.length > 0) return false;
  if (!candidate.data || typeof candidate.data !== 'object' || Array.isArray(candidate.data)) {
    return false;
  }
  return true;
}

function isValidTmdbAnimeMediaCache(val: unknown): val is TmdbAnimeMediaCache {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const obj = val as Record<string, unknown>;
  const validField = (v: unknown) => v === null || typeof v === 'string';
  return validField(obj.poster_path) && validField(obj.backdrop_path) && validField(obj.logo_path);
}

function hydrateTmdbAnimeMediaL1AndLocal(
  key: string,
  tmdbType: string,
  tmdbId: number | string,
  result: TmdbAnimeMediaCache
): void {
  tmdbMediaMemoryCache.set(key, result);
  primeLogoCache(tmdbType, tmdbId, result.logo_path, { preloadImage: false });

  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      localStorage.setItem(key, JSON.stringify(result));
    } catch {
      // ignore quota errors
    }
  }
}

async function fetchAndPersistTmdbAnimeMedia(
  key: string,
  tmdbId: number | string,
  tmdbType: string
): Promise<TmdbAnimeMediaFetchResult> {
  if ((tmdbType !== 'movie' && tmdbType !== 'tv') || !isValidTmdbId(tmdbId)) {
    return { status: 'not_found' };
  }

  try {
    const res = await tmdbProxyFetch(`${tmdbType}/${tmdbId}`, {
      append_to_response: 'images',
    });
    if (res.ok) {
      const data = await res.json();
      const bestLogo = extractBestLogoPath(data.images?.logos || []);
      // Strict image-source compliance: never store or apply TMDB posters/backdrops for anime.
      // Preserve schema compatibility (poster_path/backdrop_path nullable) for logo caching only.
      const result: TmdbAnimeMediaCache = {
        poster_path: null,
        backdrop_path: null,
        logo_path: bestLogo ? `${IMAGE_BASE_URL_W500}${bestLogo}` : null,
      };

      hydrateTmdbAnimeMediaL1AndLocal(key, tmdbType, tmdbId, result);
      void indexedDbCache.set('tmdb', key, result, {
        validate: isValidTmdbAnimeMediaCache,
      });
      return { status: 'ok', data: result };
    }
    if (res.status === 404) {
      return { status: 'not_found' };
    }
    return { status: 'transient_error' };
  } catch {
    return { status: 'transient_error' };
  }
}

const promoteInFlightTmdbMedia = (key: string, priority: RequestPriority): void => {
  const existing = inFlightTmdbMedia.get(key);
  if (existing && priority < existing.priority) {
    existing.priority = priority;
  }
  animeEnrichmentQueue.promote(key, priority);
};

const fetchTmdbImages = async (
  tmdbId: number | string,
  tmdbType: string,
  priority: RequestPriority = RequestPriority.VISIBLE_CARD
): Promise<TmdbAnimeMediaFetchResult> => {
  const key = `tmdb_anime_v2_${tmdbType}_${tmdbId}`;

  if (tmdbMediaMemoryCache.has(key)) {
    const cached = tmdbMediaMemoryCache.get(key)!;
    primeLogoCache(tmdbType, tmdbId, cached.logo_path, { preloadImage: false });
    return { status: 'ok', data: cached };
  }

  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (isValidTmdbAnimeMediaCache(parsed)) {
          tmdbMediaMemoryCache.set(key, parsed);
          primeLogoCache(tmdbType, tmdbId, parsed.logo_path, { preloadImage: false });
          return { status: 'ok', data: parsed };
        }
      }
    } catch {
      // ignore
    }
  }

  const existing = inFlightTmdbMedia.get(key);
  if (existing) {
    promoteInFlightTmdbMedia(key, priority);
    return existing.promise;
  }

  const tracked: InFlightTmdbMediaEntry = {
    priority,
    promise: Promise.resolve({ status: 'not_found' }),
  };

  const promise = (async (): Promise<TmdbAnimeMediaFetchResult> => {
    if ((tmdbType !== 'movie' && tmdbType !== 'tv') || !isValidTmdbId(tmdbId)) {
      return { status: 'not_found' };
    }

    try {
      const l2Hit = await indexedDbCache.get<TmdbAnimeMediaCache>('tmdb', key, {
        validate: isValidTmdbAnimeMediaCache,
      });
      if (l2Hit) {
        hydrateTmdbAnimeMediaL1AndLocal(key, tmdbType, tmdbId, l2Hit.value);
        if (
          l2Hit.status === 'stale' &&
          !backgroundRefreshTmdbMedia.has(key) &&
          !isConstrainedConnection()
        ) {
          const refreshPromise = animeEnrichmentQueue
            .enqueue(() => fetchAndPersistTmdbAnimeMedia(key, tmdbId, tmdbType), {
              priority: RequestPriority.BACKGROUND,
              key: `refresh_${key}`,
            })
            .then(() => undefined)
            .catch(() => undefined)
            .finally(() => {
              backgroundRefreshTmdbMedia.delete(key);
            });
          backgroundRefreshTmdbMedia.set(key, refreshPromise);
        }
        return { status: 'ok', data: l2Hit.value };
      }
    } catch {
      // Fall through to queued network fetch if IndexedDB fails
    }

    // Read the latest promoted priority right before entering the queue
    return animeEnrichmentQueue.enqueue(
      () => fetchAndPersistTmdbAnimeMedia(key, tmdbId, tmdbType),
      { priority: tracked.priority, key }
    );
  })();

  tracked.promise = promise;
  inFlightTmdbMedia.set(key, tracked);
  try {
    return await promise;
  } finally {
    if (inFlightTmdbMedia.get(key) === tracked) {
      inFlightTmdbMedia.delete(key);
    }
  }
};

function hydrateAniListL1AndSession(cacheKey: string, json: { data: Record<string, any> }): void {
  if (!isValidAnilistGraphqlPayload(json)) return;
  anilistResponseCache.set(cacheKey, json);
  if (typeof window !== 'undefined' && window.sessionStorage) {
    try {
      sessionStorage.setItem(cacheKey, JSON.stringify(json));
    } catch {
      // ignore
    }
  }
}

async function fetchAndPersistAniListNetwork(
  url: string,
  cacheKey: string,
  persistToIndexedDb: boolean,
  retries: number
): Promise<any> {
  const options: RequestInit = {
    method: 'GET',
    headers: {
      Accept: 'application/json',
    },
  };

  for (let i = 0; i < retries; i++) {
    try {
      const response = await fetch(url, options);
      if (!response.ok) {
        if (response.status === 429 && i < retries - 1) {
          const retryAfter = response.headers.get('Retry-After');
          const parsedRetry = retryAfter ? Number.parseInt(retryAfter, 10) : NaN;
          const delay = Number.isFinite(parsedRetry) && parsedRetry > 0 ? parsedRetry * 1000 : (i + 1) * 800;
          await sleep(delay);
          continue;
        }
        throw new AnilistHttpError(response.status, 'AniList API error: ' + response.status);
      }

      const json = await response.json();
      if (!isValidAnilistGraphqlPayload(json)) {
        throw new AnilistHttpError(502, 'Invalid AniList response payload');
      }

      hydrateAniListL1AndSession(cacheKey, json);
      if (persistToIndexedDb) {
        void indexedDbCache.set('anilist', cacheKey, json, {
          validate: isValidAnilistGraphqlPayload,
        });
      }
      return json;
    } catch (e: unknown) {
      if (i === retries - 1 || !isTransientAnilistError(e)) {
        throw e;
      }
      await sleep((i + 1) * 400);
    }
  }
}

export const fetchAniList = async (
  operation: AnilistClientOperation,
  params: AnilistQueryParams = {},
  retries = 3
): Promise<any> => {
  const url = buildAnilistProxyUrl(operation, params);
  const queryString = url.slice(ANILIST_PROXY_PATH.length + 1);
  const cacheKey = `${ANILIST_SESSION_CACHE_PREFIX}${queryString}`;
  // Ephemeral search queries stay in L1 memory + sessionStorage only; catalog/details persist to L2 IndexedDB
  const persistToIndexedDb = operation !== 'search';

  if (anilistResponseCache.has(cacheKey)) {
    const cached = anilistResponseCache.get(cacheKey);
    if (isValidAnilistGraphqlPayload(cached)) {
      return cached;
    }
    anilistResponseCache.delete(cacheKey);
  }

  if (typeof window !== 'undefined' && window.sessionStorage) {
    try {
      const cached = sessionStorage.getItem(cacheKey);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (isValidAnilistGraphqlPayload(parsed)) {
          anilistResponseCache.set(cacheKey, parsed);
          return parsed;
        }
        sessionStorage.removeItem(cacheKey);
      }
    } catch {
      // ignore
    }
  }

  if (inFlightAniList.has(cacheKey)) {
    return inFlightAniList.get(cacheKey)!;
  }

  const requestPromise = (async () => {
    if (persistToIndexedDb) {
      try {
        const l2Hit = await indexedDbCache.get<{ data: Record<string, any> }>('anilist', cacheKey, {
          validate: isValidAnilistGraphqlPayload,
        });
        if (l2Hit) {
          hydrateAniListL1AndSession(cacheKey, l2Hit.value);
          if (l2Hit.status === 'stale' && !backgroundRefreshAniList.has(cacheKey)) {
            const refreshPromise = fetchAndPersistAniListNetwork(url, cacheKey, true, retries)
              .then(() => undefined)
              .catch(() => undefined)
              .finally(() => {
                backgroundRefreshAniList.delete(cacheKey);
              });
            backgroundRefreshAniList.set(cacheKey, refreshPromise);
          }
          return l2Hit.value;
        }
      } catch {
        // Fall through to network fetch if IndexedDB fails
      }
    }

    return fetchAndPersistAniListNetwork(url, cacheKey, persistToIndexedDb, retries);
  })();

  inFlightAniList.set(cacheKey, requestPromise);
  try {
    return await requestPromise;
  } finally {
    inFlightAniList.delete(cacheKey);
  }
};

const buildBaseNormalizedAnime = (
  media: any,
  _options: { preserveAnilistPoster?: boolean } = {}
): any => {
  if (!media) return null;

  const nativeCoverUrl = extractAnilistNativeCover(media);
  const nativeBannerUrl = getAnilistExplicitBannerUrl(media);
  const normalizedCoverImage = media.coverImage
    ? {
        extraLarge: media.coverImage.extraLarge || null,
        large: media.coverImage.large || null,
        medium: media.coverImage.medium || null,
        color: media.coverImage.color || null,
      }
    : null;

  const title = media.title?.english || media.title?.romaji || media.title?.native;
  const isMovieFormat = media.format === 'MOVIE';
  const defaultType = isMovieFormat ? 'movie' : 'tv';

  // Reuse cached TMDB ID mapping & HD clear logo synchronously, but NEVER copy TMDB posters/backdrops.
  // Anime portrait and landscape artwork are strictly AniList-native at all times.
  const existing = getSeedItem('anime', media.id);
  const hasCachedEnrichment = Boolean(existing && existing.tmdb_enriched);

  const posterPath = nativeCoverUrl;
  const backdropPath = nativeBannerUrl || nativeCoverUrl;
  const logoPath = hasCachedEnrichment ? (existing.logo_path || null) : null;

  return {
    id: media.id,
    tmdb_id: hasCachedEnrichment ? existing.tmdb_id : undefined,
    tmdb_season: hasCachedEnrichment ? existing.tmdb_season : undefined,
    tmdb_type: hasCachedEnrichment ? existing.tmdb_type : defaultType,
    fribb_mapping: hasCachedEnrichment ? existing.fribb_mapping : undefined,
    tmdb_enriched: hasCachedEnrichment,
    source: 'anilist',
    media_type: 'anime',
    format: media.format || null,
    anime_format: hasCachedEnrichment ? existing.tmdb_type : defaultType,
    title,
    original_title: media.title?.native,
    name: title,
    original_name: media.title?.native,
    overview: media.description?.replace(/<[^>]*>?/gm, ''),
    coverImage: normalizedCoverImage,
    anilist_poster_path: nativeCoverUrl,
    anilist_banner_path: nativeBannerUrl,
    poster_path: posterPath,
    backdrop_path: backdropPath,
    logo_path: logoPath,
    vote_average: media.averageScore ? media.averageScore / 10 : 0,
    first_air_date: media.startDate?.year
      ? `${media.startDate.year}-${String(media.startDate.month || 1).padStart(2, '0')}-${String(media.startDate.day || 1).padStart(2, '0')}`
      : undefined,
    season: media.season || null,
    seasonYear: media.seasonYear || media.startDate?.year || null,
    genre_ids: [],
    genres: media.genres?.map((g: string) => ({ id: g, name: g })) || [],
    status:
      media.status === 'RELEASING'
        ? 'Returning Series'
        : media.status === 'FINISHED'
        ? 'Ended'
        : media.status,
    number_of_episodes: media.episodes,
    trailer: media.trailer?.site === 'youtube' ? media.trailer.id : null,
    anilist_raw: media,
  };
};

export interface EnrichAnimeArtworkOptions {
  priority?: RequestPriority;
  preserveAnilistPoster?: boolean;
}

/**
 * Demand-driven, bounded, deduplicated TMDB metadata & HD clear logo enrichment for a single AniList item.
 * Strict image-source compliance: anime portrait posters and landscape artwork ALWAYS remain AniList-native
 * and are NEVER replaced with TMDB posters or backdrops.
 */
export const enrichAnimeArtwork = async (
  item: any,
  options: EnrichAnimeArtworkOptions = {}
): Promise<any> => {
  if (!item || item.source !== 'anilist' || !item.id) {
    return item;
  }

  const priority = options.priority ?? RequestPriority.VISIBLE_CARD;
  const existingSeed = getSeedItem('anime', item.id);
  const sanitizedItem = sanitizeAnimeArtworkFields(item, existingSeed);

  if (sanitizedItem.tmdb_enriched) {
    const seedWasContaminated =
      Boolean(existingSeed) &&
      (existingSeed.poster_path !== sanitizedItem.poster_path ||
        existingSeed.backdrop_path !== sanitizedItem.backdrop_path);
    if (
      seedWasContaminated ||
      (sanitizedItem.anilist_raw?.relations && !existingSeed?.anilist_raw?.relations)
    ) {
      setSeedItem('anime', item.id, sanitizedItem);
    }
    return sanitizedItem;
  }

  if (existingSeed && existingSeed.tmdb_enriched) {
    const mergedRaw = sanitizedItem.anilist_raw?.relations
      ? sanitizedItem.anilist_raw
      : existingSeed.anilist_raw || sanitizedItem.anilist_raw;
    const mergedFromSeed = sanitizeAnimeArtworkFields(
      {
        ...sanitizedItem,
        tmdb_id: existingSeed.tmdb_id,
        tmdb_type: existingSeed.tmdb_type,
        tmdb_season: existingSeed.tmdb_season,
        anime_format: existingSeed.tmdb_type || sanitizedItem.anime_format,
        fribb_mapping: existingSeed.fribb_mapping || sanitizedItem.fribb_mapping,
        logo_path: existingSeed.logo_path || sanitizedItem.logo_path || null,
        anilist_raw: mergedRaw,
        tmdb_enriched: true,
      },
      existingSeed
    );
    const seedWasContaminated =
      existingSeed.poster_path !== mergedFromSeed.poster_path ||
      existingSeed.backdrop_path !== mergedFromSeed.backdrop_path;
    if (
      seedWasContaminated ||
      (sanitizedItem.anilist_raw?.relations && !existingSeed.anilist_raw?.relations)
    ) {
      setSeedItem('anime', item.id, mergedFromSeed);
    }
    return mergedFromSeed;
  }

  const dedupeKey = `anime_enrich_${item.id}`;
  const existingInFlight = inFlightAnimeEnrichment.get(dedupeKey);
  if (existingInFlight) {
    if (priority < existingInFlight.priority) {
      existingInFlight.priority = priority;
      for (const activeKey of existingInFlight.activeQueueKeys) {
        animeEnrichmentQueue.promote(activeKey, priority);
      }
      if (existingInFlight.activeTmdbMediaKey) {
        promoteInFlightTmdbMedia(existingInFlight.activeTmdbMediaKey, priority);
      }
    }
    return existingInFlight.promise;
  }

  const promoteTracked = (nextPriority: RequestPriority): void => {
    if (nextPriority < tracked.priority) {
      tracked.priority = nextPriority;
      for (const activeKey of tracked.activeQueueKeys) {
        animeEnrichmentQueue.promote(activeKey, nextPriority);
      }
      if (tracked.activeTmdbMediaKey) {
        promoteInFlightTmdbMedia(tracked.activeTmdbMediaKey, nextPriority);
      }
    }
  };

  const tracked: InFlightAnimeEnrichmentEntry = {
    promise: Promise.resolve(sanitizedItem),
    priority,
    activeQueueKeys: new Set<string>(),
    activeTmdbMediaKey: null,
  };

  const enrichmentPromise = (async () => {
    let hadTransientFailure = false;
    let fribbUnavailable = false;
    try {
      let mapping = sanitizedItem.fribb_mapping;
      if (!mapping) {
        try {
          const resolution = await resolveAnimeMappingWithStatus(sanitizedItem.id);
          if (resolution.status === 'UNAVAILABLE') {
            fribbUnavailable = true;
          } else {
            mapping = resolution.mapping ?? undefined;
          }
        } catch {
          fribbUnavailable = true;
        }
      }

      const isMovieFormat = sanitizedItem.format === 'MOVIE' || mapping?.type === 'MOVIE';
      const tmdbId =
        sanitizedItem.tmdb_id ||
        (isMovieFormat && mapping?.tmdbMovieId
          ? mapping.tmdbMovieId
          : mapping?.tmdbTvId || mapping?.tmdbMovieId);
      const tmdbType =
        sanitizedItem.tmdb_id && sanitizedItem.tmdb_type
          ? sanitizedItem.tmdb_type
          : isMovieFormat && mapping?.tmdbMovieId
          ? 'movie'
          : mapping?.tmdbTvId
          ? 'tv'
          : 'movie';
      const tmdbSeason = sanitizedItem.tmdb_season ?? mapping?.seasonMappingTVDB;

      // If Fribb was unavailable and no existing TMDB ID was present, treat as transient so it can retry later.
      // Never use unverified TMDB search/multi title guessing for anime enrichment.
      if (!tmdbId && fribbUnavailable) {
        hadTransientFailure = true;
      }

      let logo_path = sanitizedItem.logo_path || null;

      if (tmdbId && tmdbType) {
        const tmdbKey = `tmdb_anime_v2_${tmdbType}_${tmdbId}`;
        tracked.activeTmdbMediaKey = tmdbKey;
        tracked.activeQueueKeys.add(tmdbKey);
        try {
          const tmdbResult = await fetchTmdbImages(tmdbId, tmdbType, tracked.priority);
          if (tmdbResult.status === 'ok') {
            // ONLY read HD clear logo from TMDB; never apply TMDB poster_path or backdrop_path to anime.
            if (tmdbResult.data.logo_path) logo_path = tmdbResult.data.logo_path;
          } else if (tmdbResult.status === 'transient_error') {
            hadTransientFailure = true;
          }
        } finally {
          tracked.activeQueueKeys.delete(tmdbKey);
          tracked.activeTmdbMediaKey = null;
        }
      }

      const latestSeed = getSeedItem('anime', sanitizedItem.id);
      const mergedRaw = sanitizedItem.anilist_raw?.relations
        ? sanitizedItem.anilist_raw
        : latestSeed?.anilist_raw?.relations
        ? latestSeed.anilist_raw
        : sanitizedItem.anilist_raw;

      if (hadTransientFailure) {
        // Preserve AniList artwork and keep tmdb_enriched=false so transient failures remain retryable
        return sanitizeAnimeArtworkFields(
          {
            ...sanitizedItem,
            tmdb_id: tmdbId,
            tmdb_season: tmdbSeason,
            tmdb_type: tmdbType,
            anime_format: tmdbType,
            fribb_mapping: mapping,
            logo_path,
            anilist_raw: mergedRaw,
            tmdb_enriched: false,
          },
          latestSeed
        );
      }

      // Confirmed no-match in valid Fribb dataset:
      // negatively cache anime logo lookup so Hero/cards never repeat unmapped lookups.
      if (!tmdbId) {
        markAnimeLogoUnavailable(sanitizedItem.id);
      }

      const enriched = sanitizeAnimeArtworkFields(
        {
          ...sanitizedItem,
          tmdb_id: tmdbId,
          tmdb_season: tmdbSeason,
          tmdb_type: tmdbType,
          anime_format: tmdbType,
          fribb_mapping: mapping,
          logo_path,
          anilist_raw: mergedRaw,
          tmdb_enriched: true,
        },
        latestSeed
      );

      setSeedItem('anime', sanitizedItem.id, enriched);

      return enriched;
    } catch {
      return {
        ...sanitizedItem,
        tmdb_enriched: false,
      };
    }
  })();

  tracked.promise = enrichmentPromise;
  inFlightAnimeEnrichment.set(dedupeKey, tracked);
  const unregisterCoordinator = registerInFlightAnimeEnrichment(
    sanitizedItem.id,
    enrichmentPromise,
    promoteTracked
  );
  try {
    return await enrichmentPromise;
  } finally {
    unregisterCoordinator();
    if (inFlightAnimeEnrichment.get(dedupeKey) === tracked) {
      inFlightAnimeEnrichment.delete(dedupeKey);
    }
  }
};

const normalizeAniListToTmdb = async (
  media: any,
  skipTmdbImages: boolean = false,
  options: { preserveAnilistPoster?: boolean; priority?: RequestPriority } = {}
): Promise<any> => {
  if (!media) return null;

  // Fast catalog path: return immediately using AniList artwork without blocking on Fribb or TMDB requests
  if (skipTmdbImages) {
    return buildBaseNormalizedAnime(media, options);
  }

  // Check if we already fully normalized this anime with relations, ensuring artwork stays AniList-native
  const existing = getSeedItem('anime', media.id);
  if (existing && existing.anilist_raw?.relations) {
    const normalizedCoverImage = media.coverImage
      ? {
          extraLarge: media.coverImage.extraLarge || null,
          large: media.coverImage.large || null,
          medium: media.coverImage.medium || null,
          color: media.coverImage.color || null,
        }
      : null;
    const sanitizedExisting = sanitizeAnimeArtworkFields(
      {
        ...existing,
        coverImage: normalizedCoverImage || existing.coverImage,
      },
      media
    );
    if (
      existing.poster_path !== sanitizedExisting.poster_path ||
      existing.backdrop_path !== sanitizedExisting.backdrop_path
    ) {
      setSeedItem('anime', media.id, sanitizedExisting);
    }
    return sanitizedExisting;
  }

  const base = buildBaseNormalizedAnime(media, options);
  if (!base) return null;

  const enriched = await enrichAnimeArtwork(base, {
    priority: options.priority ?? RequestPriority.VISIBLE_CARD,
    preserveAnilistPoster: options.preserveAnilistPoster,
  });

  // If media carried full relations (e.g. fetchAnimeDetails) and seed lacked relations, persist the hydrated detail record
  if (
    enriched &&
    enriched.anilist_raw?.relations &&
    !existing?.anilist_raw?.relations
  ) {
    setSeedItem('anime', media.id, enriched);
  }

  return enriched;
};

export const fetchTrendingAnime = async (perPage = 10, skipTmdbImages = false) => {
  const safePerPage = clampAnilistPerPage(perPage, 10);
  try {
    const [data] = skipTmdbImages
      ? [await fetchAniList('trending', { perPage: safePerPage })]
      : await Promise.all([
          fetchAniList('trending', { perPage: safePerPage }),
          preloadFribbMapping(),
        ]);
    const mediaItems = data?.data?.Page?.media || [];
    const results = await Promise.all(
      mediaItems.map((item: any, idx: number) =>
        normalizeAniListToTmdb(item, skipTmdbImages, {
          // Never assign hidden-paused BACKGROUND priority to tasks awaited by Promise.all
          priority: idx < 4 ? RequestPriority.VISIBLE_ROW : RequestPriority.APPROACHING,
        })
      )
    );
    return { results: results.filter(Boolean) };
  } catch (e) {
    console.error('fetchTrendingAnime failed:', e);
    return { results: [] };
  }
};

export const fetchNewlyAddedAnime = async (perPage = 10, skipTmdbImages = false) => {
  const safePerPage = clampAnilistPerPage(perPage, 10);
  try {
    const [data] = skipTmdbImages
      ? [await fetchAniList('newlyAdded', { perPage: safePerPage })]
      : await Promise.all([
          fetchAniList('newlyAdded', { perPage: safePerPage }),
          preloadFribbMapping(),
        ]);
    const mediaItems = data?.data?.Page?.media || [];
    const results = await Promise.all(
      mediaItems.map((item: any, idx: number) =>
        normalizeAniListToTmdb(item, skipTmdbImages, {
          priority: idx < 4 ? RequestPriority.VISIBLE_ROW : RequestPriority.APPROACHING,
        })
      )
    );
    return { results: results.filter(Boolean) };
  } catch (e) {
    console.error('fetchNewlyAddedAnime failed:', e);
    return { results: [] };
  }
};

export const fetchAnimeDetails = async (id: number) => {
  const numericId = typeof id === 'number' ? id : Number(id);
  if (!isValidAnilistId(numericId)) {
    return null;
  }

  // Instant return if already cached in memory with relations (sanitized to AniList-native artwork)
  const cached = getSeedItem('anime', numericId);
  if (cached && cached.anilist_raw?.relations) {
    const sanitizedCached = sanitizeAnimeArtworkFields(cached);
    if (
      cached.poster_path !== sanitizedCached.poster_path ||
      cached.backdrop_path !== sanitizedCached.backdrop_path
    ) {
      setSeedItem('anime', numericId, sanitizedCached);
    }
    return sanitizedCached;
  }

  try {
    const [data] = await Promise.all([
      fetchAniList('details', { id: numericId }),
      preloadFribbMapping(),
    ]);
    return await normalizeAniListToTmdb(data?.data?.Media, false, {
      priority: RequestPriority.HERO,
    });
  } catch (e) {
    console.error(`fetchAnimeDetails failed for ${numericId}:`, e);
    return cached ? sanitizeAnimeArtworkFields(cached) : null;
  }
};

export const fetchAnimeByGenre = async (genre: string, perPage = 20, skipTmdbImages = false) => {
  const safeGenre = sanitizeAnilistGenre(genre);
  if (!safeGenre) {
    return { results: [] };
  }

  const safePerPage = clampAnilistPerPage(perPage, 20);
  try {
    const [data] = skipTmdbImages
      ? [await fetchAniList('byGenre', { genre: safeGenre, perPage: safePerPage })]
      : await Promise.all([
          fetchAniList('byGenre', { genre: safeGenre, perPage: safePerPage }),
          preloadFribbMapping(),
        ]);
    const mediaItems = data?.data?.Page?.media || [];
    const results = await Promise.all(
      mediaItems.map((item: any, idx: number) =>
        normalizeAniListToTmdb(item, skipTmdbImages, {
          priority: idx < 4 ? RequestPriority.VISIBLE_CARD : RequestPriority.APPROACHING,
        })
      )
    );
    return { results: results.filter(Boolean) };
  } catch (e) {
    console.error(`fetchAnimeByGenre failed for ${genre}:`, e);
    return { results: [] };
  }
};

export const fetchAnimeByTag = async (tag: string, perPage = 20, skipTmdbImages = false) => {
  const safeTag = sanitizeAnilistTag(tag);
  if (!safeTag) {
    return { results: [] };
  }

  const safePerPage = clampAnilistPerPage(perPage, 20);
  try {
    const [data] = skipTmdbImages
      ? [await fetchAniList('byTag', { perPage: safePerPage, tag: safeTag })]
      : await Promise.all([
          fetchAniList('byTag', { perPage: safePerPage, tag: safeTag }),
          preloadFribbMapping(),
        ]);
    const mediaItems = data?.data?.Page?.media || [];
    const results = await Promise.all(
      mediaItems.map((item: any, idx: number) =>
        normalizeAniListToTmdb(item, skipTmdbImages, {
          priority: idx < 4 ? RequestPriority.VISIBLE_CARD : RequestPriority.APPROACHING,
        })
      )
    );
    return { results: results.filter(Boolean) };
  } catch (e) {
    console.error(`fetchAnimeByTag failed for ${tag}:`, e);
    return { results: [] };
  }
};

export const fetchTopRatedAnime = async (perPage = 20, skipTmdbImages = false, page = 1) => {
  const safePage = clampAnilistPage(page, 1);
  const safePerPage = clampAnilistPerPage(perPage, 20);
  try {
    const [data] = skipTmdbImages
      ? [await fetchAniList('topRated', { page: safePage, perPage: safePerPage })]
      : await Promise.all([
          fetchAniList('topRated', { page: safePage, perPage: safePerPage }),
          preloadFribbMapping(),
        ]);
    const mediaItems = data?.data?.Page?.media || [];
    const results = await Promise.all(
      mediaItems.map((item: any, idx: number) =>
        normalizeAniListToTmdb(item, skipTmdbImages, {
          priority: idx < 4 ? RequestPriority.VISIBLE_CARD : RequestPriority.APPROACHING,
        })
      )
    );
    return { results: results.filter(Boolean) };
  } catch (e) {
    console.error('fetchTopRatedAnime failed:', e);
    return { results: [] };
  }
};

export const fetchTop100Anime = async (perPage = 30, skipTmdbImages = false) => {
  const safePerPage = clampAnilistPerPage(perPage, 30);
  try {
    const [data] = skipTmdbImages
      ? [await fetchAniList('top100', { perPage: safePerPage })]
      : await Promise.all([
          fetchAniList('top100', { perPage: safePerPage }),
          preloadFribbMapping(),
        ]);
    const mediaItems = data?.data?.Page?.media || [];
    const results = await Promise.all(
      mediaItems.map((item: any, idx: number) =>
        normalizeAniListToTmdb(item, skipTmdbImages, {
          priority: idx < 4 ? RequestPriority.VISIBLE_CARD : RequestPriority.APPROACHING,
        })
      )
    );
    return { results: results.filter(Boolean) };
  } catch (e) {
    console.error('fetchTop100Anime failed:', e);
    return { results: [] };
  }
};

export const searchAnime = async (search: string, perPage = 20, skipTmdbImages = false) => {
  const safeSearch = sanitizeAnilistSearchQuery(search);
  if (!safeSearch) {
    return { results: [] };
  }

  const safePerPage = clampAnilistPerPage(perPage, 20);
  try {
    const [data] = skipTmdbImages
      ? [await fetchAniList('search', { perPage: safePerPage, search: safeSearch })]
      : await Promise.all([
          fetchAniList('search', { perPage: safePerPage, search: safeSearch }),
          preloadFribbMapping(),
        ]);
    const mediaItems = data?.data?.Page?.media || [];
    const normalizedResults = (
      await Promise.all(
        mediaItems.map((item: any, idx: number) =>
          normalizeAniListToTmdb(item, skipTmdbImages, {
            preserveAnilistPoster: true,
            // Never assign hidden-paused BACKGROUND priority to awaited search results
            priority: idx < 4 ? RequestPriority.VISIBLE_CARD : RequestPriority.APPROACHING,
          })
        )
      )
    ).filter(Boolean);

    const { results, needsAsyncRootResolutionIds } =
      consolidateAnimeSearchResultsSync(normalizedResults);

    return {
      results,
      rawResults: normalizedResults,
      needsAsyncRootResolutionIds,
    };
  } catch (e) {
    console.error(`searchAnime failed for ${search}:`, e);
    return { results: [] };
  }
};
