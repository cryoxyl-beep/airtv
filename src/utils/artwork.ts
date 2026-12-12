export const TMDB_IMAGE_BASE_URL_ORIGINAL = 'https://image.tmdb.org/t/p/original';
export const TMDB_IMAGE_BASE_URL_W500 = 'https://image.tmdb.org/t/p/w500';

export interface ArtworkCandidateOptions {
  type?: 'movie' | 'tv' | 'anime' | string;
  tmdbBackdropBaseUrl?: string;
  tmdbPosterBaseUrl?: string;
}

const TMDB_HOST_PATTERN = /^https?:\/\/image\.tmdb\.org\//i;
const ANILIST_HOST_PATTERN = /^https?:\/\/[^/]*anilist\.co\//i;

const pushUnique = (target: string[], value: string | null | undefined): void => {
  if (!value) return;
  if (!target.includes(value)) {
    target.push(value);
  }
};

/**
 * Determines whether a media record belongs to the AniList / anime domain.
 */
export const isAnimeItem = (item: any, typeHint?: string): boolean => {
  if (typeHint === 'anime') return true;
  if (!item || typeof item !== 'object') return false;
  return (
    item.source === 'anilist' ||
    item.media_type === 'anime' ||
    Boolean(item.anilist_raw) ||
    Boolean(item.anilist_poster_path)
  );
};

/**
 * Returns true if the value is a TMDB relative path (e.g. "/abc.jpg") or a TMDB CDN URL.
 */
export const isTmdbImageUrlOrPath = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true;
  return TMDB_HOST_PATTERN.test(trimmed);
};

/**
 * Strict AniList-native image URL validation.
 * Rejects empty strings, TMDB relative paths ("/..."), and TMDB CDN URLs ("image.tmdb.org").
 */
export const isValidAnilistImageUrl = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (!/^https?:\/\//i.test(trimmed)) return false;
  if (TMDB_HOST_PATTERN.test(trimmed)) return false;
  return true;
};

/**
 * Formats a TMDB image path or TMDB CDN URL for movies and TV series.
 * Rejects AniList CDN URLs so movies/TV strictly use TMDB artwork.
 */
export const formatTmdbImageUrl = (
  raw: unknown,
  baseUrl: string = TMDB_IMAGE_BASE_URL_W500
): string | null => {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (ANILIST_HOST_PATTERN.test(trimmed)) return null;
  if (TMDB_HOST_PATTERN.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return `${baseUrl}${trimmed}`;
  }
  return null;
};

/**
 * Returns the explicit AniList bannerImage URL when present and AniList-native.
 */
export const getAnilistExplicitBannerUrl = (item: any): string | null => {
  if (!item || typeof item !== 'object') return null;
  const candidates = [
    item.anilist_banner_path,
    item.bannerImage,
    item.anilist_raw?.bannerImage,
  ];
  for (const candidate of candidates) {
    if (isValidAnilistImageUrl(candidate)) {
      return candidate.trim();
    }
  }
  return null;
};

/**
 * Returns deduplicated, AniList-native portrait cover candidates in descending resolution order.
 * Never returns TMDB relative paths or TMDB CDN URLs.
 */
export const getAnilistPortraitCandidates = (item: any): string[] => {
  if (!item || typeof item !== 'object') return [];
  const rawCandidates = [
    item.anilist_poster_path,
    item.coverImage?.extraLarge,
    item.coverImage?.large,
    item.coverImage?.medium,
    item.anilist_raw?.coverImage?.extraLarge,
    item.anilist_raw?.coverImage?.large,
    item.anilist_raw?.coverImage?.medium,
    item.poster_path,
  ];

  const out: string[] = [];
  for (const candidate of rawCandidates) {
    if (isValidAnilistImageUrl(candidate)) {
      pushUnique(out, candidate.trim());
    }
  }
  return out;
};

/**
 * Returns deduplicated, AniList-native landscape artwork candidates:
 * AniList bannerImage first, followed by AniList portrait cover fallbacks.
 * Never returns TMDB relative paths or TMDB CDN URLs.
 */
export const getAnilistLandscapeCandidates = (item: any): string[] => {
  if (!item || typeof item !== 'object') return [];
  const out: string[] = [];

  const bannerCandidates = [
    item.anilist_banner_path,
    item.bannerImage,
    item.anilist_raw?.bannerImage,
    item.backdrop_path,
  ];
  for (const candidate of bannerCandidates) {
    if (isValidAnilistImageUrl(candidate)) {
      pushUnique(out, candidate.trim());
    }
  }

  for (const cover of getAnilistPortraitCandidates(item)) {
    pushUnique(out, cover);
  }

  return out;
};

/**
 * Returns deduplicated TMDB portrait candidates (poster first, backdrop fallback) for Movie/TV.
 */
export const getTmdbPortraitCandidates = (
  item: any,
  options: ArtworkCandidateOptions = {}
): string[] => {
  if (!item || typeof item !== 'object') return [];
  const posterBase = options.tmdbPosterBaseUrl || TMDB_IMAGE_BASE_URL_W500;
  const backdropBase = options.tmdbBackdropBaseUrl || posterBase;
  const out: string[] = [];
  pushUnique(out, formatTmdbImageUrl(item.poster_path, posterBase));
  pushUnique(out, formatTmdbImageUrl(item.backdrop_path, backdropBase));
  return out;
};

/**
 * Returns deduplicated TMDB landscape candidates (backdrop first, poster fallback) for Movie/TV.
 */
export const getTmdbLandscapeCandidates = (
  item: any,
  options: ArtworkCandidateOptions = {}
): string[] => {
  if (!item || typeof item !== 'object') return [];
  const backdropBase = options.tmdbBackdropBaseUrl || TMDB_IMAGE_BASE_URL_W500;
  const posterBase = options.tmdbPosterBaseUrl || backdropBase;
  const out: string[] = [];
  pushUnique(out, formatTmdbImageUrl(item.backdrop_path, backdropBase));
  pushUnique(out, formatTmdbImageUrl(item.poster_path, posterBase));
  return out;
};

/**
 * Provider-strict portrait image candidate chain:
 * - Anime -> AniList-native portrait covers only
 * - Movies / TV -> TMDB artwork only (poster -> backdrop)
 */
export const getPortraitImageCandidates = (
  item: any,
  options: ArtworkCandidateOptions = {}
): string[] => {
  if (isAnimeItem(item, options.type)) {
    return getAnilistPortraitCandidates(item);
  }
  return getTmdbPortraitCandidates(item, options);
};

/**
 * Provider-strict landscape image candidate chain:
 * - Anime -> AniList banner -> AniList portrait covers
 * - Movies / TV -> TMDB backdrop -> TMDB poster
 */
export const getLandscapeImageCandidates = (
  item: any,
  options: ArtworkCandidateOptions = {}
): string[] => {
  if (isAnimeItem(item, options.type)) {
    return getAnilistLandscapeCandidates(item);
  }
  return getTmdbLandscapeCandidates(item, options);
};

/**
 * Bounded, loop-free fallback index advancement for image `onError` handlers.
 * Returns the next candidate index or `null` once candidates are exhausted.
 */
export const resolveNextFallbackIndex = (
  currentIndex: number | null,
  totalCandidates: number
): number | null => {
  if (currentIndex === null || currentIndex < 0 || totalCandidates <= 0) {
    return null;
  }
  const nextIndex = currentIndex + 1;
  return nextIndex < totalCandidates ? nextIndex : null;
};

/**
 * Returns true if the item has at least one valid same-provider artwork candidate
 * for the requested card orientation (Top 10 portrait vs landscape card).
 */
export const hasDisplayableCardArtwork = (item: any, isTop10: boolean): boolean => {
  const candidates = isTop10
    ? getPortraitImageCandidates(item)
    : getLandscapeImageCandidates(item);
  return candidates.length > 0;
};

/**
 * Sanitizes an AniList anime record so `poster_path`, `anilist_poster_path`,
 * `anilist_banner_path`, and `backdrop_path` are strictly AniList-native.
 * Strips any legacy/contaminated TMDB paths even if hydrated from old caches.
 */
export const sanitizeAnimeArtworkFields = <T extends Record<string, any>>(
  item: T,
  fallbackSource?: Record<string, any> | null
): T => {
  if (!item || typeof item !== 'object') return item;

  const portraitCandidates: string[] = [];
  for (const url of getAnilistPortraitCandidates(item)) {
    pushUnique(portraitCandidates, url);
  }
  if (fallbackSource) {
    for (const url of getAnilistPortraitCandidates(fallbackSource)) {
      pushUnique(portraitCandidates, url);
    }
  }

  const explicitBanner =
    getAnilistExplicitBannerUrl(item) ||
    (fallbackSource ? getAnilistExplicitBannerUrl(fallbackSource) : null);

  const landscapeCandidates: string[] = [];
  pushUnique(landscapeCandidates, explicitBanner);
  if (isValidAnilistImageUrl(item.backdrop_path)) {
    pushUnique(landscapeCandidates, item.backdrop_path.trim());
  }
  if (fallbackSource && isValidAnilistImageUrl(fallbackSource.backdrop_path)) {
    pushUnique(landscapeCandidates, fallbackSource.backdrop_path.trim());
  }
  for (const url of portraitCandidates) {
    pushUnique(landscapeCandidates, url);
  }

  const anilistPoster = portraitCandidates[0] ?? null;
  const anilistLandscape = landscapeCandidates[0] ?? null;

  return {
    ...item,
    anilist_poster_path: anilistPoster,
    poster_path: anilistPoster,
    anilist_banner_path: explicitBanner ?? null,
    backdrop_path: anilistLandscape,
  };
};
