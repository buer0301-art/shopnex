import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import {
  AlertCircleIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  InboxIcon,
  RefreshCwIcon,
  SearchIcon,
  XIcon,
} from 'lucide-react'
import { errorMessage } from './rpc-client'
import { useToast } from './toast'

export const tenantStatuses = { active: 'Active', suspended: 'Suspended', archived: 'Archived' } as const
export const tenantFilterStatuses = {
  active: 'Active',
  expiring: 'Expiring',
  expired: 'Expired',
  suspended: 'Suspended',
  archived: 'Archived',
} as const
export const shopStatuses = { active: 'Open for business', paused: 'Paused' } as const
export const roles = { owner: 'Owner', admin: 'Admin', member: 'Member' } as const

export const VALIDITY_PERIOD_GROUPS = [
  {
    groupLabel: 'Trial period',
    options: [{ value: '15d', label: '15 days' }],
  },
  {
    groupLabel: 'Monthly (1–6 months)',
    options: [
      { value: '1m', label: '1 month' },
      { value: '2m', label: '2 months' },
      { value: '3m', label: '3 months' },
      { value: '4m', label: '4 months' },
      { value: '5m', label: '5 months' },
      { value: '6m', label: '6 months' },
    ],
  },
  {
    groupLabel: 'Yearly (1–5 years)',
    options: [
      { value: '1y', label: '1 year' },
      { value: '2y', label: '2 years' },
      { value: '3y', label: '3 years' },
      { value: '4y', label: '4 years' },
      { value: '5y', label: '5 years' },
    ],
  },
  {
    groupLabel: 'Long-term',
    options: [{ value: 'permanent', label: 'Permanent (no expiry)' }],
  },
] as const

export type ValidityPeriodValue = (typeof VALIDITY_PERIOD_GROUPS)[number]['options'][number]['value']

const EXPIRING_SOON_MS = 7 * 24 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

export function isExpiredAt(expiresAt: Date | string | null | undefined, now = Date.now()): boolean {
  if (!expiresAt) return false
  return new Date(expiresAt).getTime() <= now
}

export function isExpiringSoonAt(
  status: keyof typeof tenantStatuses,
  expiresAt: Date | string | null | undefined,
  now = Date.now(),
): boolean {
  if (status !== 'active' || !expiresAt) return false
  const remaining = new Date(expiresAt).getTime() - now
  return remaining > 0 && remaining <= EXPIRING_SOON_MS
}

function addMonthsUtc(base: Date, months: number): Date {
  const total = base.getUTCFullYear() * 12 + base.getUTCMonth() + months
  const year = Math.floor(total / 12)
  const month = total % 12
  const maxDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return new Date(
    Date.UTC(
      year,
      month,
      Math.min(base.getUTCDate(), maxDay),
      base.getUTCHours(),
      base.getUTCMinutes(),
      base.getUTCSeconds(),
      base.getUTCMilliseconds(),
    ),
  )
}

export function previewTenantExpiry(
  currentExpiresAt: Date | string | null | undefined,
  period: ValidityPeriodValue,
  mode: 'extend' | 'reset' = 'extend',
  now = new Date(),
): Date | null {
  if (period === 'permanent') return null
  const current = currentExpiresAt ? new Date(currentExpiresAt) : null
  const anchor = mode === 'extend' && current && current.getTime() > now.getTime() ? current : now
  if (period === '15d') return new Date(anchor.getTime() + 15 * DAY_MS)
  if (period.endsWith('m')) return addMonthsUtc(anchor, Number.parseInt(period.slice(0, -1), 10))
  return addMonthsUtc(anchor, Number.parseInt(period.slice(0, -1), 10) * 12)
}

export type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'accent'

export function Badge({ tone = 'neutral', dot = false, children }: { tone?: BadgeTone; dot?: boolean; children: ReactNode }) {
  return (
    <span className="badge" data-tone={tone}>
      {dot && <span className="badge-dot" aria-hidden="true" />}
      {children}
    </span>
  )
}

const statusTone = (value: string): BadgeTone => {
  if (value === 'active' || value === 'verified' || value === 'valid') return 'success'
  if (value === 'suspended' || value === 'banned' || value === 'failed' || value === 'expired') return 'danger'
  if (value === 'pending' || value === 'expiring' || value === 'paused') return 'warning'
  return 'neutral'
}

export function Status({ value, label }: { value: string; label: string }) {
  const { t } = useAdminLocale()
  return (
    <Badge tone={statusTone(value)} dot>
      {t(label)}
    </Badge>
  )
}

export function TenantStatusBadge({
  status,
  expiresAt,
}: {
  status: keyof typeof tenantStatuses
  expiresAt?: Date | string | null
}) {
  if (status === 'active' && isExpiredAt(expiresAt)) {
    return <Status value="expired" label="Expired" />
  }
  if (isExpiringSoonAt(status, expiresAt)) {
    return <Status value="expiring" label="Expiring" />
  }
  return <Status value={status} label={tenantStatuses[status]} />
}

export function TenantExpiryCell({
  status,
  expiresAt,
}: {
  status: keyof typeof tenantStatuses
  expiresAt?: Date | string | null
}) {
  const { t, date } = useAdminLocale()
  if (!expiresAt) return <span className="muted">{t('Permanent (no expiry)')}</span>
  const target = new Date(expiresAt)
  const diffDays = Math.ceil((target.getTime() - Date.now()) / DAY_MS)
  return (
    <div>
      <div className="nowrap">{date(target)}</div>
      {status !== 'archived' && (
        <div className="cell-sub">
          {diffDays <= 0
            ? t('Expired')
            : diffDays <= 30
              ? t('{days} days left', { days: diffDays })
              : null}
        </div>
      )}
    </div>
  )
}

export function ValidityPeriodSelect({
  name = 'validityPeriod',
  value,
  defaultValue = '1y',
  onChange,
  hint,
}: {
  name?: string
  value?: ValidityPeriodValue
  defaultValue?: ValidityPeriodValue
  onChange?: (next: ValidityPeriodValue) => void
  hint?: string
}) {
  const { t } = useAdminLocale()
  return (
    <label className="field">
      <span className="field-label">{t('Validity period')}</span>
      <select
        name={name}
        value={value}
        defaultValue={value === undefined ? defaultValue : undefined}
        onChange={onChange ? (e) => onChange(e.currentTarget.value as ValidityPeriodValue) : undefined}
        required
      >
        {VALIDITY_PERIOD_GROUPS.map((group) => (
          <optgroup key={group.groupLabel} label={t(group.groupLabel)}>
            {group.options.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {t(opt.label)}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  )
}

export function RoleBadge({ role }: { role: keyof typeof roles }) {
  const { t } = useAdminLocale()
  const tone: BadgeTone = role === 'owner' ? 'accent' : role === 'admin' ? 'info' : 'neutral'
  return <Badge tone={tone}>{t(roles[role])}</Badge>
}

export function Field({
  label,
  hint,
  ...input
}: ComponentProps<'input'> & { label: string; hint?: string }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <input {...input} />
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  )
}

export function PageHeader({
  title,
  description,
  badge,
  children,
}: {
  title: string
  description?: string
  badge?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="page-header">
      <div className="page-header-text">
        <div className="row">
          <h1>{title}</h1>
          {badge}
        </div>
        {description && <p className="page-subtitle">{description}</p>}
      </div>
      {children && <div className="actions">{children}</div>}
    </div>
  )
}

export function CopyButton({ value, label }: { value: string; label?: string }) {
  const { t } = useAdminLocale()
  const toast = useToast()
  const [copied, setCopied] = useState(false)

  async function onCopy() {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      toast.success(t('Copied to clipboard'))
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      toast.error(t('Copy failed'))
    }
  }

  return (
    <button
      type="button"
      className={label ? 'btn-sm' : 'btn-ghost btn-icon'}
      onClick={() => void onCopy()}
      title={label ?? t('Copy')}
      aria-label={label ?? t('Copy')}
    >
      {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
      {label && <span>{copied ? t('Copied') : label}</span>}
    </button>
  )
}

export function QuotaBar({ used, max }: { used: number; max: number }) {
  const { t } = useAdminLocale()
  const safeMax = Math.max(1, max)
  const pct = Math.min(100, Math.round((used / safeMax) * 100))
  return (
    <div className="progress-wrap">
      <div className="row-between">
        <span className="progress-label">
          <strong>{used}</strong> / {max}
        </span>
        <span className="progress-label">{pct}%</span>
      </div>
      <div className="progress-track" role="progressbar" aria-label={t('Shop quota')} aria-valuenow={used} aria-valuemin={0} aria-valuemax={max}>
        <div className="progress-fill" data-full={used >= max} style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

export function Drawer({ title, subtitle, onClose, children }: { title: string; subtitle?: string; onClose: () => void; children: ReactNode }) {
  const { t } = useAdminLocale()
  const dialog = useRef<HTMLDialogElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useEffect(() => {
    const el = dialog.current
    if (!el) return
    if (!el.open) el.showModal()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCloseRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      if (el.open) el.close()
    }
  }, [])

  return (
    <dialog
      ref={dialog}
      className="drawer"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => {
        if (event.target === dialog.current) onClose()
      }}
    >
      <div className="drawer-header">
        <div className="card-header-text">
          <h2>{title}</h2>
          {subtitle && <span className="card-desc">{subtitle}</span>}
        </div>
        <button type="button" className="btn-ghost btn-icon" aria-label={t('Close')} onClick={onClose}>
          <XIcon size={16} />
        </button>
      </div>
      <div className="drawer-body">{children}</div>
    </dialog>
  )
}

export function ConfirmDialog({
  title,
  description,
  confirmLabel,
  danger = false,
  pending = false,
  onConfirm,
  onCancel,
}: {
  title: string
  description: string
  confirmLabel: string
  danger?: boolean
  pending?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  const { t } = useAdminLocale()
  const dialog = useRef<HTMLDialogElement>(null)
  const onCancelRef = useRef(onCancel)
  onCancelRef.current = onCancel
  const pendingRef = useRef(pending)
  pendingRef.current = pending
  useEffect(() => {
    const el = dialog.current
    if (!el) return
    if (!el.open) el.showModal()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (!pendingRef.current) onCancelRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      if (el.open) el.close()
    }
  }, [])

  return (
    <dialog
      ref={dialog}
      className="modal-dialog"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault()
        if (!pending) onCancel()
      }}
    >
      <div className="modal-body">
        <h2>{title}</h2>
        <p className="muted">{description}</p>
      </div>
      <div className="modal-footer">
        <button type="button" disabled={pending} onClick={onCancel}>
          {t('Cancel')}
        </button>
        <button type="button" className={danger ? 'btn-danger' : 'primary'} disabled={pending} onClick={onConfirm}>
          {pending ? t('Loading') : confirmLabel}
        </button>
      </div>
    </dialog>
  )
}

export function Table({ headings, children }: { headings: Array<string | { label: string; align?: 'end' }>; children: ReactNode }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {headings.map((h) => {
              const label = typeof h === 'string' ? h : h.label
              const cls = typeof h === 'string' ? undefined : h.align === 'end' ? 'cell-actions' : undefined
              return (
                <th key={label} scope="col" className={cls}>
                  {label}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

export function Skeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="skeleton-stack" role="status" aria-busy="true">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton-bar" style={{ width: `${Math.max(45, 96 - i * 11)}%` }} />
      ))}
    </div>
  )
}

export function QueryResult({
  query,
  rows = 4,
  children,
}: {
  query: { isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown }
  rows?: number
  children: ReactNode
}) {
  const { t } = useAdminLocale()
  if (query.isPending) return <Skeleton rows={rows} />
  if (query.isError) {
    return (
      <div role="alert" className="alert" data-tone="error">
        <AlertCircleIcon size={16} />
        <div className="row-between" style={{ flex: 1 }}>
          <span>{errorMessage(query.error, t('Unknown error'))}</span>
          <button type="button" className="btn-sm" onClick={() => void query.refetch()}>
            <RefreshCwIcon size={13} />
            {t('Retry')}
          </button>
        </div>
      </div>
    )
  }
  return children
}

export function MutationResult({
  mutation,
  success = false,
}: {
  mutation: { error: unknown; isSuccess: boolean }
  success?: boolean
}) {
  const { t } = useAdminLocale()
  if (mutation.error) {
    return (
      <div role="alert" className="alert" data-tone="error">
        <AlertCircleIcon size={15} />
        <span>{errorMessage(mutation.error, t('Unknown error'))}</span>
      </div>
    )
  }
  return success && mutation.isSuccess ? <p className="success" role="status">{t('Saved')}</p> : null
}

const pageSize = 20

export function useList() {
  const [search, setSearch] = useState('')
  const [offset, setOffset] = useState(0)
  return {
    input: { search, offset, limit: pageSize },
    setSearch: (value: string) => {
      setSearch(value)
      setOffset(0)
    },
    setOffset,
  }
}

export function ListFilter<T extends string>({
  list,
  placeholder,
  statuses,
  status,
  onStatus,
  extra,
}: {
  list: ReturnType<typeof useList>
  placeholder?: string
  statuses?: Record<T, string>
  status?: T
  onStatus?: (status: T | undefined) => void
  extra?: ReactNode
}) {
  const { t } = useAdminLocale()
  const [draft, setDraft] = useState(list.input.search)

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const trimmed = draft.trim()
      if (trimmed !== list.input.search) list.setSearch(trimmed)
    }, 250)
    return () => window.clearTimeout(timer)
  }, [draft, list])

  const hasActiveFilter = Boolean(list.input.search || status)

  return (
    <div className="toolbar">
      <form
        className="search-box"
        onSubmit={(event) => {
          event.preventDefault()
          list.setSearch(draft.trim())
        }}
      >
        <SearchIcon size={15} className="search-icon" />
        <input
          type="search"
          name="search"
          aria-label={placeholder ?? t('Search')}
          placeholder={placeholder ?? t('Search')}
          maxLength={200}
          value={draft}
          onChange={(event) => setDraft(event.currentTarget.value)}
        />
        {draft && (
          <button
            type="button"
            className="search-clear"
            aria-label={t('Clear filters')}
            onClick={() => {
              setDraft('')
              list.setSearch('')
            }}
          >
            <XIcon size={14} />
          </button>
        )}
      </form>

      <div className="row">
        {statuses && onStatus && (
          <div className="filter-pills" role="group" aria-label={t('Status')}>
            <button
              type="button"
              className="pill"
              data-active={!status}
              onClick={() => {
                list.setOffset(0)
                onStatus(undefined)
              }}
            >
              {t('All')}
            </button>
            {(Object.keys(statuses) as T[]).map((value) => (
              <button
                key={value}
                type="button"
                className="pill"
                data-active={status === value}
                onClick={() => {
                  list.setOffset(0)
                  onStatus(value)
                }}
              >
                {t(statuses[value])}
              </button>
            ))}
          </div>
        )}
        {hasActiveFilter && onStatus && (
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={() => {
              setDraft('')
              list.setSearch('')
              onStatus(undefined)
            }}
          >
            {t('Clear filters')}
          </button>
        )}
        {extra}
      </div>
    </div>
  )
}

export function Pager({ list, total }: { list: ReturnType<typeof useList>; total: number }) {
  const { t, number } = useAdminLocale()
  const { limit, offset } = list.input
  if (total <= limit && offset === 0) return null
  return (
    <div className="pager">
      <span>
        {t('Page range', {
          first: number(Math.min(offset + 1, total)),
          last: number(Math.min(offset + limit, total)),
          total: number(total),
        })}
      </span>
      <div className="actions">
        <button type="button" className="btn-sm" disabled={!offset} onClick={() => list.setOffset(Math.max(0, offset - limit))}>
          <ChevronLeftIcon size={14} />
          {t('Previous')}
        </button>
        <button type="button" className="btn-sm" disabled={offset + limit >= total} onClick={() => list.setOffset(offset + limit)}>
          {t('Next')}
          <ChevronRightIcon size={14} />
        </button>
      </div>
    </div>
  )
}

export function Empty({ title, description, action }: { title?: string; description?: string; action?: ReactNode }) {
  const { t } = useAdminLocale()
  return (
    <div className="empty-state">
      <div className="empty-icon">
        <InboxIcon size={20} />
      </div>
      <h3>{title ?? t('No records')}</h3>
      {description && <p>{description}</p>}
      {action}
    </div>
  )
}

export function formText(form: FormData, key: string) {
  return String(form.get(key) ?? '').trim()
}

export function readRole(form: FormData) {
  const value = formText(form, 'role')
  if (value === 'owner' || value === 'admin' || value === 'member') return value
  return null
}

export function RoleSelect({
  value,
  allowRevoke = false,
  allowed = Object.keys(roles) as Array<keyof typeof roles>,
}: {
  value?: keyof typeof roles
  allowRevoke?: boolean
  allowed?: ReadonlyArray<keyof typeof roles>
}) {
  const { t } = useAdminLocale()
  return (
    <label className="field">
      <span className="field-label">{t('Role')}</span>
      <select name="role" defaultValue={value ?? allowed[0] ?? 'member'}>
        {allowed.map((role) => (
          <option key={role} value={role}>
            {t(roles[role])}
          </option>
        ))}
        {allowRevoke && <option value="">{t('Revoke access')}</option>}
      </select>
    </label>
  )
}

export function Form({
  submit,
  action,
  pending,
  children,
}: {
  submit: (data: FormData) => void
  action: string
  pending: boolean
  children: ReactNode
}) {
  const { t } = useAdminLocale()
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        if (!pending) submit(new FormData(event.currentTarget))
      }}
    >
      <fieldset className="stack" disabled={pending}>
        {children}
        <div className="actions">
          <button className="primary">{pending ? t('Loading') : t(action)}</button>
        </div>
      </fieldset>
    </form>
  )
}
