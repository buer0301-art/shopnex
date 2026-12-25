import { useState, type CSSProperties } from 'react'
import { cn } from 'cn'

const LOADER_CYCLE_MS = 2200

// The ShopZero mark (S + slashed zero). Outer S follows currentColor; center Ø uses Signal Orange.
export function ShopnexLogo({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 120 120"
      className={className}
      fill="none"
      strokeWidth={12}
      strokeLinecap="butt"
      strokeLinejoin="round"
      aria-hidden
    >
      <path
        stroke="currentColor"
        d="M 102 39 V 34 A 20 20 0 0 0 82 14 H 38 A 20 20 0 0 0 18 34 V 36 A 18 18 0 0 0 36 54 H 44"
      />
      <path
        stroke="currentColor"
        d="M 18 81 V 86 A 20 20 0 0 0 38 106 H 82 A 20 20 0 0 0 102 86 V 84 A 18 18 0 0 0 84 66 H 76"
      />
      <rect x="44" y="36" width="32" height="48" rx="10" className="stroke-[#EA580C] dark:stroke-[#F97316]" />
      <line x1="46" y1="74" x2="74" y2="46" strokeWidth={11} className="stroke-[#EA580C] dark:stroke-[#F97316]" />
    </svg>
  )
}

// The mark drawing itself in, then wiping out from the start, in a loop: a loading state for previews and
// other empty panels.
// Stands still (dimmed) for people who prefer reduced motion.
export function ShopnexLoader({ className }: { className?: string }) {
  // Start mid-cycle, where the page's clock is, so a loader that replaces another carries on instead of starting over
  const [phase] = useState(() =>
    typeof document === 'undefined' ? 0 : -((document.timeline.currentTime as number) % LOADER_CYCLE_MS),
  )
  return (
    <svg
      viewBox="0 0 120 120"
      className={cn('shopnex-loader', className)}
      style={{ '--shopnex-phase': `${phase}ms` } as CSSProperties}
      suppressHydrationWarning
      fill="none"
      strokeWidth={12}
      strokeLinecap="butt"
      strokeLinejoin="round"
      role="status"
      aria-label="Loading"
    >
      <style>{`
        .shopnex-loader path, .shopnex-loader rect, .shopnex-loader line { stroke-dasharray: 1; animation: shopnex-draw ${LOADER_CYCLE_MS}ms ease-in-out infinite; animation-delay: var(--shopnex-phase, 0ms); }
        .shopnex-loader path + path { animation-delay: calc(var(--shopnex-phase, 0ms) + 160ms); }
        .shopnex-loader rect { animation-delay: calc(var(--shopnex-phase, 0ms) + 260ms); }
        .shopnex-loader line { animation-delay: calc(var(--shopnex-phase, 0ms) + 340ms); }
        @keyframes shopnex-draw {
          0% { stroke-dashoffset: 1; }
          45% { stroke-dashoffset: 0; }
          55% { stroke-dashoffset: 0; }
          100% { stroke-dashoffset: -1; }
        }
        @media (prefers-reduced-motion: reduce) {
          .shopnex-loader path, .shopnex-loader rect, .shopnex-loader line { animation: none; stroke-dashoffset: 0; opacity: 0.4; }
        }
      `}</style>
      <path
        pathLength={1}
        stroke="currentColor"
        d="M 102 39 V 34 A 20 20 0 0 0 82 14 H 38 A 20 20 0 0 0 18 34 V 36 A 18 18 0 0 0 36 54 H 44"
      />
      <path
        pathLength={1}
        stroke="currentColor"
        d="M 18 81 V 86 A 20 20 0 0 0 38 106 H 82 A 20 20 0 0 0 102 86 V 84 A 18 18 0 0 0 84 66 H 76"
      />
      <rect pathLength={1} x="44" y="36" width="32" height="48" rx="10" className="stroke-[#EA580C] dark:stroke-[#F97316]" />
      <line pathLength={1} x1="46" y1="74" x2="74" y2="46" strokeWidth={11} className="stroke-[#EA580C] dark:stroke-[#F97316]" />
    </svg>
  )
}

// The mark in a bordered tile, matching the sidebar's "Back to admin" button.
// `size-*!` on the logo beats parents that size every svg, like the sidebar menu button.
export function ShopnexBadge({ size = 'sm' }: { size?: 'sm' | 'lg' }) {
  return (
    <div
      className={cn(
        'flex aspect-square shrink-0 items-center justify-center border',
        size === 'sm' ? 'size-8 rounded-lg' : 'size-12 rounded-xl',
      )}
    >
      <ShopnexLogo className={size === 'sm' ? 'size-5!' : 'size-7!'} />
    </div>
  )
}

// Logo and name, shown above the sign-in, setup and app consent cards
export function ShopnexBrand() {
  return (
    <div className="mb-6 flex flex-col items-center gap-3 text-lg font-semibold">
      <ShopnexBadge size="lg" />
      <span>
        Shop<span className="text-[#EA580C] dark:text-[#F97316]">Zero</span>
      </span>
    </div>
  )
}
