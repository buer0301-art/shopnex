import { createFileRoute } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { client } from '@/rpc-client'
import { UserDetailDrawer } from '@/user-detail-drawer'
import { Badge, Empty, ListFilter, PageHeader, Pager, QueryResult, Status, Table, useList } from '@/ui'

export const Route = createFileRoute('/_console/users/')({ component: UsersPage })

const statuses = { active: 'Active', banned: 'Banned' } as const

export function UsersListView({
  selectedUserId,
  onSelectUser,
  onCloseUser,
}: {
  selectedUserId?: string
  onSelectUser: (id: string) => void
  onCloseUser: () => void
}) {
  const { t, date, number } = useAdminLocale()
  const list = useList()
  const [status, setStatus] = useState<keyof typeof statuses>()
  const input = { ...list.input, status }
  const query = useQuery({
    queryKey: ['platform', 'users', input],
    queryFn: () => client.platform.users.list(input),
  })

  return (
    <div className="stack">
      <PageHeader title={t('Users')} description={t('Manage platform users and access')} />

      <ListFilter
        list={list}
        placeholder={t('Search users…')}
        statuses={statuses}
        status={status}
        onStatus={setStatus}
      />

      <QueryResult query={query}>
        {query.data?.items.length ? (
          <Table
            headings={[
              t('Name'),
              t('Email'),
              t('Role'),
              t('Status'),
              t('Shops'),
              t('Created'),
              { label: t('Action'), align: 'end' },
            ]}
          >
            {query.data.items.map((user) => (
              <tr key={user.id}>
                <td>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    style={{ padding: 0, minHeight: 'auto', fontWeight: 600, color: 'var(--accent)' }}
                    onClick={() => onSelectUser(user.id)}
                  >
                    {user.name}
                  </button>
                </td>
                <td className="muted">{user.email}</td>
                <td>
                  <Badge tone={user.role === 'superadmin' ? 'accent' : 'neutral'}>
                    {user.role === 'superadmin' ? t('Platform administrator') : t('User')}
                  </Badge>
                </td>
                <td>
                  <Status value={user.banned ? 'banned' : 'active'} label={user.banned ? 'Banned' : 'Active'} />
                </td>
                <td>{number(user.shops)}</td>
                <td className="muted">{date(user.createdAt)}</td>
                <td className="cell-actions">
                  <button type="button" className="btn-sm" onClick={() => onSelectUser(user.id)}>
                    {t('View details')}
                  </button>
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty />
        )}
        <Pager list={list} total={query.data?.total ?? 0} />
      </QueryResult>

      {selectedUserId && <UserDetailDrawer userId={selectedUserId} onClose={onCloseUser} />}
    </div>
  )
}

function UsersPage() {
  const [selectedId, setSelectedId] = useState<string>()
  return (
    <UsersListView
      selectedUserId={selectedId}
      onSelectUser={setSelectedId}
      onCloseUser={() => setSelectedId(undefined)}
    />
  )
}
