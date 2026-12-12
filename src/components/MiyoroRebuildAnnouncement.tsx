import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Sparkles, X, Wrench, CheckCircle2, AlertTriangle } from 'lucide-react';

export const MIYORO_REBUILD_POPUP_SESSION_KEY = 'miyoro_v3_rebuild_popup_dismissed';

export const MIYORO_REBUILD_COPY = {
  badge: 'Miyoro 3.0 Coming',
  bannerSummary:
    'Miyoro is being rebuilt for better performance and an upgraded UI. The site remains accessible until the updates launch — expect occasional bugs and glitches on the current version.',
  modalTitle: 'Miyoro is Being Rebuilt',
  modalSubtitle:
    'We are rebuilding Miyoro from the ground up for faster performance and an upgraded interface.',
  points: [
    {
      id: 'upgrade',
      title: 'Performance & UI Upgrade',
      body: 'Faster loading, smoother browsing, and a redesigned experience are actively in development for Miyoro 3.0.',
    },
    {
      id: 'access',
      title: 'Accessible Until Launch',
      body: 'You can keep using Miyoro normally while the rebuild is underway.',
    },
    {
      id: 'glitches',
      title: 'Expect Bugs & Glitches',
      body: 'You may run into occasional bugs or visual glitches on the current version until Miyoro 3.0 arrives.',
    },
  ],
  ctaLabel: 'Got it, continue to Miyoro',
} as const;

export function hasDismissedRebuildPopup(): boolean {
  if (typeof window === 'undefined' || !window.sessionStorage) return false;
  try {
    return window.sessionStorage.getItem(MIYORO_REBUILD_POPUP_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

export function markRebuildPopupDismissed(): void {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    window.sessionStorage.setItem(MIYORO_REBUILD_POPUP_SESSION_KEY, '1');
  } catch {
    // ignore storage errors
  }
}

/**
 * Determines whether the Miyoro 3.0 announcement modal should automatically appear.
 * Triggers exclusively on the homepage (/home) once any initial splash screen has finished
 * and the user has not yet dismissed it in the current browser session.
 */
export function shouldAutoShowRebuildPopup(params: {
  pathname: string;
  isSplashActive: boolean;
  dismissed: boolean;
}): boolean {
  return params.pathname === '/home' && !params.isSplashActive && !params.dismissed;
}

interface MiyoroRebuildBannerProps {
  hasSidebarOffset?: boolean;
  onOpenDetails: () => void;
}

export const MiyoroRebuildBanner: React.FC<MiyoroRebuildBannerProps> = ({
  hasSidebarOffset = false,
  onOpenDetails,
}) => {
  return (
    <div
      role="status"
      aria-live="polite"
      className={`sticky top-0 z-[110] w-full shrink-0 border-b border-amber-400/20 bg-[#0D0E13]/95 backdrop-blur-xl text-white shadow-[0_6px_24px_rgba(0,0,0,0.55)] ${
        hasSidebarOffset ? 'md:pl-[88px]' : ''
      }`}
    >
      <div className="mx-auto flex max-w-[1600px] items-center justify-between gap-3 px-3.5 py-2 sm:px-6">
        <div className="flex min-w-0 flex-1 items-center justify-center gap-2.5 text-left sm:text-center">
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-amber-400/35 bg-amber-400/12 px-2 py-0.5 text-[10px] sm:text-[11px] font-bold uppercase tracking-[0.12em] text-amber-300">
            <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>{MIYORO_REBUILD_COPY.badge}</span>
          </span>
          <p className="min-w-0 text-[11px] sm:text-xs leading-snug text-white/85">
            {MIYORO_REBUILD_COPY.bannerSummary}
          </p>
        </div>

        <button
          type="button"
          onClick={onOpenDetails}
          className="shrink-0 rounded-md border border-white/15 bg-white/8 px-2.5 py-1 text-[11px] font-semibold text-white/90 transition-colors hover:border-white/30 hover:bg-white/15 hover:text-white cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/70"
        >
          Details
        </button>
      </div>
    </div>
  );
};

interface MiyoroRebuildModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const MiyoroRebuildModal: React.FC<MiyoroRebuildModalProps> = ({
  isOpen,
  onClose,
}) => {
  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen || typeof document === 'undefined') return null;

  const iconMap = {
    upgrade: <Wrench className="h-4 w-4 text-amber-300 shrink-0" aria-hidden="true" />,
    access: <CheckCircle2 className="h-4 w-4 text-emerald-300 shrink-0" aria-hidden="true" />,
    glitches: <AlertTriangle className="h-4 w-4 text-amber-300 shrink-0" aria-hidden="true" />,
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[260] flex items-center justify-center bg-black/80 p-4 sm:p-6 backdrop-blur-md animate-fade-in"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="miyoro-rebuild-modal-title"
      aria-describedby="miyoro-rebuild-modal-description"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-lg overflow-hidden rounded-2xl border border-white/14 bg-[#0E0F14]/96 text-white shadow-[0_28px_90px_rgba(0,0,0,0.95)] select-none"
      >
        {/* Subtle top accent gradient */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-amber-300/70 to-transparent"
        />

        {/* Header */}
        <div className="relative border-b border-white/10 bg-gradient-to-b from-amber-400/[0.07] via-white/[0.02] to-transparent px-6 pt-6 pb-5">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close announcement"
            className="absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-white/70 transition-colors hover:border-white/25 hover:bg-white/12 hover:text-white cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
          >
            <X className="h-4 w-4" />
          </button>

          <div className="inline-flex items-center gap-1.5 rounded-md border border-amber-400/35 bg-amber-400/12 px-2.5 py-1 text-[11px] font-bold uppercase tracking-[0.14em] text-amber-300">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{MIYORO_REBUILD_COPY.badge}</span>
          </div>

          <h2
            id="miyoro-rebuild-modal-title"
            className="mt-3.5 pr-8 text-2xl font-bold tracking-tight text-white"
          >
            {MIYORO_REBUILD_COPY.modalTitle}
          </h2>
          <p
            id="miyoro-rebuild-modal-description"
            className="mt-1.5 text-sm leading-relaxed text-white/70"
          >
            {MIYORO_REBUILD_COPY.modalSubtitle}
          </p>
        </div>

        {/* Body */}
        <div className="space-y-3 px-6 py-5">
          {MIYORO_REBUILD_COPY.points.map((point) => (
            <div
              key={point.id}
              className="flex items-start gap-3 rounded-xl border border-white/8 bg-white/[0.03] px-4 py-3"
            >
              <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] border border-white/10">
                {iconMap[point.id]}
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-white">{point.title}</h3>
                <p className="mt-0.5 text-xs sm:text-[13px] leading-relaxed text-white/65">
                  {point.body}
                </p>
              </div>
            </div>
          ))}
        </div>

        {/* Footer */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-t border-white/10 bg-white/[0.02] px-6 py-4">
          <span className="text-xs font-semibold uppercase tracking-[0.16em] text-amber-300/90">
            {MIYORO_REBUILD_COPY.badge}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center justify-center rounded-xl bg-white px-5 py-2.5 text-sm font-semibold text-black transition-all hover:bg-white/90 active:scale-[0.98] cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
          >
            {MIYORO_REBUILD_COPY.ctaLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
