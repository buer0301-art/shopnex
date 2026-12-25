import { AlertCircle, Globe, Loader2, Lock, Mail } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { sendRuntimeMessage } from '../../shared/messages'
import type { ExtensionAuthState } from '../../shared/types'

interface LoginViewProps {
  defaultInstanceUrl?: string
  onLoggedIn: (state: ExtensionAuthState) => void
}

export function LoginView({ defaultInstanceUrl, onLoggedIn }: LoginViewProps) {
  const [instanceUrl, setInstanceUrl] = useState(defaultInstanceUrl || 'http://localhost:3000')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setLoading(true)
    try {
      const res = await sendRuntimeMessage<ExtensionAuthState>({
        type: 'AUTH_LOGIN',
        instanceUrl,
        email,
        password,
      })
      if (!res.ok) {
        setError(res.error)
        return
      }
      onLoggedIn(res.data)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="flex min-h-screen flex-col justify-center px-5 py-8">
      <div className="mx-auto w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#111111] shadow-md">
            <svg viewBox="0 0 120 120" fill="none" className="h-8 w-8" aria-hidden="true">
              <g strokeWidth="12" strokeLinecap="butt" strokeLinejoin="round">
                <path d="M 102 39 V 34 A 20 20 0 0 0 82 14 H 38 A 20 20 0 0 0 18 34 V 36 A 18 18 0 0 0 36 54 H 44" stroke="#FAFAFA" />
                <path d="M 18 81 V 86 A 20 20 0 0 0 38 106 H 82 A 20 20 0 0 0 102 86 V 84 A 18 18 0 0 0 84 66 H 76" stroke="#FAFAFA" />
                <rect x="44" y="36" width="32" height="48" rx="10" stroke="#F97316" />
                <line x1="46" y1="74" x2="74" y2="46" stroke="#F97316" strokeWidth="11" />
              </g>
            </svg>
          </div>
          <h1 className="text-lg font-bold text-slate-900">ShopZero 商品采集助手</h1>
          <p className="mt-1 text-xs text-slate-500">
            登录您的租户账号，一键采集独立站、Shopify、1688 与速卖通商品并发布到指定店铺
          </p>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-700">ShopZero 后台地址</label>
            <div className="relative">
              <Globe className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
              <input
                type="text"
                required
                value={instanceUrl}
                onChange={(e) => setInstanceUrl(e.target.value)}
                placeholder="https://admin.yourshop.com 或 http://localhost:3000"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pr-3 pl-9 text-xs text-slate-900 transition outline-none focus:border-blue-500 focus:bg-white focus:ring-2 focus:ring-blue-500/15"
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-700">租户账号邮箱</label>
            <div className="relative">
              <Mail className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="merchant@example.com"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pr-3 pl-9 text-xs text-slate-900 transition outline-none focus:border-blue-500 focus:bg-white focus:ring-2 focus:ring-blue-500/15"
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-700">登录密码</label>
            <div className="relative">
              <Lock className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
              <input
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="输入登录密码"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pr-3 pl-9 text-xs text-slate-900 transition outline-none focus:border-blue-500 focus:bg-white focus:ring-2 focus:ring-blue-500/15"
              />
            </div>
          </div>

          {error ? (
            <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          ) : null}

          <button
            type="submit"
            disabled={loading}
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            <span>{loading ? '正在验证租户身份...' : '登录租户工作台'}</span>
          </button>
        </form>

        <p className="mt-4 text-center text-[11px] text-slate-400">
          插件使用独立安全令牌与 <code className="rounded bg-slate-100 px-1 text-slate-600">X-Shop-Id</code> 通道，不会影响您网页后台正在操作的店铺会话。
        </p>
      </div>
    </div>
  )
}
