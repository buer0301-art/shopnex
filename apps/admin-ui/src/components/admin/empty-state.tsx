import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { LocalizedContent } from '@shopnex/admin-i18n/react'

/** A list with nothing in it yet: what it is for, and the way to the first one */
export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
}: {
  icon?: LucideIcon
  title: ReactNode
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="flex flex-col items-center gap-1.5 px-6 py-16 text-center">
      {Icon && (
        <div className="mb-3 flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Icon className="size-6" />
        </div>
      )}
      <h2 className="text-base font-medium"><LocalizedContent>{title}</LocalizedContent></h2>
      {children && <p className="max-w-sm text-sm text-muted-foreground"><LocalizedContent>{children}</LocalizedContent></p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  )
}
