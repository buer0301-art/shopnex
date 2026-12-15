// Rename / publish / delete dialogs for the theme pages, one at a time for the theme they were opened on.
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ThemeDocument } from '@shopnex/storefront-sdk/theme'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { orpc, type Outputs } from '@/lib/orpc'

export type Theme = Outputs['admin']['themes']['list'][number]

type Kind = 'rename' | 'publish' | 'delete' | 'import'
// Kept while the dialog animates closed; `n` counts openings, so the rename form starts over each time
type Pending = { kind: Kind; theme: Theme; open: boolean; n: number }

/** `open('rename', theme)`… and the dialogs to render. Done dialogs refresh the theme list. */
export function useThemeDialogs() {
  const queryClient = useQueryClient()
  const [pending, setPending] = useState<Pending | null>(null)
  const open = (kind: Kind, theme: Theme) => setPending((p) => ({ kind, theme, open: true, n: (p?.n ?? 0) + 1 }))
  const onClose = () => setPending((p) => p && { ...p, open: false })
  const onDone = () => queryClient.invalidateQueries({ queryKey: orpc.admin.themes.key() })
  const props = (kind: Kind) => ({
    ...(pending?.kind === kind ? { theme: pending.theme, open: pending.open } : { theme: null, open: false }),
    onClose,
    onDone,
  })
  const dialogs = (
    <>
      <RenameDialog key={pending?.n} {...props('rename')} />
      <PublishDialog {...props('publish')} />
      <ImportSettingsDialog key={`import-${pending?.n ?? 0}`} {...props('import')} />
      <DeleteDialog {...props('delete')} />
    </>
  )
  return { open, dialogs }
}

type DialogProps = { theme: Theme | null; open: boolean; onClose: () => void; onDone: () => Promise<unknown> }

function RenameDialog({ theme, open, onClose, onDone }: DialogProps) {
  const { t } = useAdminLocale()
  const [name, setName] = useState(theme?.name ?? '')
  const rename = useMutation(orpc.admin.themes.rename.mutationOptions())

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!theme) return
    try {
      await rename.mutateAsync({ id: theme.id, name })
      await onDone()
      onClose()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('Could not rename'))
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('Rename theme')}</DialogTitle>
          <DialogDescription>{t('Only you and your staff see this name.')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} aria-label={t('Name')} autoFocus />
          <DialogFooter>
            <DialogClose render={<Button variant="outline" type="button" />}>{t('Cancel')}</DialogClose>
            <Button type="submit" disabled={!name.trim() || rename.isPending}>
              {t('Save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function PublishDialog({ theme, open, onClose, onDone }: DialogProps) {
  const { t } = useAdminLocale()
  const publish = useMutation(
    orpc.admin.themes.publish.mutationOptions({
      onSuccess: async () => {
        toast.success(t('{name} is now your current theme', { name: theme?.name ?? '' }))
        await onDone()
        onClose()
      },
      onError: (e) => toast.error(e.message),
    }),
  )
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('Use {name}?', { name: theme?.name ?? '' })}</DialogTitle>
          <DialogDescription>
            {t('It’s published and replaces your current theme, so buyers see it right away. The theme it replaces stays in your themes.')}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>{t('Cancel')}</DialogClose>
          <Button disabled={publish.isPending} onClick={() => theme && publish.mutate({ id: theme.id })}>
            {publish.isPending ? t('Publishing…') : t('Use theme')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function DeleteDialog({ theme, open, onClose, onDone }: DialogProps) {
  const { t } = useAdminLocale()
  const remove = useMutation(
    orpc.admin.themes.delete.mutationOptions({
      onSuccess: async () => {
        await onDone()
        onClose()
      },
      onError: (e) => toast.error(e.message),
    }),
  )
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('Delete {name}?', { name: theme?.name ?? '' })}</DialogTitle>
          <DialogDescription>{t('Its customizations are deleted too. This can’t be undone.')}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>{t('Keep it')}</DialogClose>
          <Button
            variant="destructive"
            disabled={remove.isPending}
            onClick={() => theme && remove.mutate({ id: theme.id })}
          >
            {t('Delete theme')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ImportSettingsDialog({ theme, open, onClose, onDone }: DialogProps) {
  const { t } = useAdminLocale()
  const fileRef = useRef<HTMLInputElement>(null)
  const [raw, setRaw] = useState('')
  const [error, setError] = useState<string | null>(null)
  const importMutation = useMutation(orpc.admin.themes.importSettings.mutationOptions())

  async function handleFile(file: File | undefined) {
    if (!file) return
    setRaw(await file.text())
    setError(null)
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!theme) return
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(raw)
    } catch {
      setError(t('Invalid JSON format'))
      return
    }
    const checked = ThemeDocument.safeParse(parsedJson)
    if (!checked.success) {
      setError(checked.error.issues[0]?.message ?? t('Invalid theme settings document'))
      return
    }
    try {
      await importMutation.mutateAsync({ id: theme.id, document: checked.data })
      toast.success(t('Settings imported to draft'))
      await onDone()
      onClose()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('Could not import settings'))
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('Import settings (.json)')}</DialogTitle>
          <DialogDescription>
            {t('Replaces the draft of {name}. Custom code fields are stripped for safety. Nothing goes live until you publish.', {
              name: theme?.name ?? '',
            })}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
              {t('Choose JSON file')}
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(e) => {
                void handleFile(e.target.files?.[0])
                e.target.value = ''
              }}
            />
          </div>
          <Textarea
            value={raw}
            onChange={(e) => {
              setRaw(e.target.value)
              setError(null)
            }}
            rows={8}
            placeholder='{ "settings": {}, "pages": {} }'
            className="font-mono text-xs"
          />
          {error && <p className="text-xs text-destructive">{error}</p>}
          <DialogFooter>
            <DialogClose render={<Button variant="outline" type="button" />}>{t('Cancel')}</DialogClose>
            <Button type="submit" disabled={!raw.trim() || importMutation.isPending}>
              {importMutation.isPending ? t('Importing…') : t('Import to draft')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
