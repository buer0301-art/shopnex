// pnpm --filter @shopnex/tenancy assign-default-owner --actor-user-id <superadmin> --owner-user-id <owner>
import { parseArgs } from 'node:util'
import { assignDefaultTenantOwner } from '../src/tenants'

const { values } = parseArgs({
  options: {
    'actor-user-id': { type: 'string' },
    'owner-user-id': { type: 'string' },
  },
})

if (!values['actor-user-id'] || !values['owner-user-id']) {
  console.error('Provide --actor-user-id <superadmin> and --owner-user-id <owner>')
  process.exit(1)
}

try {
  await assignDefaultTenantOwner(values['actor-user-id'], values['owner-user-id'])
  console.log('Default tenant owner assigned. Existing shop grants are preserved.')
  process.exit(0)
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Could not assign default tenant owner')
  process.exit(1)
}
