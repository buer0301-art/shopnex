import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build as esbuild, context as esbuildContext } from 'esbuild'
import { build as viteBuild } from 'vite'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = resolve(ROOT, 'dist')
const watchMode = process.argv.includes('--watch')

function writeManifestAndIcons() {
  const iconsDir = resolve(DIST, 'icons')
  const sourceIconsDir = resolve(ROOT, 'assets/icons')
  mkdirSync(iconsDir, { recursive: true })
  for (const size of [16, 32, 48, 128]) {
    copyFileSync(resolve(sourceIconsDir, `icon-${size}.png`), resolve(iconsDir, `icon-${size}.png`))
  }

  const manifest = {
    manifest_version: 3,
    name: 'ShopZero 商品采集助手',
    short_name: 'ShopZero 采集',
    version: '0.1.0',
    description: '一键采集独立站、Shopify、1688、AliExpress 商品数据，支持租户登录并批量或单品发布到指定 ShopZero 店铺。',
    icons: {
      16: 'icons/icon-16.png',
      32: 'icons/icon-32.png',
      48: 'icons/icon-48.png',
      128: 'icons/icon-128.png',
    },
    action: {
      default_title: '打开 ShopZero 商品采集工作台',
      default_icon: {
        16: 'icons/icon-16.png',
        32: 'icons/icon-32.png',
      },
    },
    side_panel: {
      default_path: 'sidepanel/index.html',
    },
    permissions: ['storage', 'sidePanel', 'tabs', 'scripting', 'declarativeNetRequest'],
    host_permissions: ['http://*/*', 'https://*/*'],
    background: {
      service_worker: 'background.js',
      type: 'module',
    },
    content_scripts: [
      {
        matches: ['http://*/*', 'https://*/*'],
        js: ['content.js'],
        run_at: 'document_idle',
      },
    ],
    web_accessible_resources: [
      {
        resources: ['page-bridge.js'],
        matches: ['http://*/*', 'https://*/*'],
      },
    ],
  }

  writeFileSync(resolve(DIST, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
}

const scriptBundles = [
  {
    entryPoints: [resolve(ROOT, 'src/background/index.ts')],
    outfile: resolve(DIST, 'background.js'),
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    bundle: true,
  },
  {
    entryPoints: [resolve(ROOT, 'src/content/index.ts')],
    outfile: resolve(DIST, 'content.js'),
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    bundle: true,
  },
  {
    entryPoints: [resolve(ROOT, 'src/content/page-bridge.ts')],
    outfile: resolve(DIST, 'page-bridge.js'),
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    bundle: true,
  },
]

async function run() {
  rmSync(DIST, { recursive: true, force: true })
  mkdirSync(DIST, { recursive: true })

  await viteBuild({ configFile: resolve(ROOT, 'vite.config.ts') })
  writeManifestAndIcons()

  if (watchMode) {
    for (const cfg of scriptBundles) {
      const ctx = await esbuildContext(cfg)
      await ctx.watch()
    }
    console.log('[collector-extension] watching scripts in dist/...')
  } else {
    await Promise.all(scriptBundles.map((cfg) => esbuild(cfg)))
    console.log('[collector-extension] built extension into dist/')
  }
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
