import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared'
import { VersionThemeSwitch } from '@/components/version-theme-switch'

// The ShopZero mark (S + slashed zero). Outer S follows currentColor; center Ø uses Signal Orange.
function Logo() {
  return (
    <svg
      viewBox="0 0 120 120"
      width={22}
      height={22}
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
      <rect x="44" y="36" width="32" height="48" rx="10" stroke="#EA580C" />
      <line x1="46" y1="74" x2="74" y2="46" strokeWidth={11} stroke="#EA580C" />
    </svg>
  )
}

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: (
        <>
          <Logo />
          <span className="font-medium">ShopZero</span>
        </>
      ),
    },
    links: [{ text: 'API reference', url: '/reference/', external: true }],
    githubUrl: 'https://github.com/shopnex-ai/shopnex',
    slots: { themeSwitch: VersionThemeSwitch },
  }
}
