import { indexedDbCache } from '../lib/cache/indexedDbCache';
import {
  fetchAniList,
  isValidAnilistId,
} from './anilist';

export const FRANCHISE_CACHE_PREFIX = 'franchise:v1:';
export const MAX_FRANCHISE_TRAVERSAL_DEPTH = 4;
export const MAX_FRANCHISE_ENTRIES = 48;
export const MAX_FRANCHISE_CONCURRENCY = 3;

export type AnilistRelationType =
  | 'ADAPTATION'
  | 'PREQUEL'
  | 'SEQUEL'
  | 'PARENT'
  | 'SIDE_STORY'
  | 'CHARACTER'
  | 'SUMMARY'
  | 'ALTERNATIVE'
  | 'SPIN_OFF'
  | 'OTHER'
  | 'SOURCE'
  | 'COMPILATION'
  | 'CONTAINS'
  | string;

export type AnilistMediaFormat =
  | 'TV'
  | 'TV_SHORT'
  | 'MOVIE'
  | 'SPECIAL'
  | 'OVA'
  | 'ONA'
  | 'MUSIC'
  | 'MANGA'
  | 'NOVEL'
  | 'ONE_SHOT'
  | string;

export type FranchiseCategoryKey =
  | 'mainSeries'
  | 'movies'
  | 'specials'
  | 'sideStories'
  | 'spinOffs'
  | 'relatedEntries';

export interface AnilistCoverImage {
  extraLarge?: string | null;
  large?: string | null;
  medium?: string | null;
  color?: string | null;
}

export interface AnimeFranchiseEntry {
  id: number;
  type: 'ANIME';
  format: AnilistMediaFormat | null;
  title: string;
  romajiTitle?: string | null;
  englishTitle?: string | null;
  nativeTitle?: string | null;
  coverImage: AnilistCoverImage;
  posterUrl: string | null;
  bannerImage: string | null;
  episodes: number | null;
  season: string | null;
  seasonYear: number | null;
  startDate: {
    year?: number | null;
    month?: number | null;
    day?: number | null;
  } | null;
  releaseYear: number | null;
  status: string | null;
  averageScore: number | null;
  genres: string[];
  description: string | null;
  relationFromCanonical?: AnilistRelationType;
  category: FranchiseCategoryKey;
  seasonOrderIndex?: number;
  installmentLabel?: string;
}

export interface AnimeFranchiseCategories {
  mainSeries: AnimeFranchiseEntry[];
  movies: AnimeFranchiseEntry[];
  specials: AnimeFranchiseEntry[];
  sideStories: AnimeFranchiseEntry[];
  spinOffs: AnimeFranchiseEntry[];
  relatedEntries: AnimeFranchiseEntry[];
}

export interface AnimeFranchiseGroup {
  canonicalId: number;
  canonicalEntry: AnimeFranchiseEntry;
  mainContinuity: AnimeFranchiseEntry[];
  mainContinuityIds: number[];
  allAnimeIds: number[];
  categories: AnimeFranchiseCategories;
  totalEntries: number;
  mainSeasonCount: number;
}

const MAIN_SERIES_FORMATS = new Set<string>(['TV', 'TV_SHORT', 'ONA']);
const SPECIAL_FORMATS = new Set<string>(['SPECIAL', 'OVA', 'MUSIC']);
const NON_ANIME_TYPES = new Set<string>(['MANGA', 'NOVEL', 'ONE_SHOT']);
const NON_ANIME_FORMATS = new Set<string>(['MANGA', 'NOVEL', 'ONE_SHOT']);

// L1 in-memory cache mapping any AniList anime ID to its resolved franchise group
const l1FranchiseByMemberId = new Map<number, AnimeFranchiseGroup>();
// L1 in-memory cache of raw AniList media objects with relations
const l1MediaNodeCache = new Map<number, any>();
// In-flight deduplication for franchise resolution
const inFlightFranchiseBySeedId = new Map<number, Promise<AnimeFranchiseGroup | null>>();

export function resetAnimeFranchiseCache(): void {
  l1FranchiseByMemberId.clear();
  l1MediaNodeCache.clear();
  inFlightFranchiseBySeedId.clear();
}

/**
 * Validates that a URL is a genuine non-TMDB HTTP(S) image URL suitable for
 * AniList portrait cover display.
 */
export function isValidAnilistPortraitUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (!trimmed.startsWith('https://') && !trimmed.startsWith('http://')) {
    return false;
  }
  const lower = trimmed.toLowerCase();
  if (lower.includes('image.tmdb.org') || lower.includes('themoviedb.org')) {
    return false;
  }
  return true;
}

/**
 * Strictly extracts AniList's native portrait cover image following Part C priority:
 * 1. coverImage.extraLarge
 * 2. coverImage.large
 * 3. coverImage.medium
 *
 * Never returns a TMDB poster URL.
 */
export function extractAnilistNativeCover(source: any): string | null {
  if (!source || typeof source !== 'object') return null;

  const coverCandidates: Array<AnilistCoverImage | undefined | null> = [
    source.coverImage,
    source.anilist_raw?.coverImage,
    source. extraLarge !== undefined || source.large !== undefined || source.medium !== undefined
      ? (source as AnilistCoverImage)
      : null,
  ];

  for (const cover of coverCandidates) {
    if (!cover || typeof cover !== 'object') continue;
    if (isValidAnilistPortraitUrl(cover.extraLarge)) return cover.extraLarge.trim();
    if (isValidAnilistPortraitUrl(cover.large)) return cover.large.trim();
    if (isValidAnilistPortraitUrl(cover.medium)) return cover.medium.trim();
  }

  if (isValidAnilistPortraitUrl(source.anilist_poster_path)) {
    return source.anilist_poster_path.trim();
  }

  if (isValidAnilistPortraitUrl(source.posterUrl)) {
    return source.posterUrl.trim();
  }

  return null;
}

/**
 * Resolves the portrait poster URL for an anime search result card (Part C):
 * Priority 1: Canonical / item's own coverImage.extraLarge
 * Priority 2: Canonical / item's own coverImage.large
 * Priority 3: Canonical / item's own coverImage.medium
 * Priority 4: First valid main-continuity AniList entry with a cover image (for grouped franchises)
 * Priority 5: null (triggers Miyoro's clean dark non-TMDB fallback card)
 *
 * NEVER returns a TMDB poster path or image.tmdb.org URL.
 */
export function resolveAnimeSearchPoster(item: any): string | null {
  if (!item || typeof item !== 'object') return null;

  // 1-3: Check canonical / direct item coverImage (extraLarge -> large -> medium)
  const directCover = extractAnilistNativeCover(item);
  if (directCover) return directCover;

  // Check canonicalEntry on attached franchise group
  const franchise: AnimeFranchiseGroup | undefined = item.franchiseGroup;
  if (franchise?.canonicalEntry) {
    const canonicalCover = extractAnilistNativeCover(franchise.canonicalEntry);
    if (canonicalCover) return canonicalCover;
  }

  // 4: Fallback to first main-continuity AniList entry with a valid cover image
  const mainContinuity: any[] =
    franchise?.mainContinuity ||
    item.mainContinuity ||
    item.franchiseEntries ||
    [];
  if (Array.isArray(mainContinuity)) {
    for (const entry of mainContinuity) {
      const entryCover = extractAnilistNativeCover(entry);
      if (entryCover) return entryCover;
    }
  }

  // Check item.poster_path ONLY if it is a verified non-TMDB AniList URL
  if (isValidAnilistPortraitUrl(item.poster_path)) {
    return item.poster_path.trim();
  }

  return null;
}

/**
 * Returns true strictly when a raw relation node or media object represents an ANIME record.
 * Rejects MANGA, NOVEL, ONE_SHOT, missing IDs, and malformed nodes.
 */
export function isAnimeRelationNode(
  node: any,
  options: { requireExplicitAnimeType?: boolean } = {}
): boolean {
  if (!node || typeof node !== 'object') return false;
  const numericId = typeof node.id === 'number' ? node.id : Number(node.id);
  if (!isValidAnilistId(numericId)) return false;

  const rawType = typeof node.type === 'string' ? node.type.toUpperCase().trim() : '';
  if (options.requireExplicitAnimeType) {
    if (rawType !== 'ANIME') return false;
  } else if (rawType && rawType !== 'ANIME') {
    return false;
  }

  if (NON_ANIME_TYPES.has(rawType)) return false;

  const rawFormat = typeof node.format === 'string' ? node.format.toUpperCase().trim() : '';
  if (rawFormat && NON_ANIME_FORMATS.has(rawFormat)) return false;

  return true;
}

function extractTitle(raw: any): string {
  if (!raw) return 'Untitled Anime';
  if (typeof raw.title === 'string' && raw.title.trim()) return raw.title.trim();
  const t = raw.title || raw.anilist_raw?.title;
  if (t && typeof t === 'object') {
    const picked = t.english || t.romaji || t.native;
    if (typeof picked === 'string' && picked.trim()) return picked.trim();
  }
  if (typeof raw.name === 'string' && raw.name.trim()) return raw.name.trim();
  return `Anime #${raw.id || ''}`.trim();
}

function extractReleaseTimestamp(entry: {
  startDate?: { year?: number | null; month?: number | null; day?: number | null } | null;
  seasonYear?: number | null;
  releaseYear?: number | null;
}): number {
  const year =
    entry.startDate?.year ||
    entry.seasonYear ||
    entry.releaseYear ||
    null;
  if (!year || typeof year !== 'number' || year <= 0) {
    return Number.MAX_SAFE_INTEGER;
  }
  const month =
    entry.startDate?.month && entry.startDate.month >= 1 && entry.startDate.month <= 12
      ? entry.startDate.month
      : 6;
  const day =
    entry.startDate?.day && entry.startDate.day >= 1 && entry.startDate.day <= 31
      ? entry.startDate.day
      : 15;
  return year * 10000 + month * 100 + day;
}

function getFormatPriority(format: string | null | undefined): number {
  const upper = (format || '').toUpperCase();
  if (upper === 'TV') return 1;
  if (upper === 'TV_SHORT') return 2;
  if (upper === 'ONA') return 3;
  if (upper === 'MOVIE') return 4;
  if (upper === 'OVA') return 5;
  if (upper === 'SPECIAL') return 6;
  if (upper === 'MUSIC') return 7;
  return 4;
}

export function normalizeFranchiseEntry(
  rawNode: any,
  category: FranchiseCategoryKey = 'mainSeries',
  relationFromCanonical?: AnilistRelationType
): AnimeFranchiseEntry {
  const media = rawNode?.anilist_raw || rawNode || {};
  const id = Number(media.id || rawNode?.id);
  const coverSource = media.coverImage || rawNode?.coverImage || {};
  const coverImage: AnilistCoverImage = {
    extraLarge: isValidAnilistPortraitUrl(coverSource.extraLarge) ? coverSource.extraLarge.trim() : null,
    large: isValidAnilistPortraitUrl(coverSource.large) ? coverSource.large.trim() : null,
    medium: isValidAnilistPortraitUrl(coverSource.medium) ? coverSource.medium.trim() : null,
    color: typeof coverSource.color === 'string' ? coverSource.color : null,
  };
  const posterUrl = extractAnilistNativeCover({ coverImage, anilist_poster_path: rawNode?.anilist_poster_path });
  const startDate = media.startDate || rawNode?.startDate || null;
  const seasonYear =
    typeof media.seasonYear === 'number'
      ? media.seasonYear
      : typeof rawNode?.seasonYear === 'number'
      ? rawNode.seasonYear
      : typeof startDate?.year === 'number'
      ? startDate.year
      : null;

  const rawGenres = media.genres || rawNode?.genres || [];
  const genres: string[] = Array.isArray(rawGenres)
    ? rawGenres
        .map((g: any) => (typeof g === 'string' ? g : g?.name))
        .filter((g: any): g is string => typeof g === 'string' && g.trim().length > 0)
    : [];

  const rawDesc =
    typeof media.description === 'string'
      ? media.description
      : typeof rawNode?.overview === 'string'
      ? rawNode.overview
      : null;

  const format =
    typeof media.format === 'string'
      ? media.format.toUpperCase()
      : typeof rawNode?.format === 'string'
      ? rawNode.format.toUpperCase()
      : null;

  return {
    id,
    type: 'ANIME',
    format,
    title: extractTitle(rawNode),
    romajiTitle: media.title?.romaji || null,
    englishTitle: media.title?.english || null,
    nativeTitle: media.title?.native || null,
    coverImage,
    posterUrl,
    bannerImage:
      typeof media.bannerImage === 'string'
        ? media.bannerImage
        : isValidAnilistPortraitUrl(rawNode?.backdrop_path)
        ? rawNode.backdrop_path
        : null,
    episodes:
      typeof media.episodes === 'number'
        ? media.episodes
        : typeof rawNode?.number_of_episodes === 'number'
        ? rawNode.number_of_episodes
        : null,
    season: typeof media.season === 'string' ? media.season : null,
    seasonYear,
    startDate: startDate
      ? {
          year: typeof startDate.year === 'number' ? startDate.year : null,
          month: typeof startDate.month === 'number' ? startDate.month : null,
          day: typeof startDate.day === 'number' ? startDate.day : null,
        }
      : null,
    releaseYear: seasonYear || (typeof startDate?.year === 'number' ? startDate.year : null),
    status: typeof media.status === 'string' ? media.status : rawNode?.status || null,
    averageScore:
      typeof media.averageScore === 'number'
        ? media.averageScore
        : typeof rawNode?.vote_average === 'number' && rawNode.vote_average > 0
        ? Math.round(rawNode.vote_average * 10)
        : null,
    genres,
    description: rawDesc ? rawDesc.replace(/<[^>]*>?/gm, '').trim() : null,
    relationFromCanonical,
    category,
  };
}

function mergeFranchiseEntry(
  existing: AnimeFranchiseEntry | undefined,
  incoming: AnimeFranchiseEntry
): AnimeFranchiseEntry {
  if (!existing) return incoming;
  return {
    ...existing,
    ...incoming,
    format: incoming.format || existing.format,
    title:
      incoming.title && !incoming.title.startsWith('Anime #')
        ? incoming.title
        : existing.title,
    romajiTitle: incoming.romajiTitle || existing.romajiTitle,
    englishTitle: incoming.englishTitle || existing.englishTitle,
    nativeTitle: incoming.nativeTitle || existing.nativeTitle,
    coverImage: {
      extraLarge: incoming.coverImage.extraLarge || existing.coverImage.extraLarge || null,
      large: incoming.coverImage.large || existing.coverImage.large || null,
      medium: incoming.coverImage.medium || existing.coverImage.medium || null,
      color: incoming.coverImage.color || existing.coverImage.color || null,
    },
    posterUrl: incoming.posterUrl || existing.posterUrl || null,
    bannerImage: incoming.bannerImage || existing.bannerImage || null,
    episodes: incoming.episodes ?? existing.episodes ?? null,
    season: incoming.season || existing.season || null,
    seasonYear: incoming.seasonYear ?? existing.seasonYear ?? null,
    startDate: incoming.startDate?.year ? incoming.startDate : existing.startDate,
    releaseYear: incoming.releaseYear ?? existing.releaseYear ?? null,
    status: incoming.status || existing.status || null,
    averageScore: incoming.averageScore ?? existing.averageScore ?? null,
    genres: incoming.genres.length > 0 ? incoming.genres : existing.genres,
    description: incoming.description || existing.description || null,
    relationFromCanonical: existing.relationFromCanonical || incoming.relationFromCanonical,
    category: existing.category === 'mainSeries' ? 'mainSeries' : incoming.category,
  };
}

/**
 * Fetches an anime's relation graph via the approved `/api/anilist?op=relations&id=<id>` proxy route.
 * Automatically leverages L1 in-memory cache + L2 IndexedDB cache ('anilist' namespace).
 */
export async function fetchAnimeRelations(id: number): Promise<any | null> {
  const numericId = typeof id === 'number' ? id : Number(id);
  if (!isValidAnilistId(numericId)) return null;

  const cachedNode = l1MediaNodeCache.get(numericId);
  if (cachedNode && Array.isArray(cachedNode?.relations?.edges)) {
    return cachedNode;
  }

  try {
    const response = await fetchAniList('relations', { id: numericId });
    const media = response?.data?.Media;
    if (media && isAnimeRelationNode(media)) {
      l1MediaNodeCache.set(numericId, media);
      return media;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Seeds the in-memory relation node cache with media objects already returned by
 * search, details, or catalog responses so we avoid redundant network fetches.
 */
export function primeAnimeRelationNodes(items: any[]): void {
  if (!Array.isArray(items)) return;
  for (const item of items) {
    const raw = item?.anilist_raw || item;
    if (raw && isAnimeRelationNode(raw) && Array.isArray(raw?.relations?.edges)) {
      const existing = l1MediaNodeCache.get(Number(raw.id));
      if (!existing) {
        l1MediaNodeCache.set(Number(raw.id), raw);
      }
    }
  }
}

interface RawGraphEdge {
  fromId: number;
  toId: number;
  relationType: AnilistRelationType;
}

/**
 * Builds a deterministic, cycle-safe AnimeFranchiseGroup from a collection of raw AniList
 * media nodes and their relation edges starting at `seedId`.
 */
export function buildAnimeFranchiseGroupFromNodes(
  seedId: number,
  rawNodesMap: Map<number, any>
): AnimeFranchiseGroup | null {
  const seedRaw = rawNodesMap.get(seedId);
  if (!seedRaw || !isAnimeRelationNode(seedRaw)) return null;

  const entriesById = new Map<number, AnimeFranchiseEntry>();
  const allEdges: RawGraphEdge[] = [];
  const edgeKeys = new Set<string>();

  const registerNode = (node: any, defaultCategory: FranchiseCategoryKey, rel?: AnilistRelationType) => {
    if (!isAnimeRelationNode(node)) return null;
    const entry = normalizeFranchiseEntry(node, defaultCategory, rel);
    entriesById.set(entry.id, mergeFranchiseEntry(entriesById.get(entry.id), entry));
    return entry;
  };

  registerNode(seedRaw, 'mainSeries');

  // Extract all valid ANIME edges from all known nodes in rawNodesMap
  for (const [sourceId, rawNode] of rawNodesMap.entries()) {
    if (!isAnimeRelationNode(rawNode)) continue;
    registerNode(rawNode, 'mainSeries');

    const edges = rawNode?.relations?.edges;
    if (!Array.isArray(edges)) continue;

    for (const edge of edges) {
      if (!edge || typeof edge !== 'object') continue;
      const relType =
        typeof edge.relationType === 'string'
          ? (edge.relationType.toUpperCase().trim() as AnilistRelationType)
          : '';
      if (!relType) continue;

      const targetNode = edge.node;
      // Strictly require type === 'ANIME' on relation edge nodes (reject MANGA, NOVEL, etc.)
      if (!isAnimeRelationNode(targetNode, { requireExplicitAnimeType: true })) {
        continue;
      }

      const targetId = Number(targetNode.id);
      if (targetId === sourceId) continue;

      if (entriesById.size >= MAX_FRANCHISE_ENTRIES && !entriesById.has(targetId)) {
        continue;
      }

      registerNode(targetNode, 'relatedEntries', relType);

      const edgeKey = `${sourceId}:${relType}:${targetId}`;
      if (!edgeKeys.has(edgeKey)) {
        edgeKeys.add(edgeKey);
        allEdges.push({
          fromId: sourceId,
          toId: targetId,
          relationType: relType,
        });
      }
    }
  }

  // Step 1: Identify main continuity backbone IDs starting from seedId (or its PARENT main series)
  // If seedId is a side story / OVA / movie with a PARENT edge to an ANIME TV series, include the PARENT
  // as the main-continuity anchor.
  const mainContinuityCandidateIds = new Set<number>();
  const summaryNodeIds = new Set<number>();

  for (const edge of allEdges) {
    if (edge.relationType === 'SUMMARY') {
      summaryNodeIds.add(edge.toId);
    }
  }

  // Check if seedId has a PARENT edge to an anime series
  const seedParentEdges = allEdges.filter(
    (e) => e.fromId === seedId && e.relationType === 'PARENT'
  );
  const hasSeedMainEdges = allEdges.some(
    (e) =>
      (e.fromId === seedId && (e.relationType === 'PREQUEL' || e.relationType === 'SEQUEL')) ||
      (e.toId === seedId && (e.relationType === 'PREQUEL' || e.relationType === 'SEQUEL'))
  );

  const startingMainSeeds: number[] = [];
  if (seedParentEdges.length > 0 && !hasSeedMainEdges) {
    for (const pe of seedParentEdges) {
      startingMainSeeds.push(pe.toId);
    }
  } else {
    startingMainSeeds.push(seedId);
    for (const pe of seedParentEdges) {
      const parentEntry = entriesById.get(pe.toId);
      if (parentEntry && (!parentEntry.format || MAIN_SERIES_FORMATS.has(parentEntry.format))) {
        startingMainSeeds.push(pe.toId);
      }
    }
  }

  // BFS across PREQUEL / SEQUEL edges to collect the connected main-continuity component
  const queue: Array<{ id: number; depth: number }> = startingMainSeeds.map((id) => ({
    id,
    depth: 0,
  }));

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (mainContinuityCandidateIds.has(current.id)) continue;
    mainContinuityCandidateIds.add(current.id);

    if (current.depth >= MAX_FRANCHISE_TRAVERSAL_DEPTH) continue;

    for (const edge of allEdges) {
      let neighborId: number | null = null;
      if (
        edge.fromId === current.id &&
        (edge.relationType === 'PREQUEL' || edge.relationType === 'SEQUEL')
      ) {
        neighborId = edge.toId;
      } else if (
        edge.toId === current.id &&
        (edge.relationType === 'PREQUEL' || edge.relationType === 'SEQUEL')
      ) {
        neighborId = edge.fromId;
      }

      if (
        neighborId !== null &&
        !mainContinuityCandidateIds.has(neighborId) &&
        !summaryNodeIds.has(neighborId)
      ) {
        queue.push({ id: neighborId, depth: current.depth + 1 });
      }
    }
  }

  // Filter out recap/summary or pure dead-end special/OVA nodes from mainContinuity when primary TV series exist
  const hasPrimarySeriesInMain = Array.from(mainContinuityCandidateIds).some((id) => {
    const entry = entriesById.get(id);
    return entry && (!entry.format || MAIN_SERIES_FORMATS.has(entry.format));
  });

  // Build directed chronological graph among mainContinuityCandidateIds:
  // A --(SEQUEL)--> B means A precedes B (A -> B)
  // A --(PREQUEL)--> B means B precedes A (B -> A)
  const precedesMap = new Map<number, Set<number>>();
  const precededByMap = new Map<number, Set<number>>();
  for (const id of mainContinuityCandidateIds) {
    precedesMap.set(id, new Set());
    precededByMap.set(id, new Set());
  }

  const addDirectedPrecedence = (earlierId: number, laterId: number) => {
    if (earlierId === laterId) return;
    if (!mainContinuityCandidateIds.has(earlierId) || !mainContinuityCandidateIds.has(laterId)) {
      return;
    }
    precedesMap.get(earlierId)!.add(laterId);
    precededByMap.get(laterId)!.add(earlierId);
  };

  for (const edge of allEdges) {
    if (edge.relationType === 'SEQUEL') {
      addDirectedPrecedence(edge.fromId, edge.toId);
    } else if (edge.relationType === 'PREQUEL') {
      addDirectedPrecedence(edge.toId, edge.fromId);
    }
  }

  // Check if any SPECIAL / OVA / MUSIC in mainContinuityCandidateIds is just a leaf side-special
  // (i.e. not bridging two main series entries) when a primary TV series exists.
  const mainContinuitySet = new Set<number>();
  for (const id of mainContinuityCandidateIds) {
    const entry = entriesById.get(id);
    if (!entry) continue;
    if (summaryNodeIds.has(id) && mainContinuityCandidateIds.size > 1) {
      continue;
    }
    const fmt = (entry.format || '').toUpperCase();
    if (hasPrimarySeriesInMain && SPECIAL_FORMATS.has(fmt) && id !== seedId) {
      const hasEarlierMain = Array.from(precededByMap.get(id) || []).some((prevId) => {
        const prev = entriesById.get(prevId);
        return prev && (!prev.format || MAIN_SERIES_FORMATS.has(prev.format));
      });
      const hasLaterMain = Array.from(precedesMap.get(id) || []).some((nextId) => {
        const next = entriesById.get(nextId);
        return next && (!next.format || MAIN_SERIES_FORMATS.has(next.format));
      });
      // Only keep SPECIAL/OVA in main continuity if it actively bridges two main seasons
      if (!(hasEarlierMain && hasLaterMain)) {
        continue;
      }
    }
    mainContinuitySet.add(id);
  }

  if (mainContinuitySet.size === 0) {
    mainContinuitySet.add(seedId);
  }

  // Step 2: Cycle-safe topological sort of mainContinuitySet using PREQUEL -> SEQUEL edges first,
  // release date / seasonYear second, format priority third, and AniList ID fourth.
  const inDegree = new Map<number, number>();
  const adjacency = new Map<number, Set<number>>();
  for (const id of mainContinuitySet) {
    inDegree.set(id, 0);
    adjacency.set(id, new Set());
  }

  for (const [earlierId, laterSet] of precedesMap.entries()) {
    if (!mainContinuitySet.has(earlierId)) continue;
    for (const laterId of laterSet) {
      if (!mainContinuitySet.has(laterId)) continue;
      // Avoid immediate 2-node contradictory cycle increment if both directions were erroneously present
      const isMutualCycle =
        precedesMap.get(laterId)?.has(earlierId) &&
        compareMainEntriesTieBreak(entriesById.get(earlierId)!, entriesById.get(laterId)!) > 0;
      if (isMutualCycle) continue;

      if (!adjacency.get(earlierId)!.has(laterId)) {
        adjacency.get(earlierId)!.add(laterId);
        inDegree.set(laterId, (inDegree.get(laterId) || 0) + 1);
      }
    }
  }

  function compareMainEntriesTieBreak(a: AnimeFranchiseEntry, b: AnimeFranchiseEntry): number {
    const tsA = extractReleaseTimestamp(a);
    const tsB = extractReleaseTimestamp(b);
    if (tsA !== tsB) return tsA - tsB;

    const fmtA = getFormatPriority(a.format);
    const fmtB = getFormatPriority(b.format);
    if (fmtA !== fmtB) return fmtA - fmtB;

    return a.id - b.id;
  }

  const orderedMainIds: number[] = [];
  const remainingIds = new Set<number>(mainContinuitySet);

  while (remainingIds.size > 0) {
    const readyIds = Array.from(remainingIds).filter((id) => (inDegree.get(id) || 0) <= 0);
    let pickId: number;

    if (readyIds.length > 0) {
      readyIds.sort((idA, idB) =>
        compareMainEntriesTieBreak(entriesById.get(idA)!, entriesById.get(idB)!)
      );
      pickId = readyIds[0];
    } else {
      // Cycle fallback: deterministically break cycle by tie-breaker order
      const fallbackIds = Array.from(remainingIds).sort((idA, idB) =>
        compareMainEntriesTieBreak(entriesById.get(idA)!, entriesById.get(idB)!)
      );
      pickId = fallbackIds[0];
    }

    orderedMainIds.push(pickId);
    remainingIds.delete(pickId);

    for (const neighborId of adjacency.get(pickId) || []) {
      if (remainingIds.has(neighborId)) {
        inDegree.set(neighborId, (inDegree.get(neighborId) || 1) - 1);
      }
    }
  }

  // Step 3: Select deterministic canonical franchise root entry:
  // 1. Prefer the earliest connected main-continuity primary series entry (TV / TV_SHORT / ONA).
  // 2. Otherwise use the earliest entry in orderedMainIds.
  // 3. Fall back safely to seedId.
  let canonicalId = orderedMainIds[0] ?? seedId;
  for (const candidateId of orderedMainIds) {
    const candidate = entriesById.get(candidateId);
    if (!candidate) continue;
    if (!candidate.format || MAIN_SERIES_FORMATS.has(candidate.format)) {
      canonicalId = candidateId;
      break;
    }
  }

  // Step 4: Build categorized entries (Main Series, Movies, Specials, Side Stories, Spin-offs, Related Entries)
  const categories: AnimeFranchiseCategories = {
    mainSeries: [],
    movies: [],
    specials: [],
    sideStories: [],
    spinOffs: [],
    relatedEntries: [],
  };

  let tvSeasonCounter = 0;
  const mainContinuity: AnimeFranchiseEntry[] = [];

  for (let i = 0; i < orderedMainIds.length; i++) {
    const id = orderedMainIds[i];
    const entry = entriesById.get(id);
    if (!entry) continue;

    const isMovie = entry.format === 'MOVIE';
    let installmentLabel: string;
    if (isMovie) {
      installmentLabel = 'Canon Movie';
    } else {
      tvSeasonCounter += 1;
      installmentLabel = `Season ${tvSeasonCounter}`;
    }

    const enriched: AnimeFranchiseEntry = {
      ...entry,
      category: 'mainSeries',
      seasonOrderIndex: i + 1,
      installmentLabel,
    };
    entriesById.set(id, enriched);
    mainContinuity.push(enriched);
    categories.mainSeries.push(enriched);

    // If a canon sequel/prequel is a movie, also index it in movies if not already there
    if (isMovie) {
      categories.movies.push(enriched);
    }
  }

  // Classify all non-main-continuity nodes
  // Determine dominant relation type connecting each non-main node to the franchise
  const relationToNonMain = new Map<number, AnilistRelationType>();
  for (const edge of allEdges) {
    if (mainContinuitySet.has(edge.fromId) && !mainContinuitySet.has(edge.toId)) {
      const currentRel = relationToNonMain.get(edge.toId);
      if (!currentRel || currentRel === 'OTHER') {
        relationToNonMain.set(edge.toId, edge.relationType);
      }
    } else if (!mainContinuitySet.has(edge.fromId) && mainContinuitySet.has(edge.toId)) {
      // Reverse edge from non-main node to main node
      let inferredRel = edge.relationType;
      if (edge.relationType === 'PARENT') inferredRel = 'SIDE_STORY';
      const currentRel = relationToNonMain.get(edge.fromId);
      if (!currentRel || currentRel === 'OTHER') {
        relationToNonMain.set(edge.fromId, inferredRel);
      }
    }
  }

  const nonMainIds = Array.from(entriesById.keys()).filter((id) => !mainContinuitySet.has(id));
  nonMainIds.sort((idA, idB) =>
    compareMainEntriesTieBreak(entriesById.get(idA)!, entriesById.get(idB)!)
  );

  for (const id of nonMainIds) {
    const entry = entriesById.get(id);
    if (!entry) continue;
    const rel = relationToNonMain.get(id) || entry.relationFromCanonical || 'OTHER';
    const fmt = (entry.format || '').toUpperCase();

    let targetCategory: FranchiseCategoryKey = 'relatedEntries';
    let installmentLabel = fmt || 'Related';

    if (rel === 'SPIN_OFF' || rel === 'ALTERNATIVE') {
      targetCategory = 'spinOffs';
      installmentLabel = rel === 'ALTERNATIVE' ? 'Alternative' : 'Spin-off';
    } else if (fmt === 'MOVIE') {
      targetCategory = 'movies';
      installmentLabel = 'Movie';
    } else if (rel === 'SUMMARY') {
      targetCategory = 'specials';
      installmentLabel = 'Summary / Recap';
    } else if (SPECIAL_FORMATS.has(fmt)) {
      targetCategory = 'specials';
      installmentLabel = fmt;
    } else if (rel === 'SIDE_STORY') {
      targetCategory = 'sideStories';
      installmentLabel = 'Side Story';
    } else {
      targetCategory = 'relatedEntries';
      installmentLabel = fmt || 'Related';
    }

    const enriched: AnimeFranchiseEntry = {
      ...entry,
      relationFromCanonical: rel,
      category: targetCategory,
      installmentLabel,
    };
    entriesById.set(id, enriched);
    categories[targetCategory].push(enriched);
  }

  let canonicalEntry = entriesById.get(canonicalId) || mainContinuity[0] || entriesById.get(seedId)!;

  // Ensure canonicalEntry has a valid AniList cover image; if missing, fall back to first mainContinuity entry with one
  if (!canonicalEntry.posterUrl) {
    for (const mainEntry of mainContinuity) {
      const cover = extractAnilistNativeCover(mainEntry);
      if (cover) {
        canonicalEntry = {
          ...canonicalEntry,
          posterUrl: cover,
          coverImage: {
            extraLarge:
              canonicalEntry.coverImage.extraLarge ||
              mainEntry.coverImage.extraLarge ||
              cover,
            large: canonicalEntry.coverImage.large || mainEntry.coverImage.large,
            medium: canonicalEntry.coverImage.medium || mainEntry.coverImage.medium,
            color: canonicalEntry.coverImage.color || mainEntry.coverImage.color,
          },
        };
        break;
      }
    }
  }

  const mainSeasonCount = categories.mainSeries.filter((e) => e.format !== 'MOVIE').length || 1;

  return {
    canonicalId: canonicalEntry.id,
    canonicalEntry,
    mainContinuity,
    mainContinuityIds: mainContinuity.map((e) => e.id),
    allAnimeIds: Array.from(entriesById.keys()),
    categories,
    totalEntries: entriesById.size,
    mainSeasonCount,
  };
}

function cacheFranchiseGroupInMemoryAndIndexedDb(
  group: AnimeFranchiseGroup,
  persistToIndexedDb = true
): void {
  for (const mainId of group.mainContinuityIds) {
    l1FranchiseByMemberId.set(mainId, group);
    if (persistToIndexedDb) {
      void indexedDbCache
        .set('anilist', `${FRANCHISE_CACHE_PREFIX}${mainId}`, group)
        .catch(() => {});
    }
  }
  l1FranchiseByMemberId.set(group.canonicalId, group);
}

export function getCachedAnimeFranchise(id: number): AnimeFranchiseGroup | null {
  const numericId = typeof id === 'number' ? id : Number(id);
  if (!isValidAnilistId(numericId)) return null;
  return l1FranchiseByMemberId.get(numericId) || null;
}

/**
 * Resolves the complete anime franchise group for `seedId` using bounded multi-hop
 * relation traversal (`PREQUEL` / `SEQUEL` / `PARENT`), L1 memory cache, and L2 IndexedDB cache.
 */
export async function resolveAnimeFranchise(
  seedId: number,
  options: {
    seedMedia?: any;
    maxDepth?: number;
    maxConcurrency?: number;
    bypassCache?: boolean;
  } = {}
): Promise<AnimeFranchiseGroup | null> {
  const numericId = typeof seedId === 'number' ? seedId : Number(seedId);
  if (!isValidAnilistId(numericId)) return null;

  if (options.seedMedia) {
    primeAnimeRelationNodes([options.seedMedia]);
  }

  if (!options.bypassCache) {
    const l1Hit = l1FranchiseByMemberId.get(numericId);
    if (l1Hit) return l1Hit;

    try {
      const idbLookup = await indexedDbCache.get<AnimeFranchiseGroup>(
        'anilist',
        `${FRANCHISE_CACHE_PREFIX}${numericId}`
      );
      if (idbLookup && idbLookup.value && isValidAnilistId(idbLookup.value.canonicalId)) {
        cacheFranchiseGroupInMemoryAndIndexedDb(idbLookup.value, false);
        if (idbLookup.status === 'stale') {
          // Background refresh on stale IndexedDB hit without blocking caller
          void resolveAnimeFranchise(numericId, {
            ...options,
            bypassCache: true,
          }).catch(() => {});
        }
        return idbLookup.value;
      }
    } catch {
      // Ignore IndexedDB errors
    }
  }

  const existingInFlight = inFlightFranchiseBySeedId.get(numericId);
  if (existingInFlight && !options.bypassCache) {
    return existingInFlight;
  }

  const maxDepth = Math.min(
    Math.max(options.maxDepth ?? MAX_FRANCHISE_TRAVERSAL_DEPTH, 1),
    MAX_FRANCHISE_TRAVERSAL_DEPTH
  );
  const maxConcurrency = Math.min(
    Math.max(options.maxConcurrency ?? MAX_FRANCHISE_CONCURRENCY, 1),
    5
  );

  const task = (async (): Promise<AnimeFranchiseGroup | null> => {
    const rawNodesMap = new Map<number, any>();
    const visitedFetchIds = new Set<number>();

    const seedRaw =
      options.seedMedia?.anilist_raw ||
      (options.seedMedia?.relations?.edges ? options.seedMedia : null) ||
      l1MediaNodeCache.get(numericId) ||
      (await fetchAnimeRelations(numericId));

    if (!seedRaw || !isAnimeRelationNode(seedRaw)) {
      return null;
    }

    rawNodesMap.set(numericId, seedRaw);
    visitedFetchIds.add(numericId);

    // Bounded BFS traversal across PREQUEL, SEQUEL, and PARENT (at depth 0) edges
    let currentFrontier: number[] = [numericId];

    for (let depth = 0; depth < maxDepth; depth++) {
      const nextFrontierSet = new Set<number>();

      for (const nodeId of currentFrontier) {
        const rawNode = rawNodesMap.get(nodeId);
        const edges = rawNode?.relations?.edges;
        if (!Array.isArray(edges)) continue;

        for (const edge of edges) {
          if (!edge || typeof edge !== 'object') continue;
          const relType =
            typeof edge.relationType === 'string'
              ? edge.relationType.toUpperCase().trim()
              : '';
          const targetNode = edge.node;
          if (!isAnimeRelationNode(targetNode, { requireExplicitAnimeType: true })) {
            continue;
          }

          const targetId = Number(targetNode.id);
          // Seed rawNodesMap with the edge node immediately even before/without fetching its own relations
          if (!rawNodesMap.has(targetId) && rawNodesMap.size < MAX_FRANCHISE_ENTRIES) {
            rawNodesMap.set(targetId, targetNode);
          }

          // Only traverse deeper along main-continuity edges (PREQUEL, SEQUEL, or depth-0 PARENT)
          const shouldTraverse =
            relType === 'PREQUEL' ||
            relType === 'SEQUEL' ||
            (depth === 0 && relType === 'PARENT');

          if (
            shouldTraverse &&
            !visitedFetchIds.has(targetId) &&
            visitedFetchIds.size + nextFrontierSet.size < MAX_FRANCHISE_ENTRIES
          ) {
            nextFrontierSet.add(targetId);
          }
        }
      }

      if (nextFrontierSet.size === 0) break;

      const frontierBatch = Array.from(nextFrontierSet);
      for (const id of frontierBatch) {
        visitedFetchIds.add(id);
      }

      // Fetch uncached frontier nodes in bounded concurrent chunks
      for (let i = 0; i < frontierBatch.length; i += maxConcurrency) {
        const slice = frontierBatch.slice(i, i + maxConcurrency);
        const fetchedNodes = await Promise.all(slice.map((id) => fetchAnimeRelations(id)));
        for (const fetched of fetchedNodes) {
          if (fetched && isAnimeRelationNode(fetched)) {
            rawNodesMap.set(Number(fetched.id), fetched);
          }
        }
      }

      currentFrontier = frontierBatch;
    }

    const group = buildAnimeFranchiseGroupFromNodes(numericId, rawNodesMap);
    if (group) {
      cacheFranchiseGroupInMemoryAndIndexedDb(group, true);
    }
    return group;
  })();

  inFlightFranchiseBySeedId.set(numericId, task);
  try {
    return await task;
  } finally {
    inFlightFranchiseBySeedId.delete(numericId);
  }
}

/**
 * Formats a normalized search/catalog anime item to represent its canonical franchise root
 * while preserving real AniList IDs and AniList-native portrait cover artwork.
 */
export function buildCanonicalSearchItem(
  originalItem: any,
  group: AnimeFranchiseGroup,
  matchedPoolById?: Map<number, any>
): any {
  const canonicalEntry = group.canonicalEntry;
  const existingCanonicalItem = matchedPoolById?.get(canonicalEntry.id);
  const baseItem =
    existingCanonicalItem ||
    (Number(originalItem?.id) === canonicalEntry.id ? originalItem : null);

  const bestAnilistPoster =
    extractAnilistNativeCover(canonicalEntry) ||
    (baseItem ? extractAnilistNativeCover(baseItem) : null) ||
    resolveAnimeSearchPoster({ franchiseGroup: group }) ||
    extractAnilistNativeCover(originalItem);

  const releaseDateStr = canonicalEntry.startDate?.year
    ? `${canonicalEntry.startDate.year}-${String(
        canonicalEntry.startDate.month || 1
      ).padStart(2, '0')}-${String(canonicalEntry.startDate.day || 1).padStart(2, '0')}`
    : baseItem?.first_air_date;

  return {
    ...(baseItem || originalItem),
    id: canonicalEntry.id,
    source: 'anilist',
    media_type: 'anime',
    title: canonicalEntry.title || baseItem?.title || originalItem?.title,
    name: canonicalEntry.title || baseItem?.name || originalItem?.name,
    original_title:
      canonicalEntry.nativeTitle ||
      baseItem?.original_title ||
      originalItem?.original_title,
    original_name:
      canonicalEntry.nativeTitle ||
      baseItem?.original_name ||
      originalItem?.original_name,
    overview:
      canonicalEntry.description ??
      baseItem?.overview ??
      originalItem?.overview ??
      '',
    coverImage: canonicalEntry.coverImage,
    anilist_poster_path: bestAnilistPoster,
    poster_path: bestAnilistPoster,
    backdrop_path:
      baseItem?.backdrop_path ||
      canonicalEntry.bannerImage ||
      bestAnilistPoster ||
      originalItem?.backdrop_path,
    vote_average:
      canonicalEntry.averageScore !== null
        ? canonicalEntry.averageScore / 10
        : baseItem?.vote_average ?? originalItem?.vote_average ?? 0,
    first_air_date: releaseDateStr,
    number_of_episodes:
      canonicalEntry.episodes ??
      baseItem?.number_of_episodes ??
      originalItem?.number_of_episodes,
    number_of_seasons: group.mainSeasonCount,
    franchiseGroup: group,
    mainContinuity: group.mainContinuity,
  };
}

/**
 * Synchronously consolidates a list of normalized anime search results using
 * their inline `relations.edges` and any L1-cached franchise groups.
 *
 * - Never makes network calls (safe for immediate initial render).
 * - Deduplicates main-continuity seasons/sequels/prequels into a single canonical franchise card.
 * - Preserves unrelated anime with similar titles as separate cards.
 * - Enforces AniList-native portrait cover priority (`extraLarge` -> `large` -> `medium`).
 */
export function consolidateAnimeSearchResultsSync(items: any[]): {
  results: any[];
  needsAsyncRootResolutionIds: number[];
} {
  if (!Array.isArray(items) || items.length === 0) {
    return { results: [], needsAsyncRootResolutionIds: [] };
  }

  primeAnimeRelationNodes(items);

  // Build a shared rawNodesMap from all items in the search page + any L1 cached nodes
  const sharedRawMap = new Map<number, any>();
  const matchedPoolById = new Map<number, any>();

  for (const [cachedId, cachedNode] of l1MediaNodeCache.entries()) {
    sharedRawMap.set(cachedId, cachedNode);
  }

  for (const item of items) {
    if (!item || !isValidAnilistId(Number(item.id))) continue;
    const id = Number(item.id);
    matchedPoolById.set(id, item);
    const raw = item.anilist_raw || item;
    if (isAnimeRelationNode(raw)) {
      sharedRawMap.set(id, raw);
      const edges = raw?.relations?.edges;
      if (Array.isArray(edges)) {
        for (const edge of edges) {
          if (edge?.node && isAnimeRelationNode(edge.node, { requireExplicitAnimeType: true })) {
            const targetId = Number(edge.node.id);
            if (!sharedRawMap.has(targetId)) {
              sharedRawMap.set(targetId, edge.node);
            }
          }
        }
      }
    }
  }

  const seenCanonicalIds = new Set<number>();
  const consolidated: any[] = [];
  const needsAsyncSet = new Set<number>();

  for (const item of items) {
    if (!item) continue;
    if (item.source !== 'anilist' && item.media_type !== 'anime') {
      consolidated.push(item);
      continue;
    }

    const numericId = Number(item.id);
    if (!isValidAnilistId(numericId)) continue;

    let group = l1FranchiseByMemberId.get(numericId) || null;
    if (!group) {
      group = buildAnimeFranchiseGroupFromNodes(numericId, sharedRawMap);
    }

    if (!group) {
      const nativePoster = resolveAnimeSearchPoster(item);
      if (!seenCanonicalIds.has(numericId)) {
        seenCanonicalIds.add(numericId);
        consolidated.push({
          ...item,
          anilist_poster_path: nativePoster,
          poster_path: nativePoster,
        });
      }
      continue;
    }

    // Check if the chosen canonical root was only an unexpanded edge stub (no relations.edges loaded yet)
    // or if this item has PREQUEL / PARENT edges that haven't had their relations fetched yet.
    const canonicalRaw = sharedRawMap.get(group.canonicalId);
    const itemEdges = (item.anilist_raw || item)?.relations?.edges;
    const hasUpstreamEdge =
      Array.isArray(itemEdges) &&
      itemEdges.some(
        (e: any) =>
          (e?.relationType === 'PREQUEL' || e?.relationType === 'PARENT') &&
          isAnimeRelationNode(e?.node, { requireExplicitAnimeType: true })
      );

    if (
      !l1FranchiseByMemberId.has(numericId) &&
      (hasUpstreamEdge || (canonicalRaw && !Array.isArray(canonicalRaw?.relations?.edges)))
    ) {
      needsAsyncSet.add(numericId);
    } else {
      cacheFranchiseGroupInMemoryAndIndexedDb(group, false);
    }

    if (seenCanonicalIds.has(group.canonicalId)) {
      continue;
    }
    seenCanonicalIds.add(group.canonicalId);

    consolidated.push(buildCanonicalSearchItem(item, group, matchedPoolById));
  }

  return {
    results: consolidated,
    needsAsyncRootResolutionIds: Array.from(needsAsyncSet),
  };
}

/**
 * Resolves full multi-hop franchise groupings for a list of anime search results with
 * bounded concurrency and L1/L2 caching, collapsing duplicate franchise seasons into
 * their canonical root entry.
 */
export async function groupAnimeSearchResults(
  items: any[],
  options: { maxConcurrency?: number } = {}
): Promise<any[]> {
  if (!Array.isArray(items) || items.length === 0) return [];

  const syncPass = consolidateAnimeSearchResultsSync(items);
  if (syncPass.needsAsyncRootResolutionIds.length === 0) {
    return syncPass.results;
  }

  const maxConcurrency = Math.min(
    Math.max(options.maxConcurrency ?? MAX_FRANCHISE_CONCURRENCY, 1),
    5
  );
  const idsToResolve = syncPass.needsAsyncRootResolutionIds;

  for (let i = 0; i < idsToResolve.length; i += maxConcurrency) {
    const batch = idsToResolve.slice(i, i + maxConcurrency);
    await Promise.all(
      batch.map((id) =>
        resolveAnimeFranchise(id, { maxConcurrency }).catch(() => null)
      )
    );
  }

  return consolidateAnimeSearchResultsSync(items).results;
}
