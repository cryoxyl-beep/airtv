import React, { useEffect, useState } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { fetchAnimeDetails, resolveAnimeFranchise } from '../api/anilist';
import type { AnimeFranchiseGroup, AnimeFranchiseEntry } from '../api/animeFranchise';
import { getCachedAnimeFranchise } from '../api/animeFranchise';
import { fetchDetails, fetchTVSeason, getSeedItem, resolveLogo, getCachedLogo } from '../api/tmdb';
import { buildAnimeEpisodeList } from '../api/animeResolver';
import { extractAnimeSeasons } from '../api/animeRelations';
import WatchPageContent from '../components/WatchPage';
import MoreEpisodesPopover from '../components/MoreEpisodesPopover';
import AnimeFranchisePopover from '../components/AnimeFranchisePopover';
import WatchPageSkeleton from '../components/WatchPageSkeleton';
import { getWatchProgress, saveWatchProgress } from '../utils/preferences';
import { getLandscapeImageCandidates, sanitizeAnimeArtworkFields } from '../utils/artwork';

interface WatchPageProps {
  type: 'movie' | 'tv' | 'anime';
}

export default function WatchPage({ type }: WatchPageProps) {
  const { id, season, episode } = useParams();
  const navigate = useNavigate();
  const location = useLocation();

  const rawInitialSeed =
    (location.state as any)?.item || (id ? getSeedItem(type, parseInt(id, 10)) : null);
  const initialSeed =
    type === 'anime' && rawInitialSeed
      ? sanitizeAnimeArtworkFields(rawInitialSeed)
      : rawInitialSeed;

  const [data, setData] = useState<any>(initialSeed);
  const [resolvedLogoUrl, setResolvedLogoUrl] = useState<string | null>(() =>
    initialSeed ? getCachedLogo(initialSeed) : null
  );

  useEffect(() => {
    if (!data) return;
    const cached = getCachedLogo(data);
    if (cached) setResolvedLogoUrl(cached);
    let mounted = true;
    resolveLogo(data).then((url) => {
      if (mounted && url) setResolvedLogoUrl(url);
    });
    return () => {
      mounted = false;
    };
  }, [data]);

  // Resolve initial watch progress from localStorage or URL params
  const savedProgress = id ? getWatchProgress(type, id) : null;
  const urlSeason = season ? parseInt(season, 10) : undefined;
  const urlEpisode = episode ? parseInt(episode, 10) : undefined;

  const hasExplicitUrlProgress =
    (urlSeason !== undefined && urlSeason > 1) ||
    (urlEpisode !== undefined && urlEpisode > 1);

  const resolvedSeason =
    type === 'tv'
      ? hasExplicitUrlProgress
        ? urlSeason || 1
        : savedProgress?.season || urlSeason || 1
      : type === 'anime'
      ? id
        ? parseInt(id, 10)
        : 1
      : 1;

  const resolvedEpisode =
    type === 'movie'
      ? 1
      : hasExplicitUrlProgress
      ? urlEpisode || 1
      : savedProgress?.episode || urlEpisode || 1;

  // Only consider as progress if user has explicit saved progress percentage > 0 or explicit URL progress
  const hasProgress = Boolean(
    (savedProgress && typeof savedProgress.progress === 'number' && savedProgress.progress > 0) ||
    hasExplicitUrlProgress
  );
  const progressPercent = savedProgress?.progress ?? (hasExplicitUrlProgress ? 0.35 : 0);

  const [selectedPopoverSeason, setSelectedPopoverSeason] = useState<number>(resolvedSeason);
  const [showMoreEpisodes, setShowMoreEpisodes] = useState(false);
  const [showFranchiseBrowser, setShowFranchiseBrowser] = useState(false);
  const [franchiseGroup, setFranchiseGroup] = useState<AnimeFranchiseGroup | null>(() => {
    if (type !== 'anime') return null;
    if (initialSeed?.franchiseGroup) return initialSeed.franchiseGroup;
    const numericId = id ? parseInt(id, 10) : 0;
    return numericId ? getCachedAnimeFranchise(numericId) : null;
  });

  const [seasonData, setSeasonData] = useState<any>(() => {
    if (type === 'tv' && initialSeed?.['season/1'] && resolvedSeason === 1) {
      return initialSeed['season/1'];
    }
    return null;
  });
  const [popoverSeasonData, setPopoverSeasonData] = useState<any>(null);
  const [loading, setLoading] = useState(!initialSeed);
  const [loadingEpisodes, setLoadingEpisodes] = useState(type === 'tv' || type === 'anime');
  const [error, setError] = useState(false);

  // Sync selectedPopoverSeason when resolvedSeason changes
  useEffect(() => {
    setSelectedPopoverSeason(resolvedSeason);
  }, [resolvedSeason, id]);

  // If URL explicitly specifies progress > S1E1, persist it so Resume stays consistent
  useEffect(() => {
    if (id && hasExplicitUrlProgress) {
      saveWatchProgress(type, id, {
        season: type === 'tv' ? urlSeason || 1 : undefined,
        episode: urlEpisode || 1,
        progress: savedProgress?.progress ?? 0.35,
      });
    }
  }, [id, type, hasExplicitUrlProgress, urlSeason, urlEpisode]);

  useEffect(() => {
    let mounted = true;
    const numericId = id ? parseInt(id, 10) : 0;
    if (!numericId) {
      setError(true);
      setLoading(false);
      return;
    }

    const seed = (location.state as any)?.item || getSeedItem(type, numericId);
    if (seed) {
      if (type === 'anime' && seed.anilist_raw && !seed.animeGroup) {
        seed.animeGroup = { seasons: extractAnimeSeasons(seed.anilist_raw) };
      }
      if (type === 'anime') {
        const cachedFranchise = seed.franchiseGroup || getCachedAnimeFranchise(numericId);
        if (cachedFranchise) setFranchiseGroup(cachedFranchise);
      }
      setData(seed);
      setLoading(false);
    } else {
      if (type === 'anime') {
        setFranchiseGroup(getCachedAnimeFranchise(numericId));
      }
      setLoading(true);
    }

    const loadContent = async () => {
      setError(false);
      setLoadingEpisodes(type === 'tv' || type === 'anime');
      let isRedirecting = false;

      try {
        if (type === 'anime') {
          const details = await fetchAnimeDetails(numericId);
          if (!mounted) return;
          if (details) {
            details.animeGroup = { seasons: extractAnimeSeasons(details.anilist_raw) };
            setData({ ...details });
            setLoading(false);

            // Resolve full multi-hop anime franchise group in parallel
            resolveAnimeFranchise(numericId, { seedMedia: details })
              .then((resolvedGroup) => {
                if (mounted && resolvedGroup) {
                  setFranchiseGroup(resolvedGroup);
                }
              })
              .catch(() => {});

            const numEpisodes = details.number_of_episodes || 12;
            const streamEps = details.anilist_raw?.streamingEpisodes;

            // Fast provisional episodes while TVDB/Jikan resolves
            if (Array.isArray(streamEps) && streamEps.length > 0 && !seasonData) {
              setSeasonData({
                episodes: streamEps.map((se: any, idx: number) => ({
                  episode_number: idx + 1,
                  name: se.title
                    ? se.title.replace(/^Episode\s+\d+\s*-\s*/i, '')
                    : `Episode ${idx + 1}`,
                  overview: '',
                  still_path: se.thumbnail || details.backdrop_path,
                })),
              });
            }

            const mergedEpisodes = await buildAnimeEpisodeList(
              numericId,
              numEpisodes,
              streamEps,
              details.backdrop_path
            );
            if (mounted) {
              setSeasonData({ episodes: mergedEpisodes });
              setLoadingEpisodes(false);
            }
          } else if (!seed) {
            setError(true);
          }
        } else if (type === 'tv') {
          const [details, explicitSeason] = await Promise.all([
            fetchDetails(numericId, 'tv'),
            resolvedSeason !== 1
              ? fetchTVSeason(numericId, resolvedSeason).catch(() => null)
              : Promise.resolve(null),
          ]);

          if (!mounted) return;
          setData(details);
          setLoading(false);

          const seasons = details.seasons || [];
          let targetSeason = resolvedSeason;
          const seasonExists = seasons.find((s: any) => s.season_number === targetSeason);

          if (!seasonExists && seasons.length > 0) {
            const validSeason = seasons.find((s: any) => s.season_number > 0) || seasons[0];
            targetSeason = validSeason.season_number;
            isRedirecting = true;
            navigate(`/watch/tv/${id}/${targetSeason}/1`, { replace: true });
            return;
          }

          if (targetSeason === 1 && details['season/1']) {
            setSeasonData(details['season/1']);
            setPopoverSeasonData(details['season/1']);
            setLoadingEpisodes(false);
          } else if (explicitSeason) {
            setSeasonData(explicitSeason);
            setPopoverSeasonData(explicitSeason);
            setLoadingEpisodes(false);
          } else {
            try {
              const sData = await fetchTVSeason(numericId, targetSeason);
              if (mounted) {
                setSeasonData(sData);
                setPopoverSeasonData(sData);
              }
            } catch (e) {
              console.error('fetchTVSeason failed:', e);
            } finally {
              if (mounted) setLoadingEpisodes(false);
            }
          }
        } else {
          const details = await fetchDetails(numericId, 'movie');
          if (mounted) {
            setData(details);
            setLoading(false);
            setLoadingEpisodes(false);
          }
        }
      } catch (err: any) {
        console.error('Failed to load watch data:', err.message || err);
        if (mounted && !seed) {
          setError(true);
        }
      } finally {
        if (mounted && !isRedirecting) {
          setLoading(false);
          setLoadingEpisodes(false);
        }
      }
    };

    loadContent();
    return () => {
      mounted = false;
    };
  }, [id, type]);

  // Load season data for the More Episodes popover when switching seasons in TV or Anime mode
  useEffect(() => {
    if (!id || !data) return;

    if (type === 'tv') {
      if (selectedPopoverSeason === resolvedSeason && seasonData) {
        setPopoverSeasonData(seasonData);
        return;
      }
      if (selectedPopoverSeason === 1 && data['season/1']) {
        setPopoverSeasonData(data['season/1']);
        return;
      }

      let mounted = true;
      setLoadingEpisodes(true);
      fetchTVSeason(parseInt(id, 10), selectedPopoverSeason)
        .then((res) => {
          if (mounted) {
            setPopoverSeasonData(res);
            setLoadingEpisodes(false);
          }
        })
        .catch((e) => {
          console.error('fetchTVSeason failed:', e);
          if (mounted) setLoadingEpisodes(false);
        });

      return () => {
        mounted = false;
      };
    }

    if (type === 'anime') {
      if (selectedPopoverSeason === resolvedSeason && seasonData) {
        setPopoverSeasonData(seasonData);
        return;
      }

      let mounted = true;
      setLoadingEpisodes(true);
      fetchAnimeDetails(selectedPopoverSeason)
        .then(async (details) => {
          if (!mounted || !details) return;
          const numEpisodes = details.number_of_episodes || (details.format === 'MOVIE' ? 1 : 12);
          const streamEps = details.anilist_raw?.streamingEpisodes;
          const mergedEpisodes = await buildAnimeEpisodeList(
            selectedPopoverSeason,
            numEpisodes,
            streamEps,
            details.backdrop_path || data.backdrop_path
          );
          if (mounted) {
            setPopoverSeasonData({ episodes: mergedEpisodes });
            setLoadingEpisodes(false);
          }
        })
        .catch((e) => {
          console.error('fetchAnimeDetails for season failed:', e);
          if (mounted) setLoadingEpisodes(false);
        });

      return () => {
        mounted = false;
      };
    }
  }, [selectedPopoverSeason, resolvedSeason, id, type, data, seasonData]);

  // Build ordered anime seasons list: series and canon movies in watching order first, then any standalone franchise movies
  const animeSeasons = React.useMemo(() => {
    if (type !== 'anime') return undefined;
    if (franchiseGroup) {
      const seen = new Set<number>();
      const list: Array<{ id: number; season_number: number; name: string; episode_count?: number }> = [];

      // 1. Main watching order continuity (series + canon sequel/prequel movies in order)
      let sCount = 0;
      for (const entry of franchiseGroup.mainContinuity) {
        if (seen.has(entry.id)) continue;
        seen.add(entry.id);
        const isMovie = entry.format === 'MOVIE';
        if (!isMovie) sCount += 1;
        const label = isMovie
          ? entry.title || 'Movie'
          : entry.installmentLabel && franchiseGroup.mainContinuity.length > 1
          ? `${entry.installmentLabel}: ${entry.title}`
          : entry.title || `Season ${sCount}`;
        list.push({
          id: entry.id,
          season_number: entry.id,
          name: label,
          episode_count: entry.episodes || (isMovie ? 1 : undefined),
        });
      }

      // 2. Remaining franchise movies (after main series watching order)
      for (const movie of franchiseGroup.categories.movies || []) {
        if (seen.has(movie.id)) continue;
        seen.add(movie.id);
        list.push({
          id: movie.id,
          season_number: movie.id,
          name: movie.title || 'Movie',
          episode_count: movie.episodes || 1,
        });
      }

      // Ensure current anime is included if it was an extra/special opened directly
      const currentNumericId = id ? parseInt(id, 10) : 0;
      if (currentNumericId && !seen.has(currentNumericId) && data) {
        list.unshift({
          id: currentNumericId,
          season_number: currentNumericId,
          name: data.title || data.name || 'Current',
          episode_count: data.number_of_episodes || undefined,
        });
      }

      return list;
    }

    if (data?.animeGroup?.seasons && Array.isArray(data.animeGroup.seasons)) {
      return data.animeGroup.seasons;
    }
    return undefined;
  }, [type, franchiseGroup, data, id]);

  if (loading && !data) {
    return (
      <div className="min-h-screen bg-black font-sans text-white relative overflow-hidden">
        <div className="w-full relative bg-black">
          <WatchPageSkeleton type={type === 'anime' ? 'tv' : type} />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen bg-black flex flex-col items-center justify-center text-white gap-4">
        <p className="text-xl">Content unavailable.</p>
        <button
          onClick={() => navigate(-1)}
          className="px-6 py-2 bg-white/10 hover:bg-white/20 rounded-md transition-colors"
        >
          Go Back
        </button>
      </div>
    );
  }

  const handlePrimaryPlay = () => {
    if (!id) return;
    if (type === 'movie') {
      saveWatchProgress('movie', id, { progress: 0.35 });
      navigate(`/play/movie/${id}`);
    } else if (type === 'tv') {
      saveWatchProgress('tv', id, {
        season: resolvedSeason,
        episode: resolvedEpisode,
        progress: 0.35,
      });
      navigate(`/play/tv/${id}/${resolvedSeason}/${resolvedEpisode}`);
    } else if (type === 'anime') {
      saveWatchProgress('anime', id, {
        episode: resolvedEpisode,
        progress: 0.35,
      });
      navigate(`/play/anime/${id}/${resolvedEpisode}`);
    }
  };

  const handlePlayFromBeginning = () => {
    if (!id) return;
    if (type === 'movie') {
      saveWatchProgress('movie', id, { progress: 0.05 });
      navigate(`/play/movie/${id}`);
    } else if (type === 'tv') {
      saveWatchProgress('tv', id, { season: 1, episode: 1, progress: 0.1 });
      navigate(`/play/tv/${id}/1/1`);
    } else if (type === 'anime') {
      saveWatchProgress('anime', id, { episode: 1, progress: 0.1 });
      navigate(`/play/anime/${id}/1`);
    }
  };

  const handleEpisodeSelectFromPopover = (epNum: number, sNum?: number) => {
    if (!id) return;
    setShowMoreEpisodes(false);
    if (type === 'tv') {
      const targetS = sNum || selectedPopoverSeason || resolvedSeason;
      saveWatchProgress('tv', id, { season: targetS, episode: epNum, progress: 0.35 });
      navigate(`/play/tv/${id}/${targetS}/${epNum}`);
    } else if (type === 'anime') {
      const targetAnimeId = sNum || selectedPopoverSeason || parseInt(id, 10);
      saveWatchProgress('anime', String(targetAnimeId), { episode: epNum, progress: 0.35 });
      navigate(`/play/anime/${targetAnimeId}/${epNum}`);
    }
  };

  const activePopoverEpisodes =
    selectedPopoverSeason === resolvedSeason
      ? seasonData?.episodes || popoverSeasonData?.episodes || []
      : popoverSeasonData?.episodes || [];

  const handleSelectFranchiseEntry = (entry: AnimeFranchiseEntry) => {
    setShowFranchiseBrowser(false);
    setShowMoreEpisodes(false);
    const currentId = id ? parseInt(id, 10) : 0;
    if (entry.id && entry.id !== currentId) {
      navigate(`/anime/${entry.id}`);
    }
  };

  return (
    <div className="min-h-screen bg-black font-sans text-white relative overflow-hidden">
      {/* Full-Viewport Cinematic Watch Page */}
      <div className="w-full relative bg-black">
        <WatchPageContent
          item={data ? { ...data, logo_path: resolvedLogoUrl || data.logo_path } : null}
          type={type}
          seasonNumber={type === 'tv' ? resolvedSeason : (data?.tmdb_season || 1)}
          episodeNumber={type === 'tv' || type === 'anime' ? resolvedEpisode : 1}
          seasonData={type === 'tv' || type === 'anime' ? seasonData : undefined}
          franchiseGroup={type === 'anime' ? franchiseGroup : null}
          hasProgress={hasProgress}
          progressPercent={progressPercent}
          isPopoverOpen={showMoreEpisodes || showFranchiseBrowser}
          onPlay={handlePrimaryPlay}
          onPlayFromBeginning={handlePlayFromBeginning}
          onOpenMoreEpisodes={() => {
            setSelectedPopoverSeason(resolvedSeason);
            setShowMoreEpisodes(true);
          }}
          onOpenFranchiseBrowser={() => {
            setShowFranchiseBrowser(true);
          }}
        />
      </div>

      {/* Interactive More Episodes Popover (Anime & TV Series Only) */}
      {(type === 'tv' || type === 'anime') && (
        <MoreEpisodesPopover
          isOpen={showMoreEpisodes}
          onClose={() => setShowMoreEpisodes(false)}
          type={type}
          title={data.title || data.name || 'Episodes'}
          item={data}
          logoUrl={resolvedLogoUrl}
          backdropPath={
            type === 'anime'
              ? getLandscapeImageCandidates(data, { type: 'anime' })[0]
              : data.backdrop_path
          }
          seasons={type === 'tv' ? data.seasons || [] : animeSeasons}
          selectedSeason={selectedPopoverSeason}
          activePlayingSeason={resolvedSeason}
          currentEpisode={resolvedEpisode}
          hasProgress={hasProgress}
          episodes={activePopoverEpisodes}
          loadingEpisodes={loadingEpisodes}
          onSeasonChange={(newSeason) => setSelectedPopoverSeason(newSeason)}
          onEpisodeSelect={handleEpisodeSelectFromPopover}
        />
      )}

      {/* Interactive Anime Extras Browser Popover */}
      {type === 'anime' && (
        <AnimeFranchisePopover
          isOpen={showFranchiseBrowser}
          onClose={() => setShowFranchiseBrowser(false)}
          franchiseGroup={franchiseGroup}
          currentAnimeId={id ? parseInt(id, 10) : Number(data?.id || 0)}
          logoUrl={resolvedLogoUrl}
          onSelectEntry={handleSelectFranchiseEntry}
        />
      )}
    </div>
  );
}
