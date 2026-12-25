import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import { fileURLToPath } from 'node:url'

const envDir = fileURLToPath(new URL('../../', import.meta.url))
export default defineConfig(({ mode }) => {
  Object.assign(process.env, loadEnv(mode, envDir, ''))
  return {
  envDir,
  server: { host: '127.0.0.1', port: 3101, strictPort: true },
  ssr: { external: ['pg', 'sharp'] },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  plugins: [tanstackStart(), react()],
  }
})
