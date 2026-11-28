import { resolveAnimeMapping } from './fribb';
import {
  TmdbHttpError,
  canonicalizeAppendToResponse,
  isTransientTmdbError,
  isValidTmdbId,
  isValidTmdbSeasonNumber,
  sanitizeTmdbSearchQuery,
  sanitizeTmdbTitleFallbackQuery,
  tmdbProxyFetch,
} from './tmdbProxy';
import { indexedDbCache } from '../lib/cache/indexedDbCache';

export const IMAGE_BASE_URL = 'https://image.tmdb.org/t/p/w1280';
export const IMAGE_BASE_URL_ORIGINAL = 'https://image.tmdb.org/t/p/original';
export const IMAGE_BASE_URL_W780 = 'https://image.tmdb.org/t/p/w780';
export const IMAGE_BASE_URL_W500 = 'https://image.tmdb.org/t/p/w500';
export const IMAGE_BASE_URL_W300 = 'https://image.tmdb.org/t/p/w300';

const LOGO_CACHE_VERSION = 'v2';
const ORGANIC_IMAGES_CACHE_VERSION = 'v1';
const memoryLogoCache = new Map<string, string | null>();
const inFlightLogos = new Map<string, Promise<string | null>>();
const backgroundRefreshLogos = new Map<string, Promise<void>>();
const memoryOrganicImagesCache = new Map<string, CachedTmdbOrganicImages>();
const inFlightOrganicImages = new Map<string, Promise<CachedTmdbOrganicImages | null>>();
const backgroundRefreshOrganicImages = new Map<string, Promise<void>>();
const failedOrganicBackdropUrls = new Set<string>();
const failedOrganicBackdropTargets = new Set<string>();
const responseCache = new Map<string, any>();
const inFlightRequests = new Map<string, Promise<any>>();
const backgroundRefreshRequests = new Map<string, Promise<void>>();
const seedItemStore = new Map<string, any>();
const preloadedImageUrls = new Set<string>();

interface CachedLogo {
  url: string | null;
  source: string;
  version: string;
  timestamp: number;
}

function isValidCachedLogoRecord(val: unknown): val is CachedLogo {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const candidate = val as CachedLogo;
  if (candidate.version !== LOGO_CACHE_VERSION && candidate.version !== 'v1') return false;
  return typeof candidate.url === 'string' && candidate.url.length > 0;
}

export function isValidTmdbListPayload(val: unknown): val is { results: any[]; [key: string]: any } {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const results = (val as { results?: unknown }).results;
  return Array.isArray(results) && results.length > 0;
}

export function isValidTmdbDetailsPayload(val: unknown): val is Record<string, any> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const id = (val as { id?: unknown }).id;
  return typeof id === 'number' && Number.isFinite(id) && id > 0;
}

export function isValidTmdbSeasonPayload(val: unknown): val is Record<string, any> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const episodes = (val as { episodes?: unknown }).episodes;
  return Array.isArray(episodes);
}

interface TmdbL2FetchOptions<T = any> {
  cacheKey: string;
  fetcher: () => Promise<T>;
  validate: (value: unknown) => boolean;
  onHydrate?: (value: T) => void;
  readSyncFallback?: () => T | null;
  writeSyncFallback?: (value: T) => void;
}

async function fetchWithTmdbL2Cache<T = any>({
  cacheKey,
  fetcher,
  validate,
  onHydrate,
  readSyncFallback,
  writeSyncFallback,
}: TmdbL2FetchOptions<T>): Promise<T> {
  if (responseCache.has(cacheKey)) {
    return responseCache.get(cacheKey) as T;
  }

  if (readSyncFallback) {
    const syncCached = readSyncFallback();
    if (syncCached && validate(syncCached)) {
      onHydrate?.(syncCached);
      responseCache.set(cacheKey, syncCached);
      return syncCached;
    }
  }

  if (inFlightRequests.has(cacheKey)) {
    return inFlightRequests.get(cacheKey)! as Promise<T>;
  }

  const runNetworkFetchAndPersist = async (): Promise<T> => {
    const freshData = await fetcher();
    onHydrate?.(freshData);
    if (validate(freshData)) {
      responseCache.set(cacheKey, freshData);
      writeSyncFallback?.(freshData);
      void indexedDbCache.set('tmdb', cacheKey, freshData, { validate });
    }
    return freshData;
  };

  const p = (async () => {
    try {
      const l2Hit = await indexedDbCache.get<T>('tmdb', cacheKey, { validate });
      if (l2Hit) {
        onHydrate?.(l2Hit.value);
        responseCache.set(cacheKey, l2Hit.value);
        writeSyncFallback?.(l2Hit.value);

        if (l2Hit.status === 'stale' && !backgroundRefreshRequests.has(cacheKey)) {
          const refreshPromise = runNetworkFetchAndPersist()
            .then(() => undefined)
            .catch(() => undefined)
            .finally(() => {
              backgroundRefreshRequests.delete(cacheKey);
            });
          backgroundRefreshRequests.set(cacheKey, refreshPromise);
        }

        return l2Hit.value;
      }
    } catch {
      // Fall through to network fetch if IndexedDB fails
    }

    return runNetworkFetchAndPersist();
  })();

  const tracked = p.finally(() => {
    inFlightRequests.delete(cacheKey);
  });
  inFlightRequests.set(cacheKey, tracked);
  return tracked;
}

export const preloadImageUrl = (url: string | null | undefined): Promise<void> => {
  if (!url || typeof window === 'undefined') return Promise.resolve();
  if (preloadedImageUrls.has(url)) return Promise.resolve();
  preloadedImageUrls.add(url);

  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve();
    img.onerror = () => resolve();
    img.src = url;
  });
};

export const preloadImageUrls = async (urls: (string | null | undefined)[], timeoutMs = 900): Promise<void> => {
  const valid = urls.filter((u): u is string => Boolean(u));
  if (valid.length === 0) return;

  await Promise.race([
    Promise.all(valid.map(u => preloadImageUrl(u))),
    new Promise<void>(resolve => setTimeout(resolve, timeoutMs))
  ]);
};

export const setSeedItem = (type: string, id: number | string, item: any) => {
  if (!id || !item) return;
  const key = `${type}_${id}`;
  const existing = seedItemStore.get(key);
  seedItemStore.set(key, existing ? { ...existing, ...item } : item);
};

export const getSeedItem = (type: string, id: number | string): any | null => {
  if (!id) return null;
  const detailsKey = `details_${type}_${id}`;
  if (responseCache.has(detailsKey)) return responseCache.get(detailsKey);
  return seedItemStore.get(`${type}_${id}`) || null;
};

export const indexSeedItems = (items: any[], defaultType?: string) => {
  if (!Array.isArray(items)) return;
  for (const item of items) {
    if (!item || !item.id) continue;
    const type = item.source === 'anilist'
      ? 'anime'
      : (item.media_type || defaultType || (item.first_air_date ? 'tv' : 'movie'));
    setSeedItem(type, item.id, item);
  }
};

const normalizeLogoUrl = (url: string | null): string | null => {
  if (!url) return null;
  if (url.startsWith('https://image.tmdb.org/t/p/original/')) {
    return url.replace('https://image.tmdb.org/t/p/original/', 'https://image.tmdb.org/t/p/w500/');
  }
  return url;
};

const getLogoCacheKey = (item: any): { cacheKey: string; type: string; id: number | string } | null => {
  if (!item) return null;
  const targetId = item.source === 'anilist'
    ? (item.tmdb_id || item.fribb_mapping?.tmdbTvId || item.fribb_mapping?.tmdbMovieId)
    : item.id;
  if (!targetId) return null;
  const baseType = item.media_type || (item.first_air_date ? 'tv' : 'movie');
  const type = baseType === 'anime' ? (item.tmdb_type || item.anime_format || 'tv') : baseType;
  return {
    cacheKey: `hd_logo_${type}_${targetId}`,
    type,
    id: targetId
  };
};

export const extractBestLogoPath = (logos: any[]): string | null => {
  if (!Array.isArray(logos) || logos.length === 0) return null;
  const sorted = [...logos].sort((a: any, b: any) => (b.vote_average || 0) - (a.vote_average || 0));
  
  // 1. Prefer English PNG logo
  const enPng = sorted.find((l: any) => l.iso_639_1 === 'en' && l.file_path?.endsWith('.png'));
  if (enPng?.file_path) return enPng.file_path;

  // 2. Next, any English logo (including SVG)
  const enLogo = sorted.find((l: any) => l.iso_639_1 === 'en');
  if (enLogo?.file_path) return enLogo.file_path;

  // 3. Next, null or empty language PNG (common for textless/universal logos)
  const nullLangPng = sorted.find((l: any) => (!l.iso_639_1 || l.iso_639_1 === 'null' || l.iso_639_1 === '') && l.file_path?.endsWith('.png'));
  if (nullLangPng?.file_path) return nullLangPng.file_path;

  const nullLangLogo = sorted.find((l: any) => !l.iso_639_1 || l.iso_639_1 === 'null' || l.iso_639_1 === '');
  if (nullLangLogo?.file_path) return nullLangLogo.file_path;

  // 4. Next, Japanese PNG logo (common for official anime title clear logos)
  const jaPng = sorted.find((l: any) => l.iso_639_1 === 'ja' && l.file_path?.endsWith('.png'));
  if (jaPng?.file_path) return jaPng.file_path;

  const jaLogo = sorted.find((l: any) => l.iso_639_1 === 'ja');
  if (jaLogo?.file_path) return jaLogo.file_path;

  // 5. Any PNG logo
  const anyPng = sorted.find((l: any) => l.file_path?.endsWith('.png'));
  if (anyPng?.file_path) return anyPng.file_path;

  // 6. Any logo with highest votes
  return sorted[0]?.file_path || null;
};

// Queue & Concurrency Limiter for logo resolution to prevent network thread saturation and TMDB 429 rate limits
class ConcurrencyQueue {
  private queue: (() => Promise<void>)[] = [];
  private activeCount = 0;
  private maxConcurrency: number;

  constructor(maxConcurrency = 3) {
    this.maxConcurrency = maxConcurrency;
  }

  enqueue<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.queue.push(async () => {
        try {
          const result = await task();
          resolve(result);
        } catch (err) {
          reject(err);
        }
      });
      this.processNext();
    });
  }

  private processNext() {
    if (this.activeCount >= this.maxConcurrency || this.queue.length === 0) {
      return;
    }
    const nextTask = this.queue.shift();
    if (!nextTask) return;

    this.activeCount++;
    nextTask().finally(() => {
      this.activeCount--;
      this.processNext();
    });
  }
}

export const logoQueue = new ConcurrencyQueue(2);

export const primeLogoCache = (type: string, id: number | string, logoFilePathOrUrl: string | null) => {
  if (!id || !type) return;
  const cacheKey = `hd_logo_${type}_${id}`;
  const finalUrl = logoFilePathOrUrl
    ? (logoFilePathOrUrl.startsWith('http') ? normalizeLogoUrl(logoFilePathOrUrl) : `${IMAGE_BASE_URL_W500}${logoFilePathOrUrl}`)
    : null;

  if (finalUrl) {
    memoryLogoCache.set(cacheKey, finalUrl);
    preloadImageUrl(finalUrl);

    const cacheData: CachedLogo = {
      url: finalUrl,
      source: 'TMDB',
      version: LOGO_CACHE_VERSION,
      timestamp: Date.now()
    };

    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        localStorage.setItem(cacheKey, JSON.stringify(cacheData));
      } catch (e) {
        // ignore storage quota errors
      }
    }

    void indexedDbCache.set('tmdb', cacheKey, cacheData, {
      validate: isValidCachedLogoRecord,
    });
  }
};

const CURATED_LOGOS: Record<string, string> = {
  // SPY x FAMILY
  '140960': 'https://image.tmdb.org/t/p/w500/yNj1PfsuudXiXCpGgnMM3hE3b1P.png',
  '142838': 'https://image.tmdb.org/t/p/w500/yNj1PfsuudXiXCpGgnMM3hE3b1P.png',
  '158870': 'https://image.tmdb.org/t/p/w500/yNj1PfsuudXiXCpGgnMM3hE3b1P.png',
  '158871': 'https://image.tmdb.org/t/p/w500/yNj1PfsuudXiXCpGgnMM3hE3b1P.png',
  'tv_120089': 'https://image.tmdb.org/t/p/w500/yNj1PfsuudXiXCpGgnMM3hE3b1P.png',
  'anime_140960': 'https://image.tmdb.org/t/p/w500/yNj1PfsuudXiXCpGgnMM3hE3b1P.png',
  'anime_142838': 'https://image.tmdb.org/t/p/w500/yNj1PfsuudXiXCpGgnMM3hE3b1P.png',
  'anime_158870': 'https://image.tmdb.org/t/p/w500/yNj1PfsuudXiXCpGgnMM3hE3b1P.png',
};

const getCuratedLogo = (item: any): string | null => {
  if (!item) return null;
  const rawTitle = typeof item.title === 'string' ? item.title : item.title?.english || item.title?.romaji || item.name || '';
  if (/spy\s*[x×]\s*family/i.test(rawTitle)) {
    return 'https://image.tmdb.org/t/p/w500/yNj1PfsuudXiXCpGgnMM3hE3b1P.png';
  }
  const idStr = String(item.id);
  if (CURATED_LOGOS[idStr]) return CURATED_LOGOS[idStr];
  const typeId = `${item.source || item.media_type || 'tv'}_${item.id}`;
  if (CURATED_LOGOS[typeId]) return CURATED_LOGOS[typeId];
  if (item.tmdb_id && CURATED_LOGOS[`tv_${item.tmdb_id}`]) return CURATED_LOGOS[`tv_${item.tmdb_id}`];
  return null;
};

export const hasCachedLogoEntry = (item: any): boolean => {
  return Boolean(getCachedLogo(item));
};

export const getCachedLogo = (item: any): string | null => {
  if (!item) return null;

  const curated = getCuratedLogo(item);
  if (curated) return curated;

  if (typeof item.logo_path === 'string' && item.logo_path.length > 0) {
    const url = item.logo_path.startsWith('http')
      ? normalizeLogoUrl(item.logo_path)
      : `${IMAGE_BASE_URL_W500}${item.logo_path}`;
    const info = getLogoCacheKey(item);
    if (info && !memoryLogoCache.has(info.cacheKey)) {
      memoryLogoCache.set(info.cacheKey, url);
    }
    return url;
  }

  if (item.images?.logos) {
    const filePath = extractBestLogoPath(item.images.logos);
    if (filePath) {
      const info = getLogoCacheKey(item);
      if (info) {
        primeLogoCache(info.type, info.id, filePath);
      }
      return `${IMAGE_BASE_URL_W500}${filePath}`;
    }
  }

  const info = getLogoCacheKey(item);
  if (!info) return null;

  if (memoryLogoCache.has(info.cacheKey)) {
    return memoryLogoCache.get(info.cacheKey) ?? null;
  }

  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const cachedData = localStorage.getItem(info.cacheKey);
      if (cachedData) {
        const parsed: CachedLogo = JSON.parse(cachedData);
        if (parsed && (parsed.version === LOGO_CACHE_VERSION || parsed.version === 'v1')) {
          if (typeof parsed.url === 'string' && parsed.url.length > 0) {
            const normalized = normalizeLogoUrl(parsed.url);
            memoryLogoCache.set(info.cacheKey, normalized);
            return normalized;
          }
          memoryLogoCache.set(info.cacheKey, null);
          return null;
        }
      }
    } catch (e) {
      // ignore
    }
  }
  return null;
};

export const resolveLogo = async (item: any): Promise<string | null> => {
  if (!item) return null;

  const curated = getCuratedLogo(item);
  if (curated) return curated;

  if (typeof item.logo_path === 'string' && item.logo_path.length > 0) {
    const url = item.logo_path.startsWith('http')
      ? normalizeLogoUrl(item.logo_path)
      : `${IMAGE_BASE_URL_W500}${item.logo_path}`;
    return url;
  }

  if (item.images?.logos) {
    const filePath = extractBestLogoPath(item.images.logos);
    if (filePath) {
      const info = getLogoCacheKey(item);
      if (info) primeLogoCache(info.type, info.id, filePath);
      return `${IMAGE_BASE_URL_W500}${filePath}`;
    }
  }

  let info = getLogoCacheKey(item);
  if (!info && item.source === 'anilist') {
    try {
      const mapping = await resolveAnimeMapping(item.id);
      if (mapping) {
        if (mapping.tmdbTvId) {
          item.tmdb_id = mapping.tmdbTvId;
          item.tmdb_type = 'tv';
        } else if (mapping.tmdbMovieId) {
          item.tmdb_id = mapping.tmdbMovieId;
          item.tmdb_type = 'movie';
        }
        item.fribb_mapping = mapping;
        info = getLogoCacheKey(item);
      }
    } catch (e) {
      // ignore
    }

    if (!info) {
      const rawTitle = item.title || item.name || '';
      const cleanQuery = sanitizeTmdbTitleFallbackQuery(rawTitle);
      if (cleanQuery) {
        try {
          const searchRes = await tmdbProxyFetch('search/multi', {
            include_adult: false,
            language: 'en-US',
            query: cleanQuery,
          });
          if (searchRes.ok) {
            const sData = await searchRes.json();
            const first = sData.results?.find((r: any) => (r.media_type === 'tv' || r.media_type === 'movie'));
            if (first) {
              item.tmdb_id = first.id;
              item.tmdb_type = first.media_type;
              info = getLogoCacheKey(item);
            }
          }
        } catch (e) {
          // ignore
        }
      }
    }
  }

  if (!info) return null;
  const { cacheKey, type, id } = info;

  if (memoryLogoCache.has(cacheKey)) {
    const inMemory = memoryLogoCache.get(cacheKey);
    if (typeof inMemory === 'string' && inMemory.length > 0) {
      preloadImageUrl(inMemory);
      return inMemory;
    }
    return null;
  }

  if (inFlightLogos.has(cacheKey)) {
    return inFlightLogos.get(cacheKey)!;
  }

  const fetchFromNetworkAndPersistLogo = async (): Promise<string | null> => {
    let finalUrl: string | null = null;
    let source = 'none';

    // 1. Fetch TMDB images without language filter so all logos (en, null, ja) are retrieved
    const validMediaType = type === 'movie' || type === 'tv';
    if (validMediaType && isValidTmdbId(id)) {
      try {
        const res = await tmdbProxyFetch(`${type}/${id}/images`);
        if (res.ok) {
          const data = await res.json();
          const tmdbLogo = extractBestLogoPath(data.logos || []);
          if (tmdbLogo) {
            finalUrl = `${IMAGE_BASE_URL_W500}${tmdbLogo}`;
            source = 'TMDB';
          }
        }
      } catch (error) {
        // ignore
      }

      // 2. If no logo found and it was a TV show, check Movie endpoint (and vice-versa)
      if (!finalUrl) {
        const altType = type === 'tv' ? 'movie' : 'tv';
        try {
          const altRes = await tmdbProxyFetch(`${altType}/${id}/images`);
          if (altRes.ok) {
            const altData = await altRes.json();
            const altLogo = extractBestLogoPath(altData.logos || []);
            if (altLogo) {
              finalUrl = `${IMAGE_BASE_URL_W500}${altLogo}`;
              source = 'TMDB';
            }
          }
        } catch (e) {
          // ignore
        }
      }
    }

    if (finalUrl) {
      memoryLogoCache.set(cacheKey, finalUrl);
      preloadImageUrl(finalUrl);

      const cacheData: CachedLogo = {
        url: finalUrl,
        source,
        version: LOGO_CACHE_VERSION,
        timestamp: Date.now()
      };

      if (typeof window !== 'undefined' && window.localStorage) {
        try {
          localStorage.setItem(cacheKey, JSON.stringify(cacheData));
        } catch (e) {
          // ignore
        }
      }

      void indexedDbCache.set('tmdb', cacheKey, cacheData, {
        validate: isValidCachedLogoRecord,
      });
    } else {
      memoryLogoCache.set(cacheKey, null);
    }

    return finalUrl;
  };

  const fetchTask = async () => {
    try {
      const l2Hit = await indexedDbCache.get<CachedLogo>('tmdb', cacheKey, {
        validate: isValidCachedLogoRecord,
      });
      if (l2Hit && typeof l2Hit.value.url === 'string' && l2Hit.value.url.length > 0) {
        const normalized = normalizeLogoUrl(l2Hit.value.url);
        if (normalized) {
          memoryLogoCache.set(cacheKey, normalized);
          preloadImageUrl(normalized);
          if (typeof window !== 'undefined' && window.localStorage) {
            try {
              localStorage.setItem(cacheKey, JSON.stringify({ ...l2Hit.value, url: normalized }));
            } catch {
              // ignore
            }
          }
          if (l2Hit.status === 'stale' && !backgroundRefreshLogos.has(cacheKey)) {
            const refreshPromise = fetchFromNetworkAndPersistLogo()
              .then(() => undefined)
              .catch(() => undefined)
              .finally(() => {
                backgroundRefreshLogos.delete(cacheKey);
              });
            backgroundRefreshLogos.set(cacheKey, refreshPromise);
          }
          return normalized;
        }
      }
    } catch {
      // Fall through to network fetch if IndexedDB fails
    }

    return fetchFromNetworkAndPersistLogo();
  };

  const queuedPromise = logoQueue.enqueue(fetchTask);
  inFlightLogos.set(cacheKey, queuedPromise);
  try {
    return await queuedPromise;
  } finally {
    inFlightLogos.delete(cacheKey);
  }
};

export const preloadLogosForItems = async (items: any[]): Promise<void> => {
  if (!Array.isArray(items)) return;
  // Filter out items that already have a cached logo to avoid redundant operations
  const uncached = items.filter(item => item && !getCachedLogo(item)).slice(0, 12);
  for (const item of uncached) {
    try {
      const logoUrl = await resolveLogo(item);
      if (logoUrl) {
        if (!item.logo_path) {
          item.logo_path = logoUrl;
        }
        preloadImageUrl(logoUrl);
      }
    } catch (e) {
      // ignore
    }
  }
};

// ============================================================================
// ORGANIC TMDB LANDSCAPE BACKDROPS (PRIMARY) WITH HD CLEAR-LOGO FALLBACK
// ============================================================================

export type TmdbBackdropSize = 'w300' | 'w500' | 'w780' | 'w1280' | 'original';

export interface TmdbBackdropRecord {
  file_path: string;
  width: number;
  height: number;
  aspect_ratio: number;
  iso_639_1: string | null;
  vote_average: number;
  vote_count: number;
}

export interface CachedTmdbOrganicImages {
  id: number;
  mediaType: 'movie' | 'tv';
  selectedBackdropPath: string | null;
  selectedBackdrop: TmdbBackdropRecord | null;
  selectedLogoPath: string | null;
  backdrops: TmdbBackdropRecord[];
  version: string;
  timestamp: number;
}

const VALID_TMDB_FILE_PATH_REGEX = /^\/[A-Za-z0-9._-]+\.(?:jpg|jpeg|png|webp)$/i;
const TMDB_CDN_PREFIX_REGEX = /^https:\/\/image\.tmdb\.org\/t\/p\/(?:w300|w500|w780|w1280|original)(\/[A-Za-z0-9._-]+\.(?:jpg|jpeg|png|webp))$/i;
const MIN_ORGANIC_BACKDROP_WIDTH = 720;
const MIN_ORGANIC_BACKDROP_HEIGHT = 400;
const MIN_ORGANIC_ASPECT_RATIO = 1.5;
const MAX_ORGANIC_ASPECT_RATIO = 2.1;
const TARGET_16_9_ASPECT_RATIO = 16 / 9;

export const organicBackdropQueue = new ConcurrencyQueue(6);

/**
 * Safely constructs a TMDB image CDN URL for a backdrop file_path without
 * duplicating host prefixes or allowing malformed paths.
 */
export function buildTmdbBackdropUrl(
  filePath: unknown,
  size: TmdbBackdropSize = 'w780'
): string | null {
  if (typeof filePath !== 'string') return null;
  const trimmed = filePath.trim();
  if (!trimmed || /[\u0000-\u001f\u007f\s?#\\]/.test(trimmed) || trimmed.includes('..')) {
    return null;
  }

  let cleanPath = trimmed;
  const cdnMatch = TMDB_CDN_PREFIX_REGEX.exec(trimmed);
  if (cdnMatch) {
    cleanPath = cdnMatch[1];
  }

  if (!VALID_TMDB_FILE_PATH_REGEX.test(cleanPath)) {
    return null;
  }

  return `https://image.tmdb.org/t/p/${size}${cleanPath}`;
}

/**
 * Validates and normalizes an individual TMDB backdrop object from `/3/{movie|tv}/{id}/images`.
 * Rejects malformed paths, non-positive or overly low resolutions, and non-landscape orientations.
 */
export function normalizeTmdbBackdropRecord(raw: unknown): TmdbBackdropRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const candidate = raw as Record<string, unknown>;

  if (typeof candidate.file_path !== 'string') return null;
  const trimmedPath = candidate.file_path.trim();
  if (!VALID_TMDB_FILE_PATH_REGEX.test(trimmedPath)) return null;
  if (!buildTmdbBackdropUrl(trimmedPath, 'w780')) return null;

  const width = typeof candidate.width === 'number' ? candidate.width : Number.NaN;
  const height = typeof candidate.height === 'number' ? candidate.height : Number.NaN;
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < MIN_ORGANIC_BACKDROP_WIDTH ||
    height < MIN_ORGANIC_BACKDROP_HEIGHT ||
    width <= height
  ) {
    return null;
  }

  const computedAspect = width / height;
  const rawAspect =
    typeof candidate.aspect_ratio === 'number' &&
    Number.isFinite(candidate.aspect_ratio) &&
    candidate.aspect_ratio > 0
      ? candidate.aspect_ratio
      : computedAspect;

  // Reject inconsistent or non-landscape aspect ratios
  if (
    Math.abs(rawAspect - computedAspect) > 0.2 ||
    computedAspect < MIN_ORGANIC_ASPECT_RATIO ||
    computedAspect > MAX_ORGANIC_ASPECT_RATIO ||
    rawAspect < MIN_ORGANIC_ASPECT_RATIO ||
    rawAspect > MAX_ORGANIC_ASPECT_RATIO
  ) {
    return null;
  }

  let normalizedLang: string | null = null;
  if (
    candidate.iso_639_1 !== null &&
    candidate.iso_639_1 !== undefined &&
    candidate.iso_639_1 !== '' &&
    candidate.iso_639_1 !== 'null' &&
    candidate.iso_639_1 !== 'xx'
  ) {
    if (typeof candidate.iso_639_1 !== 'string') return null;
    const cleanLang = candidate.iso_639_1.trim().toLowerCase();
    if (!/^[a-z]{2}(?:-[a-z]{2})?$/.test(cleanLang)) return null;
    normalizedLang = cleanLang;
  }

  const voteAverage =
    typeof candidate.vote_average === 'number' && Number.isFinite(candidate.vote_average)
      ? Math.max(0, Math.min(10, candidate.vote_average))
      : 0;
  const voteCount =
    typeof candidate.vote_count === 'number' && Number.isFinite(candidate.vote_count)
      ? Math.max(0, Math.trunc(candidate.vote_count))
      : 0;

  return {
    file_path: trimmedPath,
    width: Math.trunc(width),
    height: Math.trunc(height),
    aspect_ratio: Number(rawAspect.toFixed(4)),
    iso_639_1: normalizedLang,
    vote_average: voteAverage,
    vote_count: voteCount,
  };
}

export function isValidTmdbBackdropRecord(raw: unknown): raw is TmdbBackdropRecord {
  return normalizeTmdbBackdropRecord(raw) !== null;
}

function scoreOrganicBackdropCandidate(record: TmdbBackdropRecord): number {
  // 1. Resolution suitability tier (prefer Full HD >= 1920x1080 and HD >= 1280x720)
  let resolutionScore = 8;
  if (record.width >= 1920 && record.height >= 1080) {
    resolutionScore = 30;
  } else if (record.width >= 1280 && record.height >= 720) {
    resolutionScore = 22;
  }
  resolutionScore += Math.min(record.width, 3840) / 1000;

  // 2. Closeness to standard 16:9 (1.7778) landscape framing
  const aspectDelta = Math.abs(record.aspect_ratio - TARGET_16_9_ASPECT_RATIO);
  const aspectScore = Math.max(0, 15 - aspectDelta * 40);

  // 3. Supporting community quality signals (vote_average weighted by vote_count confidence)
  const voteConfidence = Math.min(1, Math.log10(record.vote_count + 1) / 1.5);
  const qualityScore =
    record.vote_average * (0.6 + 0.8 * voteConfidence) +
    Math.min(8, Math.log10(record.vote_count + 1) * 3);

  return resolutionScore + aspectScore + qualityScore;
}

/**
 * Deterministic selection helper for TMDB organic landscape backdrops:
 * 1. Prefers suitable English-tagged (`iso_639_1 === 'en'`) backdrops when available.
 * 2. Includes language-neutral (`iso_639_1 === null`) backdrops as the essential fallback.
 * 3. Preserves other valid language backdrops if neither `en` nor `null` exists.
 * 4. Ranks candidates deterministically using resolution, 16:9 aspect ratio fit,
 *    vote_average + vote_count quality signals, and stable original index tie-breaking.
 */
export function selectBestOrganicBackdrop(backdrops: unknown): TmdbBackdropRecord | null {
  if (!Array.isArray(backdrops) || backdrops.length === 0) return null;

  interface IndexedCandidate {
    record: TmdbBackdropRecord;
    index: number;
    score: number;
  }

  const englishPool: IndexedCandidate[] = [];
  const neutralPool: IndexedCandidate[] = [];
  const fallbackPool: IndexedCandidate[] = [];

  for (let i = 0; i < backdrops.length; i++) {
    const normalized = normalizeTmdbBackdropRecord(backdrops[i]);
    if (!normalized) continue;

    const entry: IndexedCandidate = {
      record: normalized,
      index: i,
      score: scoreOrganicBackdropCandidate(normalized),
    };

    if (
      normalized.iso_639_1 === 'en' ||
      (typeof normalized.iso_639_1 === 'string' && normalized.iso_639_1.startsWith('en-'))
    ) {
      englishPool.push(entry);
    } else if (normalized.iso_639_1 === null) {
      neutralPool.push(entry);
    } else {
      fallbackPool.push(entry);
    }
  }

  const targetPool =
    englishPool.length > 0
      ? englishPool
      : neutralPool.length > 0
      ? neutralPool
      : fallbackPool;

  if (targetPool.length === 0) return null;

  targetPool.sort((a, b) => {
    const scoreDiff = b.score - a.score;
    if (Math.abs(scoreDiff) > 1e-6) return scoreDiff;

    const areaDiff = b.record.width * b.record.height - a.record.width * a.record.height;
    if (areaDiff !== 0) return areaDiff;

    if (b.record.vote_count !== a.record.vote_count) {
      return b.record.vote_count - a.record.vote_count;
    }

    if (b.record.vote_average !== a.record.vote_average) {
      return b.record.vote_average - a.record.vote_average;
    }

    return a.index - b.index;
  });

  return targetPool[0].record;
}

export function extractBestOrganicBackdropPath(backdrops: unknown): string | null {
  const best = selectBestOrganicBackdrop(backdrops);
  return best ? best.file_path : null;
}

export function isValidCachedTmdbOrganicImages(val: unknown): val is CachedTmdbOrganicImages {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const rec = val as CachedTmdbOrganicImages;
  if (rec.version !== ORGANIC_IMAGES_CACHE_VERSION) return false;
  if (rec.mediaType !== 'movie' && rec.mediaType !== 'tv') return false;
  if (typeof rec.id !== 'number' || !isValidTmdbId(rec.id)) return false;
  if (!Array.isArray(rec.backdrops)) return false;
  if (
    rec.selectedBackdropPath !== null &&
    !buildTmdbBackdropUrl(rec.selectedBackdropPath, 'w780')
  ) {
    return false;
  }
  return true;
}

export function isValidTmdbImagesApiResponse(
  val: unknown
): val is { id?: number; backdrops: unknown[]; logos?: unknown[]; posters?: unknown[] } {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  return Array.isArray((val as { backdrops?: unknown }).backdrops);
}

function getOrganicImagesCacheKey(type: 'movie' | 'tv', id: number): string {
  return `organic_images_${ORGANIC_IMAGES_CACHE_VERSION}_${type}_${id}`;
}

function isAnilistMediaItem(item: any): boolean {
  if (!item || typeof item !== 'object') return false;
  return (
    item.source === 'anilist' ||
    item.media_type === 'anime' ||
    Boolean(item.anilist_raw)
  );
}

/**
 * Synchronously resolves `{ type: 'movie' | 'tv', id: number }` for an item if already known.
 * Never assumes an AniList ID is a TMDB ID.
 */
export function getSyncItemTmdbTarget(
  item: any
): { type: 'movie' | 'tv'; id: number } | null {
  if (!item || typeof item !== 'object') return null;

  if (isAnilistMediaItem(item)) {
    const rawFormat =
      item.format ||
      item.anilist_raw?.format ||
      item.anime_format ||
      item.fribb_mapping?.type ||
      '';
    const isMovieFormat =
      String(rawFormat).toUpperCase() === 'MOVIE' || item.tmdb_type === 'movie';

    const mapping = item.fribb_mapping;
    if (mapping && typeof mapping === 'object') {
      if (isMovieFormat && isValidTmdbId(mapping.tmdbMovieId)) {
        return { type: 'movie', id: Number(mapping.tmdbMovieId) };
      }
      if (!isMovieFormat && isValidTmdbId(mapping.tmdbTvId)) {
        return { type: 'tv', id: Number(mapping.tmdbTvId) };
      }
      if (isValidTmdbId(mapping.tmdbTvId)) {
        return { type: 'tv', id: Number(mapping.tmdbTvId) };
      }
      if (isValidTmdbId(mapping.tmdbMovieId)) {
        return { type: 'movie', id: Number(mapping.tmdbMovieId) };
      }
    }

    if (isValidTmdbId(item.tmdb_id)) {
      const explicitType =
        item.tmdb_type === 'movie' || item.tmdb_type === 'tv'
          ? item.tmdb_type
          : isMovieFormat
          ? 'movie'
          : 'tv';
      return { type: explicitType, id: Number(item.tmdb_id) };
    }

    return null;
  }

  if (!isValidTmdbId(item.id)) return null;
  const type: 'movie' | 'tv' =
    item.media_type === 'tv' ||
    (!item.media_type && Boolean(item.first_air_date) && !item.release_date)
      ? 'tv'
      : 'movie';
  return { type, id: Number(item.id) };
}

/**
 * Asynchronously resolves the authoritative TMDB entity type (`'movie' | 'tv'`) and ID
 * for any movie, TV series, or AniList anime (using Fribb mappings).
 * Returns `null` if no valid TMDB mapping exists.
 */
export async function resolveItemTmdbTarget(
  item: any
): Promise<{ type: 'movie' | 'tv'; id: number } | null> {
  if (!item || typeof item !== 'object') return null;

  const syncTarget = getSyncItemTmdbTarget(item);
  if (syncTarget) return syncTarget;

  if (isAnilistMediaItem(item)) {
    const anilistId = Number(item.id);
    if (!Number.isInteger(anilistId) || anilistId <= 0) return null;

    try {
      const mapping = await resolveAnimeMapping(anilistId);
      if (!mapping) return null;

      item.fribb_mapping = mapping;
      const rawFormat =
        item.format ||
        item.anilist_raw?.format ||
        item.anime_format ||
        mapping.type ||
        '';
      const isMovieFormat = String(rawFormat).toUpperCase() === 'MOVIE';

      if (isMovieFormat && isValidTmdbId(mapping.tmdbMovieId)) {
        const id = Number(mapping.tmdbMovieId);
        item.tmdb_id = id;
        item.tmdb_type = 'movie';
        return { type: 'movie', id };
      }
      if (!isMovieFormat && isValidTmdbId(mapping.tmdbTvId)) {
        const id = Number(mapping.tmdbTvId);
        item.tmdb_id = id;
        item.tmdb_type = 'tv';
        return { type: 'tv', id };
      }
      if (isValidTmdbId(mapping.tmdbTvId)) {
        const id = Number(mapping.tmdbTvId);
        item.tmdb_id = id;
        item.tmdb_type = 'tv';
        return { type: 'tv', id };
      }
      if (isValidTmdbId(mapping.tmdbMovieId)) {
        const id = Number(mapping.tmdbMovieId);
        item.tmdb_id = id;
        item.tmdb_type = 'movie';
        return { type: 'movie', id };
      }
    } catch {
      // Fall back to null so existing HD clear-logo composition is used immediately
    }
    return null;
  }

  return null;
}

/**
 * Marks an organic backdrop URL and its target item as failed when an `<img onError>` fires,
 * preventing infinite retry loops and forcing immediate fallback to Miyoro's HD clear-logo composition.
 */
export function markOrganicBackdropFailed(item: any, failedUrl?: string | null): void {
  if (typeof failedUrl === 'string' && failedUrl.length > 0) {
    failedOrganicBackdropUrls.add(failedUrl);
  }
  const target = getSyncItemTmdbTarget(item);
  if (target) {
    failedOrganicBackdropTargets.add(`${target.type}_${target.id}`);
  }
}

/**
 * Synchronously checks L1 memory cache for an already-resolved organic TMDB backdrop URL.
 * - Returns `string` when a valid organic backdrop URL is cached in L1.
 * - Returns `null` when L1 has confirmed no suitable organic backdrop exists or the backdrop failed to load.
 * - Returns `undefined` on L1 cache miss (not yet resolved in memory).
 */
export function getCachedOrganicBackdrop(
  item: any,
  size: TmdbBackdropSize = 'w780'
): string | null | undefined {
  const target = getSyncItemTmdbTarget(item);
  if (!target) return undefined;

  const targetKey = `${target.type}_${target.id}`;
  if (failedOrganicBackdropTargets.has(targetKey)) return null;

  const cacheKey = getOrganicImagesCacheKey(target.type, target.id);
  const cached = memoryOrganicImagesCache.get(cacheKey);
  if (!cached) return undefined;
  if (!cached.selectedBackdropPath) return null;

  const url = buildTmdbBackdropUrl(cached.selectedBackdropPath, size);
  if (!url || failedOrganicBackdropUrls.has(url)) return null;

  return url;
}

function hydrateOrganicImagesL1(
  cacheKey: string,
  record: CachedTmdbOrganicImages
): void {
  memoryOrganicImagesCache.set(cacheKey, record);
  if (
    record.selectedLogoPath &&
    !memoryLogoCache.has(`hd_logo_${record.mediaType}_${record.id}`)
  ) {
    primeLogoCache(record.mediaType, record.id, record.selectedLogoPath);
  }
}

async function fetchFromNetworkAndPersistOrganicImages(
  cacheKey: string,
  type: 'movie' | 'tv',
  id: number
): Promise<CachedTmdbOrganicImages> {
  const res = await organicBackdropQueue.enqueue(() =>
    tmdbProxyFetch(`${type}/${id}/images`, {
      include_image_language: 'en,null',
    })
  );

  if (!res.ok) {
    throw new TmdbHttpError(
      res.status,
      `TMDB images error (${type}/${id}/images): ${res.status}`
    );
  }

  const data = await res.json();
  if (!isValidTmdbImagesApiResponse(data)) {
    throw new TmdbHttpError(
      502,
      `Malformed TMDB images payload for ${type}/${id}`
    );
  }

  const normalizedBackdrops: TmdbBackdropRecord[] = [];
  for (const raw of data.backdrops) {
    const norm = normalizeTmdbBackdropRecord(raw);
    if (norm) normalizedBackdrops.push(norm);
  }

  const selectedBackdrop = selectBestOrganicBackdrop(normalizedBackdrops);
  const selectedLogoPath = Array.isArray(data.logos)
    ? extractBestLogoPath(data.logos)
    : null;

  const record: CachedTmdbOrganicImages = {
    id,
    mediaType: type,
    selectedBackdropPath: selectedBackdrop ? selectedBackdrop.file_path : null,
    selectedBackdrop,
    selectedLogoPath,
    backdrops: normalizedBackdrops.slice(0, 15),
    version: ORGANIC_IMAGES_CACHE_VERSION,
    timestamp: Date.now(),
  };

  hydrateOrganicImagesL1(cacheKey, record);
  void indexedDbCache.set('tmdb', cacheKey, record, {
    validate: isValidCachedTmdbOrganicImages,
  });

  return record;
}

/**
 * Fetches and caches TMDB image metadata (`GET /api/tmdb/{movie|tv}/{id}/images?include_image_language=en,null`)
 * using L1 memory cache -> L2 IndexedDB (`tmdb` namespace) -> `/api/tmdb/*` backend proxy.
 */
export async function fetchTmdbOrganicImages(
  id: number,
  type: 'movie' | 'tv'
): Promise<CachedTmdbOrganicImages | null> {
  if ((type !== 'movie' && type !== 'tv') || !isValidTmdbId(id)) {
    return null;
  }

  const numericId = Number(id);
  const cacheKey = getOrganicImagesCacheKey(type, numericId);

  if (memoryOrganicImagesCache.has(cacheKey)) {
    return memoryOrganicImagesCache.get(cacheKey)!;
  }

  if (inFlightOrganicImages.has(cacheKey)) {
    return inFlightOrganicImages.get(cacheKey)!;
  }

  const promise = (async (): Promise<CachedTmdbOrganicImages | null> => {
    try {
      const l2Hit = await indexedDbCache.get<CachedTmdbOrganicImages>('tmdb', cacheKey, {
        validate: isValidCachedTmdbOrganicImages,
      });

      if (l2Hit) {
        hydrateOrganicImagesL1(cacheKey, l2Hit.value);

        if (l2Hit.status === 'stale' && !backgroundRefreshOrganicImages.has(cacheKey)) {
          const refreshPromise = fetchFromNetworkAndPersistOrganicImages(
            cacheKey,
            type,
            numericId
          )
            .then(() => undefined)
            .catch(() => undefined)
            .finally(() => {
              backgroundRefreshOrganicImages.delete(cacheKey);
            });
          backgroundRefreshOrganicImages.set(cacheKey, refreshPromise);
        }

        return l2Hit.value;
      }
    } catch {
      // Fall through to network fetch if IndexedDB fails
    }

    try {
      return await fetchFromNetworkAndPersistOrganicImages(cacheKey, type, numericId);
    } catch {
      return null;
    }
  })().finally(() => {
    inFlightOrganicImages.delete(cacheKey);
  });

  inFlightOrganicImages.set(cacheKey, promise);
  return promise;
}

/**
 * Resolves the primary organic TMDB landscape backdrop URL for any movie, TV series, or anime item.
 * Returns `null` immediately if no valid mapping or suitable organic backdrop exists or if the request fails,
 * allowing callers to fall back to Miyoro's existing HD clear-logo-over-backdrop composition.
 */
export async function resolveOrganicBackdrop(
  item: any,
  size: TmdbBackdropSize = 'w780'
): Promise<string | null> {
  if (!item || typeof item !== 'object') return null;

  const target = await resolveItemTmdbTarget(item);
  if (!target) return null;

  const targetKey = `${target.type}_${target.id}`;
  if (failedOrganicBackdropTargets.has(targetKey)) return null;

  const cachedSync = getCachedOrganicBackdrop(item, size);
  if (cachedSync) return cachedSync;

  const metadata = await fetchTmdbOrganicImages(target.id, target.type);
  if (!metadata || !metadata.selectedBackdropPath) return null;

  const url = buildTmdbBackdropUrl(metadata.selectedBackdropPath, size);
  if (!url || failedOrganicBackdropUrls.has(url)) return null;

  return url;
}

export const isAnime = (item: any): boolean => {
  if (!item) return false;
  if (item.source === 'anilist') return false;
  
  const isAnimation = item.genre_ids?.includes(16) || item.genres?.some((g: any) => g.id === 16);
  const isJP = item.origin_country?.includes('JP') || item.original_language === 'ja';
  
  if (isAnimation && isJP) return true;
  if (item.original_language === 'ja' && (item.media_type === 'tv' || item.type === 'Scripted')) return true;
  
  return false;
};

export const filterOutAnime = (results: any[]): any[] => {
  if (!Array.isArray(results)) return [];
  return results.filter(item => !isAnime(item));
};

export const fetchTrending = async () => {
  const cacheKey = 'trending_all_day';
  try {
    return await fetchWithTmdbL2Cache({
      cacheKey,
      validate: isValidTmdbListPayload,
      onHydrate: (data) => {
        if (data && Array.isArray(data.results)) {
          data.results = filterOutAnime(data.results);
          indexSeedItems(data.results);
        }
      },
      fetcher: async () => {
        const res = await tmdbProxyFetch('trending/all/day', { language: 'en-US' });
        if (!res.ok) throw new TmdbHttpError(res.status, `TMDB trending error: ${res.status}`);
        const data = await res.json();
        if (data && Array.isArray(data.results)) {
          data.results = filterOutAnime(data.results);
        }
        return data;
      },
    });
  } catch (error) {
    console.warn("fetchTrending failed:", error);
    return { results: [] };
  }
};

export const fetchTop10 = async () => {
  const cacheKey = 'tv_popular_1';
  try {
    return await fetchWithTmdbL2Cache({
      cacheKey,
      validate: isValidTmdbListPayload,
      onHydrate: (data) => {
        if (data && Array.isArray(data.results)) {
          data.results = filterOutAnime(data.results);
          data.results.forEach((r: any) => { r.media_type = 'tv'; });
          indexSeedItems(data.results, 'tv');
        }
      },
      fetcher: async () => {
        const res = await tmdbProxyFetch('tv/popular', { language: 'en-US', page: 1 });
        if (!res.ok) throw new TmdbHttpError(res.status, `TMDB popular TV error: ${res.status}`);
        const data = await res.json();
        if (data && Array.isArray(data.results)) {
          data.results = filterOutAnime(data.results);
          data.results.forEach((r: any) => { r.media_type = 'tv'; });
        }
        return data;
      },
    });
  } catch (error) {
    console.warn("fetchTop10 failed:", error);
    return { results: [] };
  }
};

export const fetchMovieTop10 = async () => {
  const cacheKey = 'movie_popular_1';
  try {
    return await fetchWithTmdbL2Cache({
      cacheKey,
      validate: isValidTmdbListPayload,
      onHydrate: (data) => {
        if (data && Array.isArray(data.results)) {
          data.results = filterOutAnime(data.results);
          data.results.forEach((r: any) => { r.media_type = 'movie'; });
          indexSeedItems(data.results, 'movie');
        }
      },
      fetcher: async () => {
        const res = await tmdbProxyFetch('movie/popular', { language: 'en-US', page: 1 });
        if (!res.ok) throw new TmdbHttpError(res.status, `TMDB popular movies error: ${res.status}`);
        const data = await res.json();
        if (data && Array.isArray(data.results)) {
          data.results = filterOutAnime(data.results);
          data.results.forEach((r: any) => { r.media_type = 'movie'; });
        }
        return data;
      },
    });
  } catch (error) {
    console.warn("fetchMovieTop10 failed:", error);
    return { results: [] };
  }
};

export const fetchTopRatedTV = async () => {
  const cacheKey = 'tv_top_rated_1';
  try {
    return await fetchWithTmdbL2Cache({
      cacheKey,
      validate: isValidTmdbListPayload,
      onHydrate: (data) => {
        if (data && Array.isArray(data.results)) {
          data.results = filterOutAnime(data.results);
          data.results.forEach((r: any) => { r.media_type = 'tv'; });
          indexSeedItems(data.results, 'tv');
        }
      },
      fetcher: async () => {
        const res = await tmdbProxyFetch('tv/top_rated', { language: 'en-US', page: 1 });
        if (!res.ok) throw new TmdbHttpError(res.status, `TMDB top rated TV error: ${res.status}`);
        const data = await res.json();
        if (data && Array.isArray(data.results)) {
          data.results = filterOutAnime(data.results);
          data.results.forEach((r: any) => { r.media_type = 'tv'; });
        }
        return data;
      },
    });
  } catch (error) {
    console.warn("fetchTopRatedTV failed:", error);
    return { results: [] };
  }
};

export const fetchAnime = async () => {
  try {
    const res = await tmdbProxyFetch('discover/tv', {
      include_adult: false,
      language: 'en-US',
      origin_country: 'JP',
      page: 1,
      sort_by: 'popularity.desc',
      with_genres: 16,
    });
    if (!res.ok) throw new TmdbHttpError(res.status, `TMDB discover anime error: ${res.status}`);
    return await res.json();
  } catch (error) {
    console.warn("fetchAnime failed:", error);
    return { results: [] };
  }
};

export const fetchAllTimeFavorites = async () => {
  const cacheKey = 'movie_top_rated_1';
  try {
    return await fetchWithTmdbL2Cache({
      cacheKey,
      validate: isValidTmdbListPayload,
      onHydrate: (data) => {
        if (data && Array.isArray(data.results)) {
          data.results = filterOutAnime(data.results);
          indexSeedItems(data.results, 'movie');
        }
      },
      fetcher: async () => {
        const res = await tmdbProxyFetch('movie/top_rated', { language: 'en-US', page: 1 });
        if (!res.ok) throw new TmdbHttpError(res.status, `TMDB top rated movies error: ${res.status}`);
        const data = await res.json();
        if (data && Array.isArray(data.results)) {
          data.results = filterOutAnime(data.results);
        }
        return data;
      },
    });
  } catch (error) {
    console.warn("fetchAllTimeFavorites failed:", error);
    return { results: [] };
  }
};

function hydrateTmdbDetailsState(id: number, type: 'movie' | 'tv', data: any): void {
  if (!data || typeof data !== 'object') return;
  data.media_type = type;
  const bestLogo = extractBestLogoPath(data.images?.logos || []);
  primeLogoCache(type, id, bestLogo || data.logo_path || null);
  if (bestLogo) {
    data.logo_path = `${IMAGE_BASE_URL_W500}${bestLogo}`;
  } else if (typeof data.logo_path !== 'string') {
    data.logo_path = null;
  }

  // Pre-populate trailer cache if videos were returned
  if (data.videos?.results) {
    const videos = data.videos.results;
    const officialTrailer = videos.find((v: any) => v.site === 'YouTube' && v.type === 'Trailer' && v.official);
    const anyTrailer = videos.find((v: any) => v.site === 'YouTube' && v.type === 'Trailer');
    const anyVideo = videos.find((v: any) => v.site === 'YouTube');
    const trailerKey = officialTrailer?.key || anyTrailer?.key || anyVideo?.key || null;
    trailerCache.set(`${type}_${id}`, trailerKey);
  }

  // Pre-populate season 1 cache if returned
  if (type === 'tv' && data['season/1']) {
    const season1Key = `tv_season_${id}_1`;
    responseCache.set(season1Key, data['season/1']);
    void indexedDbCache.set('tmdb', season1Key, data['season/1'], {
      validate: isValidTmdbSeasonPayload,
    });
  }

  setSeedItem(type, id, data);
}

export const fetchDetails = async (id: number, type: 'movie' | 'tv' = 'tv', retries = 2): Promise<any> => {
  if (!isValidTmdbId(id)) {
    throw new TmdbHttpError(400, `Invalid TMDB ${type} id: ${id}`, 'INVALID_ID');
  }

  const cacheKey = `details_${type}_${id}`;
  if (responseCache.has(cacheKey)) return responseCache.get(cacheKey);
  if (inFlightRequests.has(cacheKey)) return inFlightRequests.get(cacheKey)!;

  const fetchDetailsNetwork = async (remainingRetries: number): Promise<any> => {
    try {
      const append = canonicalizeAppendToResponse(
        type === 'tv'
          ? ['images', 'credits', 'content_ratings', 'release_dates', 'videos', 'season/1']
          : ['images', 'credits', 'content_ratings', 'release_dates', 'videos']
      );
      const res = await tmdbProxyFetch(`${type}/${id}`, { append_to_response: append });
      if (!res.ok) {
        throw new TmdbHttpError(res.status, `TMDB details error (${type}/${id}): ${res.status}`);
      }
      const data = await res.json();
      if (data && isValidTmdbDetailsPayload(data)) {
        hydrateTmdbDetailsState(id, type, data);
        responseCache.set(cacheKey, data);
        void indexedDbCache.set('tmdb', cacheKey, data, {
          validate: isValidTmdbDetailsPayload,
        });
      }
      return data;
    } catch (error) {
      if (remainingRetries > 0 && isTransientTmdbError(error)) {
        await new Promise(resolve => setTimeout(resolve, 200));
        return fetchDetailsNetwork(remainingRetries - 1);
      }
      console.warn("fetchDetails failed:", error);
      throw error;
    }
  };

  const p = (async () => {
    try {
      const l2Hit = await indexedDbCache.get<any>('tmdb', cacheKey, {
        validate: isValidTmdbDetailsPayload,
      });
      if (l2Hit) {
        hydrateTmdbDetailsState(id, type, l2Hit.value);
        responseCache.set(cacheKey, l2Hit.value);
        if (l2Hit.status === 'stale' && !backgroundRefreshRequests.has(cacheKey)) {
          const refreshPromise = fetchDetailsNetwork(retries)
            .then(() => undefined)
            .catch(() => undefined)
            .finally(() => {
              backgroundRefreshRequests.delete(cacheKey);
            });
          backgroundRefreshRequests.set(cacheKey, refreshPromise);
        }
        return l2Hit.value;
      }
    } catch {
      // Fall through to network fetch if IndexedDB fails
    }

    return fetchDetailsNetwork(retries);
  })().finally(() => {
    inFlightRequests.delete(cacheKey);
  });

  inFlightRequests.set(cacheKey, p);
  return p;
};

const trailerCache = new Map<string, string | null>();

export const fetchTrailer = async (id: number, type: 'movie' | 'tv' = 'tv'): Promise<string | null> => {
  if (!isValidTmdbId(id)) return null;

  const cacheKey = `${type}_${id}`;
  if (trailerCache.has(cacheKey)) {
    return trailerCache.get(cacheKey)!;
  }
  
  try {
    const res = await tmdbProxyFetch(`${type}/${id}/videos`, { language: 'en-US' });
    if (!res.ok) return null;
    const data = await res.json();
    const videos = data.results || [];
    
    const officialTrailer = videos.find(
      (v: any) => v.site === 'YouTube' && v.type === 'Trailer' && v.official
    );
    const anyTrailer = videos.find(
      (v: any) => v.site === 'YouTube' && v.type === 'Trailer'
    );
    const anyVideo = videos.find((v: any) => v.site === 'YouTube');
    
    const trailerKey = officialTrailer?.key || anyTrailer?.key || anyVideo?.key || null;
    
    trailerCache.set(cacheKey, trailerKey);
    return trailerKey;
  } catch (error) {
    return null;
  }
};

export const fetchByGenre = async (genreId: number) => {
  const cacheKey = `movie_genre_${genreId}`;
  try {
    return await fetchWithTmdbL2Cache({
      cacheKey,
      validate: isValidTmdbListPayload,
      onHydrate: (data) => {
        if (data && Array.isArray(data.results)) {
          data.results = filterOutAnime(data.results);
          data.results.forEach((r: any) => { r.media_type = 'movie'; });
          indexSeedItems(data.results, 'movie');
        }
      },
      fetcher: async () => {
        const res = await tmdbProxyFetch('discover/movie', {
          include_adult: false,
          language: 'en-US',
          page: 1,
          sort_by: 'popularity.desc',
          with_genres: genreId,
        });
        if (!res.ok) throw new TmdbHttpError(res.status, `TMDB discover movie genre error: ${res.status}`);
        const data = await res.json();
        if (data && Array.isArray(data.results)) {
          data.results = filterOutAnime(data.results);
          data.results.forEach((r: any) => { r.media_type = 'movie'; });
        }
        return data;
      },
    });
  } catch (error) {
    console.warn(`fetchByGenre failed for genre ${genreId}:`, error);
    return { results: [] };
  }
};

export const fetchTVByGenre = async (genreId: number) => {
  const cacheKey = `tv_genre_${genreId}`;
  try {
    return await fetchWithTmdbL2Cache({
      cacheKey,
      validate: isValidTmdbListPayload,
      onHydrate: (data) => {
        if (data && Array.isArray(data.results)) {
          data.results = filterOutAnime(data.results);
          data.results.forEach((r: any) => { r.media_type = 'tv'; });
          indexSeedItems(data.results, 'tv');
        }
      },
      fetcher: async () => {
        const res = await tmdbProxyFetch('discover/tv', {
          include_adult: false,
          language: 'en-US',
          page: 1,
          sort_by: 'popularity.desc',
          with_genres: genreId,
        });
        if (!res.ok) throw new TmdbHttpError(res.status, `TMDB discover TV genre error: ${res.status}`);
        const data = await res.json();
        if (data && Array.isArray(data.results)) {
          data.results = filterOutAnime(data.results);
          data.results.forEach((r: any) => { r.media_type = 'tv'; });
        }
        return data;
      },
    });
  } catch (error) {
    console.warn(`fetchTVByGenre failed for genre ${genreId}:`, error);
    return { results: [] };
  }
};

export const fetchTVSeason = async (tvId: number, seasonNumber: number, retries = 2): Promise<any> => {
  if (!isValidTmdbId(tvId) || !isValidTmdbSeasonNumber(seasonNumber)) {
    throw new TmdbHttpError(400, `Invalid TMDB TV season parameters (${tvId}, ${seasonNumber})`, 'INVALID_SEASON_PARAMS');
  }

  const cacheKey = `tv_season_${tvId}_${seasonNumber}`;
  if (responseCache.has(cacheKey)) return responseCache.get(cacheKey);
  if (inFlightRequests.has(cacheKey)) return inFlightRequests.get(cacheKey)!;

  const fetchSeasonNetwork = async (remainingRetries: number): Promise<any> => {
    try {
      const res = await tmdbProxyFetch(`tv/${tvId}/season/${seasonNumber}`, { language: 'en-US' });
      if (!res.ok) {
        throw new TmdbHttpError(res.status, `TMDB TV season error (${tvId}/season/${seasonNumber}): ${res.status}`);
      }
      const data = await res.json();
      if (isValidTmdbSeasonPayload(data)) {
        responseCache.set(cacheKey, data);
        void indexedDbCache.set('tmdb', cacheKey, data, {
          validate: isValidTmdbSeasonPayload,
        });
      }
      return data;
    } catch (error) {
      if (remainingRetries > 0 && isTransientTmdbError(error)) {
        await new Promise(resolve => setTimeout(resolve, 200));
        return fetchSeasonNetwork(remainingRetries - 1);
      }
      console.warn(`fetchTVSeason failed for tv ${tvId} season ${seasonNumber}:`, error);
      throw error;
    }
  };

  const p = (async () => {
    try {
      const l2Hit = await indexedDbCache.get<any>('tmdb', cacheKey, {
        validate: isValidTmdbSeasonPayload,
      });
      if (l2Hit) {
        responseCache.set(cacheKey, l2Hit.value);
        if (l2Hit.status === 'stale' && !backgroundRefreshRequests.has(cacheKey)) {
          const refreshPromise = fetchSeasonNetwork(retries)
            .then(() => undefined)
            .catch(() => undefined)
            .finally(() => {
              backgroundRefreshRequests.delete(cacheKey);
            });
          backgroundRefreshRequests.set(cacheKey, refreshPromise);
        }
        return l2Hit.value;
      }
    } catch {
      // Fall through to network fetch if IndexedDB fails
    }

    return fetchSeasonNetwork(retries);
  })().finally(() => {
    inFlightRequests.delete(cacheKey);
  });

  inFlightRequests.set(cacheKey, p);
  return p;
};

let cachedProviders: any[] = [];
export const fetchProviderLogos = async () => {
  if (cachedProviders.length > 0) return cachedProviders;
  const cacheKey = 'watch_providers_movie_en';
  try {
    const providers = await fetchWithTmdbL2Cache<any[]>({
      cacheKey,
      validate: (val): val is any[] => Array.isArray(val) && val.length > 0,
      onHydrate: (val) => {
        if (Array.isArray(val) && val.length > 0) {
          cachedProviders = val;
        }
      },
      fetcher: async () => {
        const res = await tmdbProxyFetch('watch/providers/movie', { language: 'en-US' });
        if (!res.ok) throw new TmdbHttpError(res.status, `TMDB watch providers error: ${res.status}`);
        const data = await res.json();
        return Array.isArray(data?.results) ? data.results : [];
      },
    });
    cachedProviders = providers;
    return cachedProviders;
  } catch (error) {
    console.warn("fetchProviderLogos failed:", error);
    return [];
  }
};

export const fetchByProvider = async (providerId: number, page: number = 1) => {
  const cacheKey = `provider_movie_${providerId}_p${page}`;
  try {
    return await fetchWithTmdbL2Cache({
      cacheKey,
      validate: isValidTmdbListPayload,
      onHydrate: (data) => {
        if (data && Array.isArray(data.results)) {
          data.results = filterOutAnime(data.results);
          data.results.forEach((r: any) => { r.media_type = 'movie'; });
          indexSeedItems(data.results, 'movie');
        }
      },
      fetcher: async () => {
        const res = await tmdbProxyFetch('discover/movie', {
          include_adult: false,
          language: 'en-US',
          page,
          sort_by: 'popularity.desc',
          watch_region: 'US',
          with_watch_providers: providerId,
        });
        if (!res.ok) throw new TmdbHttpError(res.status, `TMDB provider movies error: ${res.status}`);
        const data = await res.json();
        if (data && Array.isArray(data.results)) {
          data.results = filterOutAnime(data.results);
          data.results.forEach((r: any) => { r.media_type = 'movie'; });
        }
        return data;
      },
    });
  } catch (error) {
    console.warn(`fetchByProvider failed for provider ${providerId}:`, error);
    return { results: [] };
  }
};

export const fetchTVByProvider = async (providerId: number, page: number = 1) => {
  const cacheKey = `provider_tv_${providerId}_p${page}`;
  try {
    return await fetchWithTmdbL2Cache({
      cacheKey,
      validate: isValidTmdbListPayload,
      onHydrate: (data) => {
        if (data && Array.isArray(data.results)) {
          data.results = filterOutAnime(data.results);
          data.results.forEach((r: any) => { r.media_type = 'tv'; });
          indexSeedItems(data.results, 'tv');
        }
      },
      fetcher: async () => {
        const res = await tmdbProxyFetch('discover/tv', {
          include_adult: false,
          language: 'en-US',
          page,
          sort_by: 'popularity.desc',
          watch_region: 'US',
          with_watch_providers: providerId,
        });
        if (!res.ok) throw new TmdbHttpError(res.status, `TMDB provider TV error: ${res.status}`);
        const data = await res.json();
        if (data && Array.isArray(data.results)) {
          data.results = filterOutAnime(data.results);
          data.results.forEach((r: any) => { r.media_type = 'tv'; });
        }
        return data;
      },
    });
  } catch (error) {
    console.warn(`fetchTVByProvider failed for provider ${providerId}:`, error);
    return { results: [] };
  }
};

export const searchMovies = async (query: string) => {
  const cleanQuery = sanitizeTmdbSearchQuery(query);
  if (!cleanQuery) return { results: [] };

  try {
    const res = await tmdbProxyFetch('search/movie', {
      include_adult: false,
      language: 'en-US',
      page: 1,
      query: cleanQuery,
    });
    if (!res.ok) throw new TmdbHttpError(res.status, `TMDB search movie error: ${res.status}`);
    const data = await res.json();
    if (data && data.results) {
      data.results = filterOutAnime(data.results);
      data.results.forEach((r: any) => { r.media_type = 'movie'; });
      indexSeedItems(data.results, 'movie');
    }
    return data;
  } catch (error) {
    console.warn("searchMovies failed:", error);
    return { results: [] };
  }
};

export const searchTV = async (query: string) => {
  const cleanQuery = sanitizeTmdbSearchQuery(query);
  if (!cleanQuery) return { results: [] };

  try {
    const res = await tmdbProxyFetch('search/tv', {
      include_adult: false,
      language: 'en-US',
      page: 1,
      query: cleanQuery,
    });
    if (!res.ok) throw new TmdbHttpError(res.status, `TMDB search TV error: ${res.status}`);
    const data = await res.json();
    if (data && data.results) {
      data.results = filterOutAnime(data.results);
      data.results.forEach((r: any) => { r.media_type = 'tv'; });
      indexSeedItems(data.results, 'tv');
    }
    return data;
  } catch (error) {
    console.warn("searchTV failed:", error);
    return { results: [] };
  }
};

// ============================================================================
// MIYORO DISCOVER — TRENDING ACTORS, DETAILS & COMBINED CREDITS
// ============================================================================

export interface TrendingActorSummary {
  id: number;
  name: string;
  original_name?: string;
  profile_path: string;
  known_for_department: string;
  popularity: number;
  known_for?: any[];
}

export interface ActorDetails {
  id: number;
  name: string;
  biography: string;
  profile_path: string | null;
  known_for_department: string;
  popularity: number;
  birthday: string | null;
  deathday: string | null;
  place_of_birth: string | null;
  also_known_as?: string[];
}

export interface ActorCreditItem {
  id: number;
  media_type: 'movie' | 'tv';
  title: string;
  name: string;
  original_title?: string;
  original_name?: string;
  poster_path: string;
  backdrop_path: string | null;
  character: string;
  popularity: number;
  vote_average: number;
  vote_count: number;
  release_date?: string;
  first_air_date?: string;
  release_year: number | null;
  episode_count?: number;
  genre_ids?: number[];
  overview?: string;
  credit_order?: number;
}

const personApiQueue = new ConcurrencyQueue(3);
const PERSON_STORAGE_PREFIX = 'miyoro_discover_v1_';

const readSessionCache = <T>(key: string): T | null => {
  if (typeof window === 'undefined' || !window.sessionStorage) return null;
  try {
    const raw = window.sessionStorage.getItem(`${PERSON_STORAGE_PREFIX}${key}`);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
};

const writeSessionCache = (key: string, value: any): void => {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    window.sessionStorage.setItem(`${PERSON_STORAGE_PREFIX}${key}`, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
};

export const fetchTrendingPeople = async (
  timeWindow: 'week' | 'day' = 'week',
  page: number = 1
): Promise<{ results: TrendingActorSummary[]; page: number; total_pages: number }> => {
  const cacheKey = `trending_person_${timeWindow}_p${page}`;
  const isValidTrendingPeople = (
    val: unknown
  ): val is { results: TrendingActorSummary[]; page: number; total_pages: number } =>
    Boolean(val && typeof val === 'object' && Array.isArray((val as any).results));

  return fetchWithTmdbL2Cache({
    cacheKey,
    validate: isValidTrendingPeople,
    readSyncFallback: () =>
      readSessionCache<{ results: TrendingActorSummary[]; page: number; total_pages: number }>(cacheKey),
    writeSyncFallback: (val) => writeSessionCache(cacheKey, val),
    onHydrate: (data) => {
      if (data && Array.isArray(data.results)) {
        for (const person of data.results) {
          if (person && Array.isArray(person.known_for)) {
            indexSeedItems(person.known_for);
          }
        }
      }
    },
    fetcher: async () => {
      const res = await tmdbProxyFetch(`trending/person/${timeWindow}`, {
        language: 'en-US',
        page,
      });
      if (!res.ok) {
        throw new TmdbHttpError(res.status, `TMDB trending person error: ${res.status}`);
      }
      const data = await res.json();
      const rawResults: any[] = Array.isArray(data?.results) ? data.results : [];

      const seenIds = new Set<number>();
      const filtered: TrendingActorSummary[] = [];

      for (const person of rawResults) {
        if (!person || typeof person.id !== 'number') continue;
        if (person.known_for_department !== 'Acting') continue;
        if (typeof person.profile_path !== 'string' || person.profile_path.trim().length === 0) continue;
        if (seenIds.has(person.id)) continue;
        seenIds.add(person.id);

        if (Array.isArray(person.known_for)) {
          indexSeedItems(person.known_for);
        }

        filtered.push({
          id: person.id,
          name: person.name || person.original_name || 'Unknown Actor',
          original_name: person.original_name,
          profile_path: person.profile_path,
          known_for_department: person.known_for_department,
          popularity: typeof person.popularity === 'number' ? person.popularity : 0,
          known_for: Array.isArray(person.known_for) ? person.known_for : [],
        });
      }

      // Preserve TMDB's popularity ordering
      filtered.sort((a, b) => (b.popularity || 0) - (a.popularity || 0));

      return {
        results: filtered,
        page: typeof data?.page === 'number' ? data.page : page,
        total_pages: typeof data?.total_pages === 'number' ? data.total_pages : 1,
      };
    },
  });
};

export const fetchPersonDetails = async (personId: number): Promise<ActorDetails> => {
  if (!isValidTmdbId(personId)) {
    throw new TmdbHttpError(400, `Invalid TMDB person id: ${personId}`, 'INVALID_ID');
  }

  const cacheKey = `person_details_${personId}`;
  const isValidActorDetails = (val: unknown): val is ActorDetails =>
    Boolean(val && typeof val === 'object' && typeof (val as ActorDetails).id === 'number');

  return fetchWithTmdbL2Cache({
    cacheKey,
    validate: isValidActorDetails,
    readSyncFallback: () => readSessionCache<ActorDetails>(cacheKey),
    writeSyncFallback: (val) => writeSessionCache(cacheKey, val),
    fetcher: () =>
      personApiQueue.enqueue(async () => {
        const res = await tmdbProxyFetch(`person/${personId}`, { language: 'en-US' });
        if (!res.ok) {
          throw new TmdbHttpError(res.status, `TMDB person details error (${personId}): ${res.status}`);
        }
        const data = await res.json();
        const details: ActorDetails = {
          id: data.id,
          name: data.name || 'Unknown Actor',
          biography: typeof data.biography === 'string' ? data.biography.trim() : '',
          profile_path: data.profile_path || null,
          known_for_department: data.known_for_department || 'Acting',
          popularity: typeof data.popularity === 'number' ? data.popularity : 0,
          birthday: data.birthday || null,
          deathday: data.deathday || null,
          place_of_birth: data.place_of_birth || null,
          also_known_as: Array.isArray(data.also_known_as) ? data.also_known_as : [],
        };
        return details;
      }),
  });
};

export const fetchPersonCombinedCredits = async (personId: number): Promise<ActorCreditItem[]> => {
  if (!isValidTmdbId(personId)) {
    throw new TmdbHttpError(400, `Invalid TMDB person id: ${personId}`, 'INVALID_ID');
  }

  const cacheKey = `person_combined_credits_${personId}`;
  const isValidCreditsList = (val: unknown): val is ActorCreditItem[] => Array.isArray(val);

  return fetchWithTmdbL2Cache({
    cacheKey,
    validate: isValidCreditsList,
    readSyncFallback: () => readSessionCache<ActorCreditItem[]>(cacheKey),
    writeSyncFallback: (val) => writeSessionCache(cacheKey, val),
    onHydrate: (credits) => {
      if (Array.isArray(credits)) {
        indexSeedItems(credits);
      }
    },
    fetcher: () =>
      personApiQueue.enqueue(async () => {
        const res = await tmdbProxyFetch(`person/${personId}/combined_credits`, { language: 'en-US' });
        if (!res.ok) {
          throw new TmdbHttpError(res.status, `TMDB combined credits error (${personId}): ${res.status}`);
        }
        const data = await res.json();
        const rawCast: any[] = Array.isArray(data?.cast) ? data.cast : [];

        const dedupedMap = new Map<string, ActorCreditItem>();

        for (const entry of rawCast) {
          if (!entry || typeof entry.id !== 'number') continue;
          const mediaType: 'movie' | 'tv' | null =
            entry.media_type === 'movie'
              ? 'movie'
              : entry.media_type === 'tv'
              ? 'tv'
              : entry.first_air_date
              ? 'tv'
              : entry.release_date
              ? 'movie'
              : null;
          if (!mediaType) continue;

          if (typeof entry.poster_path !== 'string' || entry.poster_path.trim().length === 0) {
            continue;
          }

          const key = `${mediaType}_${entry.id}`;
          const rawDate = entry.release_date || entry.first_air_date || '';
          const parsedYear = rawDate ? parseInt(String(rawDate).slice(0, 4), 10) : null;
          const releaseYear = parsedYear && !Number.isNaN(parsedYear) ? parsedYear : null;
          const cleanChar = typeof entry.character === 'string' ? entry.character.trim() : '';

          const existing = dedupedMap.get(key);
          if (existing) {
            if (
              cleanChar &&
              !existing.character.toLowerCase().includes(cleanChar.toLowerCase())
            ) {
              existing.character = existing.character
                ? `${existing.character} / ${cleanChar}`
                : cleanChar;
            }
            if ((entry.popularity || 0) > existing.popularity) {
              existing.popularity = entry.popularity;
            }
            continue;
          }

          const itemTitle = entry.title || entry.name || entry.original_title || entry.original_name || 'Untitled';
          const creditItem: ActorCreditItem = {
            id: entry.id,
            media_type: mediaType,
            title: itemTitle,
            name: entry.name || itemTitle,
            original_title: entry.original_title,
            original_name: entry.original_name,
            poster_path: entry.poster_path,
            backdrop_path: entry.backdrop_path || null,
            character: cleanChar,
            popularity: typeof entry.popularity === 'number' ? entry.popularity : 0,
            vote_average: typeof entry.vote_average === 'number' ? entry.vote_average : 0,
            vote_count: typeof entry.vote_count === 'number' ? entry.vote_count : 0,
            release_date: entry.release_date,
            first_air_date: entry.first_air_date,
            release_year: releaseYear,
            episode_count: typeof entry.episode_count === 'number' ? entry.episode_count : undefined,
            genre_ids: Array.isArray(entry.genre_ids) ? entry.genre_ids : [],
            overview: entry.overview || '',
            credit_order: typeof entry.order === 'number' ? entry.order : 999,
          };

          dedupedMap.set(key, creditItem);
        }

        const credits = Array.from(dedupedMap.values());

        // Sort sensibly: prioritize weighted popularity + vote count so major film/TV roles appear first
        credits.sort((a, b) => {
          const scoreA = (a.popularity || 0) + Math.min(a.vote_count || 0, 5000) * 0.015;
          const scoreB = (b.popularity || 0) + Math.min(b.vote_count || 0, 5000) * 0.015;
          return scoreB - scoreA;
        });

        return credits;
      }),
  });
};

export const getCachedPersonDetails = (personId: number): ActorDetails | null => {
  const cacheKey = `person_details_${personId}`;
  if (responseCache.has(cacheKey)) return responseCache.get(cacheKey);
  return readSessionCache<ActorDetails>(cacheKey);
};

export const getCachedPersonCombinedCredits = (personId: number): ActorCreditItem[] | null => {
  const cacheKey = `person_combined_credits_${personId}`;
  if (responseCache.has(cacheKey)) return responseCache.get(cacheKey);
  return readSessionCache<ActorCreditItem[]>(cacheKey);
};

/** Clears the in-memory TMDB response, logo, organic backdrop, trailer, provider, and seed caches (primarily for unit tests). */
export function resetTmdbClientCache(): void {
  memoryLogoCache.clear();
  inFlightLogos.clear();
  backgroundRefreshLogos.clear();
  memoryOrganicImagesCache.clear();
  inFlightOrganicImages.clear();
  backgroundRefreshOrganicImages.clear();
  failedOrganicBackdropUrls.clear();
  failedOrganicBackdropTargets.clear();
  responseCache.clear();
  inFlightRequests.clear();
  backgroundRefreshRequests.clear();
  seedItemStore.clear();
  preloadedImageUrls.clear();
  trailerCache.clear();
  cachedProviders = [];
}


