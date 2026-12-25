// Embedded PGlite must be opened once. Two Vite servers share the same DB instance in this
// process, including the startup migrations. Keep the admin working directory for local files.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../apps/', import.meta.url))
const require = createRequire(join(root, 'admin-ui/package.json'))
const { createServer } = await import(pathToFileURL(require.resolve('vite')))
const servers = []
const adminPort = Number(new URL(process.env.APP_URL || 'http://localhost:3100').port || 3100)
const platformPort = Number(new URL(process.env.PLATFORM_URL || 'http://localhost:3101').port || 3101)
for (const [name, port, path] of [['admin-ui', adminPort, '/api/v1/health'], ['platform-ui', platformPort, '/login']]) {
  const project = join(root, name)
  const server = await createServer({
    root: project,
    configFile: join(project, 'vite.config.ts'),
    server: { port, strictPort: true, host: 'localhost' },
  })
  await server.listen()
  servers.push(server)
  // Ensure the first server has initialized the shared connection before loading the other.
  const res = await fetch(`http://localhost:${port}${path}`)
  await res.body?.cancel()
  if (!res.ok) throw new Error(`${name} failed to start (HTTP ${res.status})`)
  server.printUrls()
}
async function close() {
  await Promise.all(servers.map((server) => server.close()))
  process.exit(0)
}
process.once('SIGINT', close)
process.once('SIGTERM', close)
