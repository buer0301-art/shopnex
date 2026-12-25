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
    plugins: [
      {
        name: 'shopnex-local-checkout',
        configureServer(server) {
          // In dev the checkout's module graph belongs to the admin's Vite server. Redirect browsers
          // to the same hostname on the admin port (e.g. my-shop.lvh.me:3100) so checkout stays same-site
          // and hydrates without proxying Astro's own Vite assets.
          server.middlewares.use((request, response, next) => {
            const path = request.url
            if (!path?.startsWith('/checkout/')) return next()
            const rawHost = (request.headers.host || 'localhost').split(':')[0] || 'localhost'
            const host = /^[a-z0-9.-]+$/i.test(rawHost) ? rawHost : 'localhost'
            const appPort = (() => {
              try {
                return new URL(process.env.APP_URL || 'http://localhost:3100').port || '3100'
              } catch {
                return '3100'
              }
            })()
            response.writeHead(307, { location: `http://${host}:${appPort}${path}` })
            response.end()
          })
        },
      },
    ],
    server: {
      // Allow local multi-tenant subdomains (e.g. <slug>.lvh.me:4321).
      allowedHosts: ['.lvh.me'],
      // Local multi-tenant development serves the storefront on :4321 and ShopNex on :3100. Keep the
      // merchant host so the API resolves the request to the right shop.
      proxy: {
        '/api': { target: process.env.APP_URL || 'http://localhost:3100', changeOrigin: false },
        '/_serverFn': { target: process.env.APP_URL || 'http://localhost:3100', changeOrigin: false },
      },
    },
  },
})
