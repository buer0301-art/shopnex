import { FolderOpen, LogOut, RefreshCw, Store } from 'lucide-react'
import type { ExtensionAuthState, ExtensionShop, ShopCollection } from '../../shared/types'

interface ShopSelectorProps {
  auth: ExtensionAuthState
  selectedShop: ExtensionShop | null
  collections: ShopCollection[]
  selectedCollectionId: string | null
  refreshing: boolean
  onSelectShop: (shopId: string) => void
  onSelectCollection: (collectionId: string | null) => void
  onRefreshSession: () => void
  onLogout: () => void
}

export function ShopSelector({
  auth,
  selectedShop,
  collections,
  selectedCollectionId,
  refreshing,
  onSelectShop,
  onSelectCollection,
  onRefreshSession,
  onLogout,
}: ShopSelectorProps) {
  // Group shops by tenantName for multi-tenant clarity
  const tenantGroups = new Map<string, ExtensionShop[]>()
  for (const shop of auth.shops) {
    const list = tenantGroups.get(shop.tenantName) ?? []
    list.push(shop)
    tenantGroups.set(shop.tenantName, list)
  }

  return (
    <div className="border-b border-slate-200 bg-white px-3.5 py-2.5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-xs font-semibold text-slate-800">{auth.user.name || auth.user.email}</div>
          <div className="truncate text-[11px] text-slate-400">
            {selectedShop ? `租户：${selectedShop.tenantName}` : auth.instanceUrl}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onRefreshSession}
            disabled={refreshing}
            title="刷新租户与店铺列表"
            className="cursor-pointer rounded-md p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={onLogout}
            title="退出登录"
            className="cursor-pointer rounded-md p-1.5 text-slate-500 transition hover:bg-red-50 hover:text-red-600"
          >
            <LogOut className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {auth.shops.length === 0 ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-xs text-amber-800">
          当前租户账号下暂无可用店铺，请先在后台创建店铺或联系租户管理员授权。
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Store className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-blue-600" />
              <select
                value={selectedShop?.id ?? ''}
                onChange={(e) => onSelectShop(e.target.value)}
                aria-label="选择要发布到的目标店铺"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pr-7 pl-8 text-xs font-medium text-slate-900 outline-none focus:border-blue-500 focus:bg-white"
              >
                {tenantGroups.size > 1
                  ? [...tenantGroups.entries()].map(([tenantName, groupShops]) => (
                      <optgroup key={tenantName} label={`租户：${tenantName}`}>
                        {groupShops.map((shop) => (
                          <option key={shop.id} value={shop.id}>
                            {shop.name} ({shop.currency}){shop.status === 'paused' ? ' [已暂停]' : ''}
                          </option>
                        ))}
                      </optgroup>
                    ))
                  : auth.shops.map((shop) => (
                      <option key={shop.id} value={shop.id}>
                        {shop.name} ({shop.currency}){shop.status === 'paused' ? ' [已暂停]' : ''}
                      </option>
                    ))}
              </select>
            </div>

            {selectedShop ? (
              <span className="shrink-0 rounded-md bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-700">
                {selectedShop.currency}
              </span>
            ) : null}
          </div>

          <div className="relative">
            <FolderOpen className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-400" />
            <select
              value={selectedCollectionId ?? ''}
              onChange={(e) => onSelectCollection(e.target.value || null)}
              aria-label="选择目标店铺的商品集合"
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pr-6 pl-8 text-xs text-slate-700 outline-none focus:border-blue-500 focus:bg-white"
            >
              <option value="">自动发布至默认目录（不指定特定集合）</option>
              {collections.map((col) => (
                <option key={col.id} value={col.id}>
                  归入集合：{col.title} ({col.productCount})
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
    </div>
  )
}
