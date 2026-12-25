import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { useQuery } from '@tanstack/react-query'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { orpc } from '@/lib/orpc'

export function ProductChannelsSelectCard({
  selectedIds,
  onChange,
}: {
  selectedIds: string[] | null
  onChange: (nextIds: string[]) => void
}) {
  const { t } = useAdminLocale()
  const channels = useQuery(orpc.admin.channels.list.queryOptions())

  // Default to the channels configured to auto-publish new products
  const defaultIds = (channels.data ?? []).filter((c) => c.autoPublish).map((c) => c.id)
  const effectiveIds = selectedIds ?? defaultIds

  const toggle = (channelId: string, checked: boolean) => {
    const rest = effectiveIds.filter((id) => id !== channelId)
    onChange(checked ? [...rest, channelId] : rest)
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sales channels</CardTitle>
        <CardDescription>
          Where this product is sold. Only active products show, on the channels checked.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {channels.isPending ? (
          <Skeleton className="h-16 w-full" />
        ) : channels.error ? (
          <p className="text-sm text-destructive">{channels.error.message}</p>
        ) : channels.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('No sales channels configured.')}</p>
        ) : (
          <ul className="space-y-2">
            {channels.data.map((channel) => (
              <li key={channel.id}>
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1 size-4 accent-brand"
                    checked={effectiveIds.includes(channel.id)}
                    onChange={(e) => toggle(channel.id, e.target.checked)}
                  />
                  <span className="font-medium">{channel.name}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
