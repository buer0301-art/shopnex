// The "…" menu of a theme copy (Online store: the current theme's card and the list under it)
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import {
  ClipboardCopyIcon,
  CodeIcon,
  CopyIcon,
  DownloadIcon,
  EllipsisIcon,
  PencilIcon,
  Trash2Icon,
  UploadIcon,
} from 'lucide-react'
import { useNavigate } from '@tanstack/react-router'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { client } from '@/lib/orpc'
import type { Theme } from './theme-dialogs'

// The copy's draft as JSON: what a theme style on the marketplace is made of
export async function copySettings(theme: Theme) {
  try {
    const { draft } = await client.admin.themes.get({ id: theme.id })
    await navigator.clipboard.writeText(JSON.stringify(draft, null, 2))
    toast.success(`Copied ${theme.name}’s settings`, {
      description: `To sell it as a style for ${theme.themeId} on the marketplace, paste them in a new theme style.`,
    })
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'Couldn’t copy the settings')
  }
}

export async function exportSettings(theme: Theme) {
  try {
    const { draft } = await client.admin.themes.get({ id: theme.id })
    const blob = new Blob([JSON.stringify(draft, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${theme.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || theme.themeId}-settings.json`
    link.click()
    URL.revokeObjectURL(url)
    toast.success(`Exported ${theme.name}’s settings`)
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'Couldn’t export the settings')
  }
}

type MenuProps = {
  theme: Theme
  onRename: () => void
  onDuplicate?: () => void
  onCopySettings?: () => void
  onImportSettings?: () => void
  onDelete: () => void
}

// A live copy can't be deleted: its storefront shows it
export function ThemeMenu({ theme, onRename, onDuplicate, onCopySettings, onImportSettings, onDelete }: MenuProps) {
  const { t } = useAdminLocale()
  const navigate = useNavigate()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={t('More actions')} />}>
        <EllipsisIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuItem onClick={onRename}>
          <PencilIcon />
          {t('Rename')}
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => navigate({ to: '/admin/online-store/editor/$id/code', params: { id: theme.id } })}
        >
          <CodeIcon />
          {t('Edit code')}
        </DropdownMenuItem>
        {onDuplicate && (
          <DropdownMenuItem onClick={onDuplicate}>
            <CopyIcon />
            {t('Duplicate')}
          </DropdownMenuItem>
        )}
        {onCopySettings && (
          <>
            <DropdownMenuItem onClick={onCopySettings}>
              <ClipboardCopyIcon />
              {t('Copy settings')}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => void exportSettings(theme)}>
              <DownloadIcon />
              {t('Export settings (.json)')}
            </DropdownMenuItem>
          </>
        )}
        {onImportSettings && (
          <DropdownMenuItem onClick={onImportSettings}>
            <UploadIcon />
            {t('Import settings (.json)')}
          </DropdownMenuItem>
        )}
        {theme.role !== 'live' && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={onDelete}>
              <Trash2Icon />
              {t('Delete')}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
