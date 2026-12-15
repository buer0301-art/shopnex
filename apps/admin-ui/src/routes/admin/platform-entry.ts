import { createFileRoute } from '@tanstack/react-router'
import { auth, requireImpersonationOrigin } from '@shopnex/auth'

export const Route = createFileRoute('/admin/platform-entry')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const adminUrl = process.env.APP_URL
        if (!adminUrl) return new Response(null, { status: 404 })
        try {
          requireImpersonationOrigin(request.headers, 'platform')
        } catch {
          return new Response(null, { status: 403 })
        }
        const form = await request.formData().catch(() => null)
        const token = form?.get('token')
        if (typeof token !== 'string' || token.length < 32 || token.length > 128)
          return new Response(null, { status: 400 })
        // The browser starts the navigation from the configured Platform origin. Only this receiving server
        // can pass that submission on to the same-origin Better Auth endpoint.
        const url = new URL('/api/auth/platform-impersonation/consume', adminUrl)
        const response = await auth.handler(new Request(url, {
          method: 'POST',
          headers: {
            origin: url.origin,
            cookie: request.headers.get('cookie') ?? '',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ token }),
        }))
        const result = new Headers({
          'cache-control': 'no-store',
          location: response.ok ? '/admin' : '/admin/platform-session',
        })
        for (const cookie of response.headers.getSetCookie()) result.append('set-cookie', cookie)
        return new Response(null, { status: 303, headers: result })
      },
    },
  },
})
