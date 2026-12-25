import { en, zhCN } from './messages'

export type Locale = 'en' | 'zh-CN'
export type Message = keyof typeof en

export function resolveLocale(saved: unknown, languages: readonly string[]): Locale {
  if (saved === 'en' || saved === 'zh-CN') return saved
  for (const value of languages) {
    const language = value.trim().toLowerCase().split('-')[0]
    if (language === 'zh') return 'zh-CN'
    if (language === 'en') return 'en'
  }
  return 'en'
}

export function headerLanguages(header: string | null): string[] {
  return (header ?? '').split(',').map((part) => {
    const [language = '', weight] = part.split(';')
    return { language, quality: weight ? Number(weight.trim().replace(/^q=/, '')) : 1 }
  }).filter(({ quality }) => quality > 0).sort((a, b) => b.quality - a.quality).map(({ language }) => language)
}

export function translate(locale: Locale, message: string, values: Record<string, string | number> = {}): string {
  const enMap = en as Record<string, string>
  const template = locale === 'zh-CN' ? zhCN[message] ?? enMap[message] ?? message : enMap[message] ?? message
  return template.replace(/\{(\w+)\}/g, (slot, key: string) => String(values[key] ?? slot))
}

export function missingMessages(): Message[] {
  return (Object.keys(en) as Message[]).filter((key) => !zhCN[key])
}
