import { Link, type ToOptions } from '@tanstack/react-router'
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { SearchXIcon } from 'lucide-react'
import { Page } from '@/components/admin/page'
import { PageHeader } from '@/components/admin/page-header'
import { Button } from '@/components/ui/button'
import { isMissing } from '@/lib/not-found'

type Back = { to: ToOptions['to']; label: string }

/**
 * What the admin shows when what was asked for is not there: a URL that matches nothing, or a record that was removed
 * (or belongs to another shop). It says what is missing and offers one way on, the list it belongs to or Home. It stays
 * a page, not a redirect: the person sees what happened and the Back button still works.
 */
export function NotFound({
  title = 'Page not found',
  message = 'It may have been removed, moved, or belong to another shop.',
  back,
}: {
  title?: string
  message?: string
  /** Where to go instead; Home when left out */
  back?: Back
}) {
  const { t } = useAdminLocale()
  return (
    <Page width="narrow">
      <div className="flex flex-col items-center gap-4 py-24 text-center">
        <SearchXIcon className="size-10 text-muted-foreground" />
        <h1 className="text-2xl font-semibold tracking-tight">{t(title)}</h1>
        <p className="max-w-md text-sm text-muted-foreground">{t(message)}</p>
        <Button nativeButton={false} render={<Link to={back?.to ?? '/admin'} />}>
          {back ? t('Back to {label}', { label: t(back.label) }) : t('Back to Home')}
        </Button>
      </div>
    </Page>
  )
}

/**
 * What a detail screen shows when its record did not load: the not-found page when the record is gone (or the id in the
 * URL is not valid), the error itself otherwise.
 */
export function LoadError({ error, noun, back }: { error: Error; noun: string; back: Back }) {
  const { t } = useAdminLocale()
  if (isMissing(error)) return <NotFound title={`${noun} not found`} back={back} />
  return (
    <div className="space-y-4">
      <PageHeader back={back} title={t('Could not load {noun}', { noun: t(noun) })} />
      <p className="text-muted-foreground">{error.message}</p>
    </div>
  )
}
