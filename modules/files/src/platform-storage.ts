import { createHash } from 'node:crypto'
import { s3Input } from './files.contract'
import { FilesError } from './files.errors'
import { s3Provider } from './s3'

export const PLATFORM_PREFIX = 'platform-s3:'

// Operator credentials never enter the merchant API or storage_backends. Storing a location
// fingerprint with the file keeps a different bucket from being used for a historical delete.
export function platformStorage() {
  const endpoint = process.env.PLATFORM_S3_ENDPOINT?.trim()
  const bucket = process.env.PLATFORM_S3_BUCKET?.trim()
  const accessKeyId = process.env.PLATFORM_S3_ACCESS_KEY_ID?.trim()
  const secretAccessKey = process.env.PLATFORM_S3_SECRET_ACCESS_KEY?.trim()
  const publicUrl = process.env.PLATFORM_S3_PUBLIC_URL?.trim()
  if (![endpoint, bucket, accessKeyId, secretAccessKey, publicUrl].some(Boolean)) return null

  const region = process.env.PLATFORM_S3_REGION?.trim()
  const result = s3Input.safeParse({
    preset: 'other',
    endpoint, bucket, accessKeyId, publicUrl,
    region: region === '' ? 'auto' : (region ?? 'auto'),
    forcePathStyle: process.env.PLATFORM_S3_FORCE_PATH_STYLE !== 'false',
    publicAcl: false,
  })
  if (!result.success || !secretAccessKey) throw new FilesError('STORAGE_FAILED', 'Platform storage is not configured correctly')
  const config = result.data
  const location = createHash('sha256').update(config.endpoint.replace(/\/+$/, '') + '/' + config.bucket).digest('hex')
  return s3Provider(PLATFORM_PREFIX + location, config, secretAccessKey)
}
