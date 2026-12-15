// @ts-check
import node from '@astrojs/node'
import { defineConfig } from 'astro/config'

export default defineConfig({
  // Rendered per request: the theme and its settings come from ShopNex (Online store → Themes) and products
  // appear without a rebuild. `node dist/server/entry.mjs` serves the build (from this folder: it reads themes/).
  // Themes' CSS and scripts are built by scripts/themes.mjs, not Vite.
  output: 'server',
  adapter: node({ mode: 'standalone' }),
  server: {
    // Bind IPv4 loopback too so local *.lvh.me (127.0.0.1) reaches the dev server.
    host: '127.0.0.1',
  },
  vite: {
    server: {
      // Allow local multi-tenant subdomains (e.g. <slug>.lvh.me:4321).
      allowedHosts: ['.lvh.me'],
      // Local multi-tenant development serves the storefront on :4321 and ShopNex on :3000. Keep the
      // merchant host so the API resolves the request to the right shop.
      proxy: {
        '/api': { target: 'http://localhost:3000', changeOrigin: false },
        '/_serverFn': { target: 'http://localhost:3000', changeOrigin: false },
        '/checkout': { target: 'http://localhost:3000', changeOrigin: false },
      },
    },
  },
})
