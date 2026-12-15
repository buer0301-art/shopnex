import handler, { createServerEntry } from '@tanstack/react-start/server-entry'

type StartupGlobal = typeof globalThis & { shopnexDatabaseReady?: Promise<void> }
const startupGlobal = globalThis as StartupGlobal

function prepareDatabase() {
  startupGlobal.shopnexDatabaseReady ??= import('@shopnex/db').then(({ prepareDatabase }) => prepareDatabase())
  return startupGlobal.shopnexDatabaseReady
}

export default createServerEntry({
  async fetch(request, options) {
    await prepareDatabase()
    return handler.fetch(request, options)
  },
})
