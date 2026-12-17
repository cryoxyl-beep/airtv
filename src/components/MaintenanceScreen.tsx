import React from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { MiyoroWordmark } from './MiyoroWordmark';

const UPDATE_ITEMS = [
  {
    index: '01.',
    title: 'Playback & Stream Routing',
    description:
      'Reworking media handoffs, episode switching, and player recovery across movies, series, and anime.',
  },
  {
    index: '02.',
    title: 'Catalog & Artwork Pipeline',
    description:
      'Rebuilding title indexing and high-resolution poster, backdrop, and clear-logo delivery.',
  },
  {
    index: '03.',
    title: 'Interface & Navigation',
    description:
      'Refining watch-page layouts, browse rows, and search responsiveness before bringing routes back online.',
  },
] as const;

export default function MaintenanceScreen() {
  const navigate = useNavigate();

  const handleReturnToLanding = () => {
    navigate('/');
  };

  return (
    <div className="relative min-h-screen w-full bg-black text-white flex flex-col justify-between overflow-x-hidden selection:bg-white/25">
      {/* Subtle atmospheric dark cinema backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_75%_55%_at_50%_18%,rgba(255,255,255,0.06)_0%,rgba(12,13,18,0.45)_52%,rgba(0,0,0,1)_100%)]"
      />

      {/* Minimal Header */}
      <header className="relative z-10 w-full max-w-5xl mx-auto px-6 sm:px-10 pt-8 sm:pt-10 flex items-center justify-between gap-6">
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            handleReturnToLanding();
          }}
          aria-label="Miyoro landing page"
          className="inline-flex items-center focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70 rounded-md"
        >
          <MiyoroWordmark
            variant="lockup"
            height={34}
            className="w-[140px] sm:w-[168px] h-auto text-white"
          />
        </a>

        <button
          type="button"
          onClick={handleReturnToLanding}
          className="text-sm font-medium text-white/70 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70 rounded-sm"
        >
          Back to Landing
        </button>
      </header>

      {/* Main Editorial Maintenance Notice */}
      <main className="relative z-10 w-full max-w-5xl mx-auto px-6 sm:px-10 py-14 sm:py-20">
        <div className="max-w-3xl">
          <p className="text-xs sm:text-sm font-medium tracking-wide text-white/60">
            Platform Maintenance · Updates in Progress
          </p>

          <h1 className="mt-4 text-[clamp(2.25rem,4.5vw,3.5rem)] font-bold tracking-tight leading-[1.08] text-white [text-wrap:balance]">
            Miyoro is undergoing updates.
          </h1>

          <p className="mt-5 text-base sm:text-lg leading-relaxed text-white/75 max-w-2xl">
            Please be patient until updates are pushed. The site remains unoperational until then —
            browsing, search, watch pages, and streaming playback are temporarily offline while
            core improvements are deployed.
          </p>

          <div className="mt-8 flex flex-wrap items-center gap-5">
            <button
              type="button"
              onClick={handleReturnToLanding}
              className="inline-flex items-center gap-2.5 px-6 py-3 rounded-lg bg-white text-black text-sm font-semibold hover:bg-white/90 active:scale-[0.99] transition-all whitespace-nowrap shrink-0 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
            >
              <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Return to Landing</span>
            </button>
          </div>
        </div>

        {/* Hairline separated update breakdown */}
        <section
          aria-label="Current maintenance work"
          className="mt-14 sm:mt-16 pt-10 border-t border-white/10 grid grid-cols-1 md:grid-cols-3 gap-8 sm:gap-10"
        >
          {UPDATE_ITEMS.map((item) => (
            <div key={item.index} className="space-y-2">
              <h2 className="text-sm sm:text-base font-semibold tracking-tight text-white">
                <span className="text-white/50 tabular-nums mr-2">{item.index}</span>
                {item.title}
              </h2>
              <p className="text-sm leading-relaxed text-white/65">{item.description}</p>
            </div>
          ))}
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="relative z-10 w-full max-w-5xl mx-auto px-6 sm:px-10 pb-8 pt-6 border-t border-white/[0.07] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs text-white/50">
        <span>Miyoro</span>
        <span>All catalog and playback routes remain locked until the next update push.</span>
      </footer>
    </div>
  );
}
