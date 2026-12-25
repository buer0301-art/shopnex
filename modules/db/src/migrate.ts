// Applies pending SQL migrations while holding a cluster-wide PostgreSQL session advisory lock,
// preventing concurrent DDL race conditions when multiple container replicas start simultaneously.
import { fileURLToPath } from 'node:url'
import { config } from 'dotenv'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { Client } from 'pg'

config({ path: fileURLToPath(new URL('../../../.env', import.meta.url)) })

const { MIGRATION_LOCK_KEY, isEmbeddedDatabase, migrationsFolder, prepareDatabase } = await import('./index')
const { log } = await import('./log')

if (isEmbeddedDatabase) {
  await prepareDatabase()
} else {
  const url = process.env.DATABASE_URL
  if (!url) {
    throw new Error('DATABASE_URL is not set')
  }
  const client = new Client({ connectionString: url })
  await client.connect()
  try {
    await client.query('select pg_advisory_lock($1)', [MIGRATION_LOCK_KEY])
    try {
      await migrate(drizzle({ client }), { migrationsFolder: migrationsFolder() })
      log.info('migrations complete')
    } finally {
      await client.query('select pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]).catch(() => {})
    }
  } finally {
    await client.end()
  }
}
