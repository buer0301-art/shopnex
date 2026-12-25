import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const file = join('built', 'tracker.js')
let version: string | undefined

export const readTrackerScript = () => readFileSync(file)

export function trackerScriptUrl() {
  if (version === undefined || import.meta.env.DEV) {
    try {
      version = createHash('sha256').update(readTrackerScript()).digest('hex').slice(0, 12)
    } catch {
      version = ''
    }
  }
  return '/shopnex/tracker.js' + (version ? '?v=' + version : '')
}
