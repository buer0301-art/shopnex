#!/usr/bin/env node
// One command for local development with both consoles and one storefront template.
//
//   pnpm dev                                     admin (:3000) + platform (:3001) + the storefront (:4321, templates/storefront)
//   STOREFRONT=<folder> pnpm dev                 pick another template (folder name in templates/)
//   STOREFRONT=none pnpm dev                     both consoles only
//   STOREFRONT_PORT=4400 pnpm dev                template port
//   STRIPE=none pnpm dev                         skip a bundled app (apps/<name> runs when .env sets <NAME>_APP_URL)
//
// The template gets COMMERCE_PROVIDER=shopnex and SHOPNEX_URL automatically (unless already set).
// Ctrl+C or any child exiting stops all processes.
import { parseEnv } from 'node:util'
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_TEMPLATE = 'storefront'
const envPath = join(root, '.env')
const envFile = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {}
const envFileValue = (name) => process.env[name] ?? envFile[name]
const APP_URL = envFileValue('APP_URL') || 'http://localhost:3000'
const PLATFORM_URL = envFileValue('PLATFORM_URL') || 'http://localhost:3001'

const template = process.env.STOREFRONT ?? DEFAULT_TEMPLATE
const templatePort = process.env.STOREFRONT_PORT ?? '4321'
const templateDir = join(root, 'templates', template)

const color = (code, s) => (process.stdout.isTTY ? `\x1b[${code}m${s}\x1b[0m` : s)
const fail = (message) => {
  console.error(color(31, `✖ ${message}`))
  process.exit(1)
}

// ── checks before starting anything ──────────────────────────────────────────
if (template !== 'none') {
  if (!existsSync(join(templateDir, 'package.json'))) {
    const available = readdirSync(join(root, 'templates')).filter((d) =>
      existsSync(join(root, 'templates', d, 'package.json')),
    )
    fail(`Unknown template "${template}". Available: ${available.join(', ') || '(none)'} — or STOREFRONT=none`)
  }
  const required = requiredNode(templateDir)
  if (required && !satisfies(process.versions.node, required)) {
    fail(
      `Template "${template}" needs Node ${required}, you have ${process.versions.node}.\n` +
        `  Use Node 24 or run STOREFRONT=none pnpm dev for both consoles only`,
    )
  }
}

// ── processes ────────────────────────────────────────────────────────────────
const children = []
let stopping = false

function run(name, code, args, options = {}) {
  // detached → own process group, so stopping kills the whole tree (pnpm → next/astro → workers)
  const child = spawn('pnpm', args, { cwd: root, detached: true, stdio: ['ignore', 'pipe', 'pipe'], ...options })
  const prefix = color(code, `[${name}]`.padEnd(12))
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on('line', (line) => console.log(`${prefix} ${line}`))
  }
  child.on('exit', (exitCode, signal) => {
    if (!stopping) {
      console.log(`${prefix} exited (${signal ?? exitCode}) — stopping everything`)
      stop(exitCode ?? 1)
    }
  })
  children.push(child)
}

function stop(exitCode = 0) {
  if (stopping) return
  stopping = true
  for (const child of children) {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      // already gone
    }
  }
  setTimeout(() => process.exit(exitCode), 1500).unref()
}

process.on('SIGINT', () => stop(0))
process.on('SIGTERM', () => stop(0))
process.on('SIGHUP', () => stop(0))

// The admin falls back to this when no Storefront URL is saved in Settings (zero setup)
const storefrontUrl =
  envFileValue('STOREFRONT_URL') || (template !== 'none' ? `http://localhost:${templatePort}` : undefined)
const backendEnv = { ...envFile, ...process.env, APP_URL, PLATFORM_URL, STOREFRONT_URL: storefrontUrl }
if (backendEnv.DATABASE_URL?.startsWith('pglite:') || backendEnv.SHOPNEX_AUTO_MIGRATE === 'true') {
  run('consoles', 36, ['--dir', 'apps/admin-ui', 'exec', 'node', '../../scripts/dev-backends.mjs'], { env: backendEnv })
} else {
  run('admin', 36, ['--filter', '@shopnex/admin-ui', 'dev', '--strictPort'], { env: backendEnv })
  run('platform', 33, ['--filter', '@shopnex/platform-ui', 'dev'], { env: backendEnv })
}

// Bundled apps (apps/<name> on @shopnex/app, e.g. apps/stripe): each runs when .env sets <NAME>_APP_URL
const bundledApps = listBundledApps().filter((app) => process.env[app.envName] !== 'none')
for (const app of bundledApps) run(app.name, 34, ['--dir', app.dir, 'dev'])

if (template !== 'none') {
  // Keep Astro in this process group. Its automatic background mode exits the parent
  // command and would shut down both consoles while leaving a detached storefront.
  const foreground = template === DEFAULT_TEMPLATE ? ['--ignore-lock'] : []
  run('storefront', 35, ['--dir', templateDir, 'dev', '--port', templatePort, ...foreground], {
    env: {
      ...process.env,
      APP_URL,
      TENANCY_MODE: envFileValue('TENANCY_MODE') || 'single',
      COMMERCE_PROVIDER: process.env.COMMERCE_PROVIDER ?? 'shopnex',
      SHOPNEX_URL: envFileValue('SHOPNEX_URL') || APP_URL,
    },
  })
}

console.log(
  color(1, '\nShopNex dev') +
    `\n  admin + API + checkout  ${APP_URL}/admin\n  platform                ${PLATFORM_URL}` +
    (template !== 'none' ? `\n  storefront (${template})  http://localhost:${templatePort}` : '') +
    bundledApps.map((app) => `\n  ${`${app.name} app`.padEnd(24)} ${app.url}`).join('') +
    '\n',
)

// ── helpers ──────────────────────────────────────────────────────────────────
// Folders in apps/ built on @shopnex/app whose <NAME>_APP_URL is set (same env registerBundledApps reads)
function listBundledApps() {
  const appsDir = join(root, 'apps')
  return readdirSync(appsDir).flatMap((name) => {
    const file = join(appsDir, name, 'package.json')
    if (!existsSync(file)) return []
    const pkg = JSON.parse(readFileSync(file, 'utf8'))
    if (!pkg.dependencies?.['@shopnex/app']) return []
    const envName = name.toUpperCase().replace(/-/g, '_')
    const url = envFileValue(`${envName}_APP_URL`)
    return url ? [{ name, envName, dir: join(appsDir, name), url }] : []
  })
}

// Node requirement from the template's own engines, else from its framework (e.g. astro)
function requiredNode(dir) {
  const read = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null)
  const pkg = read(join(dir, 'package.json'))
  if (pkg?.engines?.node) return pkg.engines.node
  for (const dep of Object.keys(pkg?.dependencies ?? {})) {
    const engines = read(join(dir, 'node_modules', dep, 'package.json'))?.engines?.node
    if (engines && dep === 'astro') return engines
  }
  return null
}

// Supports the common ">=x.y.z" form; anything else is not checked
function satisfies(version, range) {
  const match = /^>=\s*(\d+)\.(\d+)\.(\d+)$/.exec(range.trim())
  if (!match) return true
  const want = match.slice(1).map(Number)
  const have = version.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if (have[i] !== want[i]) return have[i] > want[i]
  }
  return true
}
