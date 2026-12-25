import { Children, cloneElement, createContext, isValidElement, useContext, type ReactNode } from 'react'
import { translate, type Locale, type Message } from './index'

const LocaleContext = createContext<Locale>('en')

export function LocaleProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>
}

export function useAdminLocale() {
  const locale = useContext(LocaleContext)
  return {
    locale,
    t: (message: string, values?: Record<string, string | number>) => translate(locale, message, values),
    number: (value: number) => new Intl.NumberFormat(locale).format(value),
    date: (value: Date | string) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(value)),
  }
}

function localizeText(locale: Locale, text: string): string {
  const trimmed = text.trim()
  if (!trimmed) return text
  const translated = translate(locale, trimmed)
  if (translated === trimmed) return text
  const start = text.indexOf(trimmed)
  return `${text.slice(0, start)}${translated}${text.slice(start + trimmed.length)}`
}

function localizeNode(node: ReactNode, locale: Locale): ReactNode {
  if (typeof node === 'string') return localizeText(locale, node)
  if (Array.isArray(node)) return Children.map(node, (child) => localizeNode(child, locale))
  if (isValidElement<{ children?: ReactNode }>(node) && node.props.children !== undefined) {
    return cloneElement(node, { children: localizeNode(node.props.children, locale) })
  }
  return node
}

/** Translates known static interface text while leaving dynamic shop content untouched. */
export function LocalizedContent({ children }: { children: ReactNode }) {
  const { locale } = useAdminLocale()
  return localizeNode(children, locale)
}

export function LanguageSelect({ onChange, disabled }: { onChange: (locale: Locale) => void; disabled?: boolean }) {
  const { locale, t } = useAdminLocale()
  return (
    <select
      key={locale}
      aria-label={t('Language')}
      autoComplete="off"
      value={locale}
      disabled={disabled}
      style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
      onChange={(event) => {
        onChange(event.currentTarget.value === 'zh-CN' ? 'zh-CN' : 'en')
      }}
    >
      <option value="en" lang="en">English</option>
      <option value="zh-CN" lang="zh-CN">简体中文</option>
    </select>
  )
}
