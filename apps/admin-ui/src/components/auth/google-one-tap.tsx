import { useRouter, useNavigate } from '@tanstack/react-router'
import { useEffect } from 'react'
import { toast } from 'sonner'
import { createOneTapClient } from '@shopnex/auth/client'
import { INTENT_HEADER, type SignInIntent } from '@shopnex/auth/intent'
import { getGoogleClientId } from '@/lib/session.functions'
import { clearAdminContext } from '@/lib/admin-context'

/**
 * Google's One Tap prompt: a small popup offering the Google account the browser is already signed in to. Renders
 * nothing itself. Skipped quietly when Google isn't configured, or when the visitor has dismissed it or blocks it
 * (the "Login with Google" button below the form still works).
 */
export function GoogleOneTap({
  intent,
  callbackURL,
}: {
  intent: SignInIntent
  callbackURL: string
}) {
  const navigate = useNavigate()
  const router = useRouter()

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const clientId = await getGoogleClientId()
      if (!clientId || cancelled) return
      // A separate client: the app's shared one is built before the client id is known. Sessions are cookies, so
      // signing in here signs in everywhere.
      const client = createOneTapClient(clientId)
      await client.oneTap({
        // Stay open when they click elsewhere on the page; the X still closes it
        cancelOnTapOutside: false,
        fetchOptions: {
          headers: { [INTENT_HEADER]: intent },
          onError: (ctx) => {
            toast.error(ctx.error.message || 'Could not sign in with Google')
          },
          onSuccess: async () => {
            clearAdminContext(router)
            await navigate({ href: callbackURL, replace: true })
            await router.invalidate()
          },
        },
        // Dismissed or blocked: nothing to do, the button is still there
        onPromptNotification: () => {},
      })
    })().catch(() => {})
    return () => {
      cancelled = true
      // It no longer closes on outside clicks, so close it when this page goes away
      ;(window as { google?: { accounts?: { id?: { cancel?: () => void } } } }).google?.accounts?.id?.cancel?.()
    }
  }, [intent, callbackURL, navigate, router])

  return null
}
