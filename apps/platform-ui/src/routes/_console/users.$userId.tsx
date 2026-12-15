import { createFileRoute } from '@tanstack/react-router'
import { UsersListView } from './users.index'

export const Route = createFileRoute('/_console/users/$userId')({ component: UserRoute })

function UserRoute() {
  const { userId } = Route.useParams()
  const navigate = Route.useNavigate()
  return (
    <UsersListView
      selectedUserId={userId}
      onSelectUser={(nextId) => void navigate({ to: '/users/$userId', params: { userId: nextId } })}
      onCloseUser={() => void navigate({ to: '/users' })}
    />
  )
}
