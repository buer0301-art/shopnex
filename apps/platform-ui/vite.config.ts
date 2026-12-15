import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import { fileURLToPath } from 'node:url'

const envDir = fileURLToPath(new URL('../../', import.meta.url))
export default defineConfig(({ mode }) => {
  Object.assign(process.env, loadEnv(mode, envDir, ''))
  return {
  envDir,
  server: { port: 3001, strictPort: true },
  ssr: { external: ['pg'] },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  plugins: [tanstackStart(), react()],
  }
})
