import React, { useState, useEffect, useRef } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import {
  Search,
  X,
} from 'lucide-react';
import { searchMovies, searchTV, fetchTrending, IMAGE_BASE_URL_W500 } from '../api/tmdb';
import {
  searchAnime,
  fetchTrendingAnime,
  groupAnimeSearchResults,
  resolveAnimeSearchPoster,
} from '../api/anilist';
import { SkeletonGrid } from '../components/MiyoroSkeletons';
import EmptyState from '../components/MiyoroEmptyStates';
import { LoadingButton } from '../components/MiyoroSpinner';
import RatingRing from '../components/MiyoroRatingRing';
import {
  MoviesIcon,
  TvIcon,
  AnimeIcon
} from '../components/MiyoroIcons';
import { useTitleHoverPreview } from '../components/TitleHoverPreview';
import {
  getAnilistPortraitCandidates,
  getPortraitImageCandidates,
  resolveNextFallbackIndex,
} from '../utils/artwork';

type ActiveFilter = 'movies' | 'series' | 'anime' | '';

export default function SearchPage() {
  const [searchParams] = useSearchParams();
  const query = searchParams.get('q') || '';
  const filterParam = searchParams.get('filter');
  const filter: ActiveFilter = (filterParam === 'movies' || filterParam === 'series' || filterParam === 'anime') ? filterParam : '';
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);

  const [inputVal, setInputVal] = useState(query);
  const [results, setResults] = useState<any[]>([]);
  const [trendingItems, setTrendingItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingTrending, setLoadingTrending] = useState(true);
  const [searchError, setSearchError] = useState(false);
  const [isRetryingSearch, setIsRetryingSearch] = useState(false);
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [categoryWarning, setCategoryWarning] = useState(false);
  const warningTimerRef = useRef<number | null>(null);

  const triggerCategoryWarning = () => {
    setCategoryWarning(true);
    if (warningTimerRef.current !== null) {
      window.clearTimeout(warningTimerRef.current);
    }
    warningTimerRef.current = window.setTimeout(() => {
      setCategoryWarning(false);
    }, 2200);
  };

  useEffect(() => {
    return () => {
      if (warningTimerRef.current !== null) {
        window.clearTimeout(warningTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Keyboard shortcut listener: press '/' to focus search bar (or prompt category selection)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA'
      ) {
        e.preventDefault();
        if (!filter) {
          triggerCategoryWarning();
        } else {
          inputRef.current?.focus();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [filter]);

  // Sync inputVal when URL query changes
  useEffect(() => {
    setInputVal(query);
  }, [query]);

  // Load default fallback items ("Maybe these ?") when no search query
  useEffect(() => {
    let mounted = true;
    const loadTrending = async () => {
      setLoadingTrending(true);
      try {
        const [tmdbTrending, animeTrending] = await Promise.all([
          fetchTrending().catch(() => ({ results: [] })),
          fetchTrendingAnime(24, true).catch(() => ({ results: [] })),
        ]);

        if (!mounted) return;

        const tmdbList = tmdbTrending.results || [];
        const animeList = animeTrending.results || [];

        // Interleave for rich variety
        const combined: any[] = [];
        const maxLen = Math.max(tmdbList.length, animeList.length);
        for (let i = 0; i < maxLen; i++) {
          if (tmdbList[i]) combined.push(tmdbList[i]);
          if (animeList[i]) combined.push(animeList[i]);
        }
        setTrendingItems(combined);
      } catch (e) {
        console.error('Failed to load items:', e);
      } finally {
        if (mounted) setLoadingTrending(false);
      }
    };

    loadTrending();
    return () => {
      mounted = false;
    };
  }, []);

  // Fetch search results when query or filter changes (category is mandatory)
  useEffect(() => {
    let cancelled = false;

    const fetchResults = async () => {
      if (!filter || !query.trim()) {
        setResults([]);
        setLoading(false);
        return;
      }
      setLoading(true);
      setSearchError(false);
      setResults([]);

      try {
        if (filter === 'movies') {
          const data = await searchMovies(query);
          if (!cancelled) setResults(data.results || []);
        } else if (filter === 'series') {
          const data = await searchTV(query);
          if (!cancelled) setResults(data.results || []);
        } else if (filter === 'anime') {
          const data = await searchAnime(query, 20, true);
          if (cancelled) return;
          setResults(data.results || []);
          setLoading(false);

          // Progressive multi-hop franchise consolidation without blocking initial search render
          if (
            Array.isArray(data.needsAsyncRootResolutionIds) &&
            data.needsAsyncRootResolutionIds.length > 0 &&
            Array.isArray(data.rawResults)
          ) {
            groupAnimeSearchResults(data.rawResults)
              .then((grouped) => {
                if (!cancelled && Array.isArray(grouped)) {
                  setResults(grouped);
                }
              })
              .catch(() => {});
          }
          return;
        }
      } catch (e) {
        console.error('Search failed', e);
        if (!cancelled) setSearchError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    fetchResults();
    return () => {
      cancelled = true;
    };
  }, [query, filter]);

  // Debounced input change for instant search with skeleton feedback
  useEffect(() => {
    if (!filter) return;
    if (inputVal === query) return;

    if (!inputVal.trim()) {
      navigate(`/search?filter=${filter}`, { replace: true });
      return;
    }

    setLoading(true);
    const timer = setTimeout(() => {
      navigate(`/search?q=${encodeURIComponent(inputVal.trim())}&filter=${filter}`, { replace: true });
    }, 350);

    return () => clearTimeout(timer);
  }, [inputVal, query, filter, navigate]);

  const handleRetrySearch = async () => {
    if (!filter || !query.trim()) return;
    setIsRetryingSearch(true);
    setSearchError(false);
    setLoading(true);
    try {
      if (filter === 'movies') {
        const data = await searchMovies(query);
        setResults(data.results || []);
      } else if (filter === 'series') {
        const data = await searchTV(query);
        setResults(data.results || []);
      } else if (filter === 'anime') {
        const data = await searchAnime(query, 20, true);
        setResults(data.results || []);
        if (
          Array.isArray(data.needsAsyncRootResolutionIds) &&
          data.needsAsyncRootResolutionIds.length > 0 &&
          Array.isArray(data.rawResults)
        ) {
          groupAnimeSearchResults(data.rawResults)
            .then((grouped) => {
              if (Array.isArray(grouped)) setResults(grouped);
            })
            .catch(() => {});
        }
      }
    } catch (e) {
      setSearchError(true);
    } finally {
      setIsRetryingSearch(false);
      setLoading(false);
    }
  };

  const handleFilterClick = (clickedFilter: 'movies' | 'series' | 'anime') => {
    const nextFilter = filter === clickedFilter ? '' : clickedFilter;
    setCategoryWarning(false);

    if (!nextFilter) {
      setInputVal('');
      setResults([]);
      setLoading(false);
      navigate('/search');
      return;
    }

    if (inputVal.trim()) {
      setLoading(true);
      navigate(`/search?q=${encodeURIComponent(inputVal.trim())}&filter=${nextFilter}`);
    } else {
      setLoading(false);
      navigate(`/search?filter=${nextFilter}`);
    }

    setTimeout(() => {
      inputRef.current?.focus();
    }, 0);
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!filter) {
      triggerCategoryWarning();
      return;
    }
    if (inputVal.trim()) {
      setLoading(true);
      navigate(`/search?q=${encodeURIComponent(inputVal.trim())}&filter=${filter}`);
    }
  };

  const handleCardClick = (item: any) => {
    if (item.source === 'anilist' || item.media_type === 'anime') {
      navigate(`/anime/${item.id}`, { state: { item } });
    } else {
      const type = item.media_type || (item.first_air_date ? 'tv' : 'movie');
      if (type === 'tv') {
        navigate(`/watch/tv/${item.id}`, { state: { item } });
      } else {
        navigate(`/watch/movie/${item.id}`, { state: { item } });
      }
    }
  };

  // Helper to extract poster, title, rating for each portrait card.
  // Part C: Anime cards strictly use AniList-native portrait cover artwork (extraLarge -> large -> medium)
  // and NEVER use TMDB posters. Movie & TV cards continue using TMDB posters.
  const getCardDetails = (item: any) => {
    const isAnime = item?.source === 'anilist' || item?.media_type === 'anime';

    const title =
      item.title ||
      item.name ||
      item.original_title ||
      item.original_name ||
      'Untitled';

    const rawRating = item.vote_average
      ? Number(item.vote_average)
      : item.averageScore
      ? item.averageScore / 10
      : 0;

    const rating = rawRating > 0 ? rawRating : null;

    if (isAnime) {
      const anilistPosterUrl = resolveAnimeSearchPoster(item);
      const additionalAnilistCovers = getAnilistPortraitCandidates(item);
      const posterCandidates: string[] = [];
      if (anilistPosterUrl) posterCandidates.push(anilistPosterUrl);
      for (const candidate of additionalAnilistCovers) {
        if (!posterCandidates.includes(candidate)) {
          posterCandidates.push(candidate);
        }
      }
      const franchiseSeasons =
        typeof item?.franchiseGroup?.mainSeasonCount === 'number'
          ? item.franchiseGroup.mainSeasonCount
          : null;
      return {
        posterUrl: posterCandidates[0] || null,
        posterCandidates,
        title,
        rating,
        isAnime: true,
        franchiseSeasons,
      };
    }

    const posterCandidates = getPortraitImageCandidates(item, {
      tmdbPosterBaseUrl: IMAGE_BASE_URL_W500,
      tmdbBackdropBaseUrl: IMAGE_BASE_URL_W500,
    });

    return {
      posterUrl: posterCandidates[0] || null,
      posterCandidates,
      title,
      rating,
      isAnime: false,
      franchiseSeasons: null,
    };
  };

  // Filter trending items when no search query is active
  const filteredTrending = trendingItems.filter((item) => {
    if (!filter) return true;
    if (filter === 'anime') return item.source === 'anilist' || item.media_type === 'anime';
    if (filter === 'movies')
      return (
        item.media_type === 'movie' ||
        (item.release_date && item.source !== 'anilist' && item.media_type !== 'anime')
      );
    if (filter === 'series')
      return (
        item.media_type === 'tv' ||
        (item.first_air_date && item.source !== 'anilist' && item.media_type !== 'anime')
      );
    return true;
  });

  const isSearching = Boolean(filter && query.trim());
  const activeList = isSearching ? results : filteredTrending;
  const isLoading = isSearching ? loading : loadingTrending;

  const FILTER_TABS: { id: 'movies' | 'series' | 'anime'; label: string; icon: React.ComponentType<any> }[] = [
    { id: 'movies', label: 'Movies', icon: MoviesIcon },
    { id: 'series', label: 'TV Shows', icon: TvIcon },
    { id: 'anime', label: 'Anime', icon: AnimeIcon },
  ];

  const searchPlaceholder =
    filter === 'movies'
      ? 'Search movies...'
      : filter === 'series'
      ? 'Search TV shows...'
      : filter === 'anime'
      ? 'Search anime...'
      : 'Select a category below to start searching...';

  return (
    <div className="min-h-screen bg-black pt-6 sm:pt-10 px-4 sm:px-8 lg:px-12 pb-24 font-sans text-white select-none">
      <div className="max-w-[1450px] mx-auto space-y-6 sm:space-y-7">
        {/* 1. Sleek Search Bar UI (Category selection required before typing) */}
        <form onSubmit={handleSearchSubmit} className="relative w-full">
          <div
            onClick={() => {
              if (!filter) {
                triggerCategoryWarning();
              }
            }}
            className={`relative flex items-center h-14 sm:h-15 px-5 bg-[#121318]/90 backdrop-blur-xl border rounded-2xl shadow-[0_8px_32px_rgba(0,0,0,0.6)] transition-all duration-300 group ${
              !filter
                ? 'border-white/10 opacity-75 cursor-not-allowed'
                : 'border-white/12 focus-within:border-white/30 focus-within:ring-2 focus-within:ring-white/10'
            }`}
          >
            <Search
              className={`w-5 h-5 shrink-0 mr-3.5 transition-colors ${
                !filter
                  ? 'text-white/30'
                  : 'text-white/45 group-focus-within:text-white'
              }`}
            />
            <input
              ref={inputRef}
              type="text"
              value={inputVal}
              readOnly={!filter}
              aria-disabled={!filter}
              onChange={(e) => {
                if (!filter) {
                  triggerCategoryWarning();
                  return;
                }
                setInputVal(e.target.value);
              }}
              onKeyDown={(e) => {
                if (!filter) {
                  if (e.key !== 'Tab') {
                    e.preventDefault();
                    triggerCategoryWarning();
                  }
                  return;
                }
                if (e.key === 'Enter') {
                  handleSearchSubmit(e);
                }
              }}
              placeholder={searchPlaceholder}
              className={`w-full bg-transparent text-base sm:text-lg text-white placeholder:text-white/35 outline-none font-medium tracking-wide ${
                !filter ? 'cursor-not-allowed' : ''
              }`}
              autoFocus={Boolean(filter)}
            />
            {inputVal && filter ? (
              <button
                type="button"
                onClick={() => {
                  setInputVal('');
                  navigate(`/search?filter=${filter}`);
                  inputRef.current?.focus();
                }}
                className="p-1.5 rounded-full hover:bg-white/15 text-white/50 hover:text-white transition-all cursor-pointer active:scale-90"
                aria-label="Clear Search"
              >
                <X className="w-4 h-4" />
              </button>
            ) : (
              <kbd className="hidden sm:inline-flex items-center justify-center w-7 h-7 text-xs text-white/40 font-mono bg-white/5 border border-white/10 rounded-md shadow-inner select-none">
                /
              </kbd>
            )}
          </div>
        </form>

        {/* 2. Mandatory Category Filter Pills Bar */}
        <div className="flex flex-wrap items-center gap-2.5">
          {FILTER_TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => handleFilterClick(tab.id)}
                className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-all duration-200 cursor-pointer active:scale-95 ${
                  isActive
                    ? 'bg-[#1C1D24] border border-white/25 text-white shadow-md'
                    : categoryWarning
                    ? 'text-white bg-white/12 border border-white/45 ring-2 ring-white/20 shadow-[0_0_16px_rgba(255,255,255,0.12)]'
                    : 'text-white/60 hover:text-white bg-white/5 hover:bg-white/10 border border-white/5'
                }`}
              >
                <Icon size={18} active={isActive} className="shrink-0" />
                <span>{tab.label}</span>
              </button>
            );
          })}
          {!filter && (
            <span
              className={`ml-1 text-xs sm:text-sm font-medium transition-colors duration-200 ${
                categoryWarning ? 'text-white' : 'text-white/45'
              }`}
            >
              Select a category to search
            </span>
          )}
        </div>

        {/* 3. Section Header: "Maybe these ?" / Search Results */}
        <div className="flex items-center justify-between pt-2">
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
            {isSearching ? `Showing results for "${query}"` : 'Maybe these ?'}
          </h2>
        </div>

        {/* 4. Content Grid / Skeletons / Empty States */}
        {!isOnline ? (
          <div className="py-16 flex justify-center">
            <EmptyState variant="offline" />
          </div>
        ) : searchError ? (
          <div className="py-16 flex justify-center">
            <EmptyState
              variant="error"
              action={
                <LoadingButton
                  loading={isRetryingSearch}
                  onClick={handleRetrySearch}
                  className="px-6 py-2.5 rounded-full bg-white text-black font-semibold text-xs sm:text-sm hover:bg-white/90 transition-all cursor-pointer shadow-lg"
                >
                  Try again
                </LoadingButton>
              }
            />
          </div>
        ) : isLoading ? (
          <div className="pt-2">
            <SkeletonGrid count={14} minWidth={160} />
          </div>
        ) : isSearching && activeList.length === 0 ? (
          <div className="py-16 flex justify-center">
            <EmptyState variant="search" />
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 gap-4 sm:gap-5">
            {activeList.map((item, index) => {
              const details = getCardDetails(item);
              return (
                <SearchPosterCard
                  key={(item.id || item.mal_id || index) + '-' + index}
                  item={item}
                  index={index}
                  details={details}
                  onClick={() => handleCardClick(item)}
                />
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function SearchPosterCard({
  item,
  index,
  details,
  onClick,
}: {
  item: any;
  index: number;
  details: {
    posterUrl: string | null;
    posterCandidates: string[];
    title: string;
    rating: number | null;
    isAnime: boolean;
    franchiseSeasons?: number | null;
  };
  onClick: () => void;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const hoverPreview = useTitleHoverPreview(item, frameRef);
  const { posterUrl, posterCandidates, title, rating, isAnime, franchiseSeasons } = details;
  const [fallbackIndex, setFallbackIndex] = useState<number | null>(0);

  useEffect(() => {
    setFallbackIndex(0);
  }, [posterUrl]);

  const activePosterUrl =
    fallbackIndex !== null ? (posterCandidates[fallbackIndex] ?? null) : null;

  return (
    <div
      tabIndex={0}
      data-card-transforming={hoverPreview.isTransforming ? 'true' : 'false'}
      onMouseEnter={hoverPreview.onMouseEnter}
      onMouseLeave={hoverPreview.onMouseLeave}
      onMouseDown={hoverPreview.onMouseDown}
      onFocus={hoverPreview.onFocus}
      onBlur={hoverPreview.onBlur}
      onClick={onClick}
      className="relative z-10 flex-shrink-0 cursor-pointer flex flex-col group transition-all duration-300 ease-out hover:z-50 focus:outline-none"
    >
      {/* Portrait Poster Container */}
      <div
        ref={frameRef}
        style={{
          opacity: hoverPreview.isTransforming ? 0 : 1,
          transition: hoverPreview.isTransforming ? 'opacity 60ms linear' : 'opacity 140ms ease-out',
        }}
        className="relative rounded-xl overflow-hidden bg-[#141414] border border-white/10 shadow-[0_4px_15px_rgba(0,0,0,0.5),0_0_20px_rgba(255,255,255,0.06)] group-hover:border-white/25 group-focus-visible:border-white/40 z-20 aspect-[2/3] w-full"
      >
        {activePosterUrl ? (
          <img
            src={activePosterUrl}
            alt={title}
            loading={index < 7 ? 'eager' : 'lazy'}
            decoding="async"
            className="w-full h-full object-cover transition-transform duration-300 ease-out"
            onError={() => {
              setFallbackIndex((prev) =>
                resolveNextFallbackIndex(prev, posterCandidates.length)
              );
            }}
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-[#1C1D24] via-[#131419] to-[#0B0C0F] flex flex-col items-center justify-center p-4 text-center">
            <span className="text-xs font-bold uppercase tracking-widest text-white/35 mb-1.5">
              {isAnime ? 'Anime' : 'Poster'}
            </span>
            <span className="text-sm font-bold text-white/75 line-clamp-3 leading-snug">
              {title}
            </span>
          </div>
        )}

        <RatingRing value={rating} corner="top-right" className="z-30" />

        {isAnime && franchiseSeasons && franchiseSeasons > 1 && (
          <div className="pointer-events-none absolute bottom-2.5 left-2.5 z-30">
            <span className="px-2 py-0.5 rounded-md bg-black/80 border border-white/20 backdrop-blur-md text-[10px] font-bold tracking-wide text-white/95 shadow-md">
              {franchiseSeasons} Seasons
            </span>
          </div>
        )}
      </div>

      {/* Clean Title Only underneath poster */}
      <div
        className="pt-2.5 px-0.5"
        style={{
          opacity: hoverPreview.isTransforming ? 0 : 1,
          transition: 'opacity 120ms ease-out',
        }}
      >
        <h3
          className="text-sm font-bold text-white truncate group-hover:text-white transition-colors"
          title={title}
        >
          {title}
        </h3>
      </div>
    </div>
  );
}
