import React, { useEffect, useState } from 'react';
import { X, Play, Check } from 'lucide-react';
import type {
  AnimeFranchiseCategories,
  AnimeFranchiseEntry,
  AnimeFranchiseGroup,
  FranchiseCategoryKey,
} from '../api/animeFranchise';
import { extractAnilistNativeCover } from '../api/animeFranchise';

interface AnimeFranchisePopoverProps {
  isOpen: boolean;
  onClose: () => void;
  franchiseGroup: AnimeFranchiseGroup | null;
  currentAnimeId: number;
  logoUrl?: string | null;
  onSelectEntry: (entry: AnimeFranchiseEntry) => void;
}

const EXTRAS_CATEGORY_META: Array<{
  key: FranchiseCategoryKey;
  label: string;
}> = [
  { key: 'specials', label: 'Specials' },
  { key: 'sideStories', label: 'Side Stories' },
  { key: 'spinOffs', label: 'Spin-offs' },
  { key: 'relatedEntries', label: 'Related' },
];

function formatReleaseYear(entry: AnimeFranchiseEntry): string | null {
  const year = entry.releaseYear || entry.seasonYear || entry.startDate?.year || null;
  return year ? String(year) : null;
}

export default function AnimeFranchisePopover({
  isOpen,
  onClose,
  franchiseGroup,
  currentAnimeId,
  logoUrl,
  onSelectEntry,
}: AnimeFranchisePopoverProps) {
  const [selectedCategory, setSelectedCategory] =
    useState<FranchiseCategoryKey>('specials');
  const [logoFailed, setLogoFailed] = useState(false);

  useEffect(() => {
    setLogoFailed(false);
  }, [logoUrl]);

  useEffect(() => {
    if (!franchiseGroup) return;
    const cats = franchiseGroup.categories;
    for (const { key } of EXTRAS_CATEGORY_META) {
      if (cats[key]?.some((e) => e.id === currentAnimeId)) {
        setSelectedCategory(key);
        return;
      }
    }
    const firstWithItems = EXTRAS_CATEGORY_META.find(
      ({ key }) => (cats[key]?.length || 0) > 0
    );
    if (firstWithItems) {
      setSelectedCategory(firstWithItems.key);
    }
  }, [franchiseGroup, currentAnimeId, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !franchiseGroup) return null;

  const availableCategories = EXTRAS_CATEGORY_META.filter(
    ({ key }) => (franchiseGroup.categories[key]?.length || 0) > 0
  );

  if (availableCategories.length === 0) return null;

  const activeCategoryKey = availableCategories.some(
    (c) => c.key === selectedCategory
  )
    ? selectedCategory
    : availableCategories[0]?.key || 'specials';

  const entries: AnimeFranchiseEntry[] =
    franchiseGroup.categories[activeCategoryKey as keyof AnimeFranchiseCategories] ||
    [];

  const canonicalTitle =
    franchiseGroup.canonicalEntry?.title || 'Extras';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 md:p-8 bg-black/80 backdrop-blur-md animate-in fade-in duration-200"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`${canonicalTitle} Extras`}
    >
      <div
        className="relative w-full max-w-5xl h-[84vh] max-h-[780px] bg-[#0d0d0f]/95 border border-white/10 rounded-2xl md:rounded-3xl shadow-[0_30px_100px_rgba(0,0,0,0.95)] backdrop-blur-2xl flex flex-col overflow-hidden text-white"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 md:px-8 md:py-5 border-b border-white/[0.08] shrink-0 bg-[#121214]/90 backdrop-blur-md">
          <div className="flex flex-col items-start min-w-0 pr-4">
            {logoUrl && !logoFailed ? (
              <img
                src={logoUrl}
                alt={canonicalTitle}
                className="max-h-10 md:max-h-12 w-auto max-w-[240px] md:max-w-[320px] object-contain object-left drop-shadow-[0_4px_12px_rgba(0,0,0,0.85)] select-none"
                draggable={false}
                onError={() => setLogoFailed(true)}
              />
            ) : (
              <h2 className="text-xl md:text-2xl font-black tracking-tight text-white truncate drop-shadow-md">
                {canonicalTitle}
              </h2>
            )}
            <span className="text-xs font-semibold text-white/60 mt-1 tracking-wide">
              Extras
            </span>
          </div>

          <button
            onClick={onClose}
            className="w-10 h-10 rounded-full bg-white/5 hover:bg-white/15 border border-white/10 hover:border-white/20 flex items-center justify-center text-white/70 hover:text-white transition-all duration-200 shrink-0 cursor-pointer"
            aria-label="Close Extras"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Category Filter Tabs */}
        {availableCategories.length > 1 && (
          <div className="px-6 py-3 md:px-8 border-b border-white/[0.08] bg-[#101013] flex items-center gap-2 overflow-x-auto scrollbar-hide shrink-0">
            {availableCategories.map(({ key, label }) => {
              const isSelected = key === activeCategoryKey;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSelectedCategory(key)}
                  className={`px-4 py-1.5 rounded-xl text-xs sm:text-sm font-semibold transition-all duration-150 flex items-center shrink-0 cursor-pointer ${
                    isSelected
                      ? 'bg-white text-black shadow-[0_4px_14px_rgba(255,255,255,0.18)]'
                      : 'bg-white/[0.05] hover:bg-white/[0.10] text-white/75 hover:text-white border border-white/[0.06]'
                  }`}
                >
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Entries List */}
        <div className="flex-1 overflow-y-auto p-4 md:p-6 space-y-3 [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:bg-white/20 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-track]:bg-transparent">
          {entries.map((entry) => {
            const isCurrent = entry.id === currentAnimeId;
            const coverUrl = extractAnilistNativeCover(entry);
            const releaseLabel = formatReleaseYear(entry);

            return (
              <ExtraEntryRow
                key={`${activeCategoryKey}-${entry.id}`}
                entry={entry}
                isCurrent={isCurrent}
                coverUrl={coverUrl}
                releaseLabel={releaseLabel}
                onSelect={() => onSelectEntry(entry)}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}

function ExtraEntryRow({
  entry,
  isCurrent,
  coverUrl,
  releaseLabel,
  onSelect,
}: {
  entry: AnimeFranchiseEntry;
  isCurrent: boolean;
  coverUrl: string | null;
  releaseLabel: string | null;
  onSelect: () => void;
}) {
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <button
      type="button"
      onClick={onSelect}
      className={`w-full text-left group rounded-xl p-3 md:p-4 transition-all duration-200 flex items-center gap-4 md:gap-5 border cursor-pointer ${
        isCurrent
          ? 'bg-white/[0.11] border-white/35 shadow-[0_4px_24px_rgba(0,0,0,0.55)]'
          : 'bg-white/[0.025] hover:bg-white/[0.07] border-white/[0.06] hover:border-white/15'
      }`}
    >
      {/* AniList Portrait Cover Artwork */}
      <div className="relative w-16 sm:w-20 aspect-[2/3] rounded-lg overflow-hidden bg-[#18181b] border border-white/10 shrink-0">
        {coverUrl && !imgFailed ? (
          <img
            src={coverUrl}
            alt={entry.title}
            loading="lazy"
            decoding="async"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center p-2 text-center text-[10px] font-bold text-white/35">
            {entry.format || 'EXTRA'}
          </div>
        )}

        <div className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity duration-200">
          {isCurrent ? (
            <Check className="w-6 h-6 text-white stroke-[2.5]" />
          ) : (
            <Play className="w-6 h-6 text-white fill-white ml-0.5" />
          )}
        </div>
      </div>

      {/* Clean Entry Details without noisy pill tags */}
      <div className="flex-1 min-w-0 flex flex-col justify-center gap-1">
        <div className="flex items-center gap-2 text-xs font-medium text-white/55">
          {releaseLabel && <span>{releaseLabel}</span>}
          {releaseLabel && typeof entry.episodes === 'number' && entry.episodes > 0 && (
            <span>•</span>
          )}
          {typeof entry.episodes === 'number' && entry.episodes > 0 && (
            <span>
              {entry.episodes} {entry.episodes === 1 ? 'Episode' : 'Episodes'}
            </span>
          )}
        </div>

        <h3 className="text-sm sm:text-base font-bold text-white group-hover:text-white truncate">
          {entry.title}
        </h3>

        {entry.description && (
          <p className="text-xs sm:text-[13px] text-white/55 group-hover:text-white/75 line-clamp-2 leading-relaxed">
            {entry.description}
          </p>
        )}
      </div>
    </button>
  );
}
