import { useRouteContext } from '@tanstack/react-router'
import { isShopManager, isTenantManager } from '@/lib/admin-access'
import { useQuery } from '@tanstack/react-query'
import type { ExternalNavItem, NavItem } from '@/components/admin/nav'
import { orpc } from '@/lib/orpc'

/** Which nav items to show: not the super admin ones to everyone else, not Translations before there is a language. The sidebar and the ⌘K search both use it. */
export function useNavFilter(superAdmin: boolean) {
  const { access } = useRouteContext({ from: '/admin' })
  const languages = useQuery(orpc.admin.languages.list.queryOptions())
  const hasLanguage = !!languages.data?.languages.length
  const canManage = isShopManager(access.tenant)
  return (item: NavItem | ExternalNavItem) =>
    (item.href !== '/admin/apps' || canManage) &&
    (!item.href.startsWith('/admin/settings') || canManage) &&
    (item.href !== '/admin/settings/staff' || isTenantManager(access.tenant)) &&
    (item.href !== '/admin/settings/ai' || isTenantManager(access.tenant)) &&
    (item.href !== '/admin/settings/shops' || (access.multiTenant && isTenantManager(access.tenant))) &&
    (superAdmin || !item.superAdminOnly) && (hasLanguage || !item.needsLanguage)
}
