import 'server-only'

import { S3Client, PutObjectCommand, DeleteObjectsCommand, CopyObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3'
import type { IStorageService } from './IStorageService'
import type { StorageFile, UploadOptions, ListOptions } from '@/types/storage'
import { STORAGE_CONFIG } from '@/lib/constants/storage'
import { assertStorageFileArray } from '@/lib/guards'
import { withRetry } from '@/lib/utils/retry'
import { env } from '@/lib/config/env'
import { getR2ServerEnv } from '@/lib/config/serverEnv'

/**
 * Cloudflare R2 Storage Service Implementation
 * 
 * Implements the IStorageService interface using AWS S3 SDK for Cloudflare R2.
 */
export class R2StorageService implements IStorageService {
  private client: S3Client
  private bucketName: string
  private publicUrl: string

  constructor(bucketName?: string, client?: S3Client) {
    const r2Env = getR2ServerEnv()

    this.bucketName = bucketName ?? r2Env.R2_BUCKET_NAME ?? STORAGE_CONFIG.BUCKET
    this.publicUrl = env.NEXT_PUBLIC_R2_PUBLIC_URL ?? ''

    if (!client && (!r2Env.R2_ACCOUNT_ID || !r2Env.R2_ACCESS_KEY_ID || !r2Env.R2_SECRET_ACCESS_KEY)) {
      console.warn('R2 configuration is missing some environment variables. Storage calls will fail.');
    }

    this.client = client ?? new S3Client({
      region: 'auto',
      endpoint: `https://${r2Env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: r2Env.R2_ACCESS_KEY_ID ?? '',
        secretAccessKey: r2Env.R2_SECRET_ACCESS_KEY ?? '',
      },
      // Cloudflare R2 might not strictly require path style, but often recommended
      forcePathStyle: true, 
    })
  }

  async upload(path: string, file: File | Blob, options?: UploadOptions): Promise<void> {
    const { logger } = await import('@/lib/services/Logger')
    const endTimer = logger.startTimer('r2.upload')

    try {
      // Convert File/Blob to Buffer for S3 SDK
      const buffer = Buffer.from(await file.arrayBuffer())

      const command = new PutObjectCommand({
        Bucket: this.bucketName,
        Key: path,
        Body: buffer,
        ContentType: options?.contentType ?? (file instanceof File ? file.type : 'application/octet-stream'),
        CacheControl: options?.cacheControl ?? STORAGE_CONFIG.CACHE_CONTROL,
      })

      await this.client.send(command)
    } catch (error) {
      const { ErrorHandler } = await import('@/lib/errors/errorHandler')
      throw ErrorHandler.handleStorageError(error instanceof Error ? error : new Error(String(error)), 'upload', path)
    } finally {
      endTimer()
    }
  }

  async delete(paths: string[]): Promise<void> {
    if (paths.length === 0) return

    const { logger } = await import('@/lib/services/Logger')
    const endTimer = logger.startTimer('r2.delete')
    const BATCH_SIZE = 1000

    try {
      for (let i = 0; i < paths.length; i += BATCH_SIZE) {
        const chunk = paths.slice(i, i + BATCH_SIZE)
        const command = new DeleteObjectsCommand({
          Bucket: this.bucketName,
          Delete: {
            Objects: chunk.map(path => ({ Key: path })),
            Quiet: false,
          }
        })

        const result = await this.client.send(command)
        if (result.Errors && result.Errors.length > 0) {
          const errorSummary = result.Errors
            .map(err => `${err.Key ?? 'unknown'}: ${err.Message ?? err.Code ?? 'Delete failed'}`)
            .join(', ')
          throw new Error(`R2 delete failed for ${result.Errors.length} object(s): ${errorSummary}`)
        }
      }
    } catch (error) {
      const { ErrorHandler } = await import('@/lib/errors/errorHandler')
      const contextPath = paths.length > 0 ? paths[0] : undefined
      throw ErrorHandler.handleStorageError(error instanceof Error ? error : new Error(String(error)), 'delete', contextPath)
    } finally {
      endTimer()
    }
  }

  async deleteWithPartialRetry(
    paths: string[],
    config?: Partial<import('@/lib/utils/retry').RetryConfig>
  ): Promise<import('@/lib/utils/retry').BatchOperationResult<string>> {
    if (paths.length === 0) {
      return { successes: [], failures: [] }
    }

    const { ErrorHandler } = await import('@/lib/errors/errorHandler')
    const maxAttempts = config?.maxAttempts ?? 3
    const initialDelay = config?.initialDelay ?? 1000
    const maxDelay = config?.maxDelay ?? 10000
    const backoffMultiplier = config?.backoffMultiplier ?? 2
    const retryableErrors = config?.retryableErrors ?? []
    const BATCH_SIZE = 1000

    const successes: string[] = []
    const failures: Array<{ item: string; error: string }> = []
    let pending = [...paths]

    for (let attempt = 0; attempt < maxAttempts && pending.length > 0; attempt++) {
      const nextRetry: string[] = []

      for (let i = 0; i < pending.length; i += BATCH_SIZE) {
        const chunk = pending.slice(i, i + BATCH_SIZE)
        try {
          const command = new DeleteObjectsCommand({
            Bucket: this.bucketName,
            Delete: {
              Objects: chunk.map(path => ({ Key: path })),
              Quiet: false,
            }
          })
          const result = await this.client.send(command)
          const failedMap = new Map<string, string>()
          for (const err of result.Errors ?? []) {
            if (err.Key) {
              failedMap.set(err.Key, err.Message ?? err.Code ?? 'Delete failed')
            }
          }

          for (const key of chunk) {
            const errMsg = failedMap.get(key)
            if (errMsg === undefined) {
              successes.push(key)
              continue
            }

            const storageErr = ErrorHandler.handleStorageError(new Error(errMsg), 'delete', key)
            const shouldRetry =
              retryableErrors.length > 0
                ? retryableErrors.includes(storageErr.code)
                : storageErr.isRetryable

            if (shouldRetry && attempt < maxAttempts - 1) {
              nextRetry.push(key)
            } else {
              failures.push({ item: key, error: storageErr.message })
            }
          }
        } catch (error) {
          const storageErr = ErrorHandler.handleStorageError(
            error instanceof Error ? error : new Error(String(error)),
            'delete',
            chunk[0]
          )
          const shouldRetry =
            retryableErrors.length > 0
              ? retryableErrors.includes(storageErr.code)
              : storageErr.isRetryable

          if (shouldRetry && attempt < maxAttempts - 1) {
            nextRetry.push(...chunk)
          } else {
            for (const key of chunk) {
              failures.push({ item: key, error: storageErr.message })
            }
          }
        }
      }

      pending = nextRetry

      if (pending.length > 0 && attempt < maxAttempts - 1) {
        const delay = Math.min(initialDelay * Math.pow(backoffMultiplier, attempt), maxDelay)
        await new Promise(resolve => setTimeout(resolve, delay))
      }
    }

    return { successes, failures }
  }

  async move(fromPath: string, toPath: string): Promise<void> {
    try {
      await this.copy(fromPath, toPath)
      await this.delete([fromPath])
    } catch (error) {
      const { ErrorHandler } = await import('@/lib/errors/errorHandler')
      throw ErrorHandler.handleStorageError(error instanceof Error ? error : new Error(String(error)), 'move', fromPath)
    }
  }

  async copy(fromPath: string, toPath: string): Promise<void> {
    try {
      const encodedFrom = fromPath.split('/').map(encodeURIComponent).join('/')
      const command = new CopyObjectCommand({
        Bucket: this.bucketName,
        CopySource: `/${this.bucketName}/${encodedFrom}`,
        Key: toPath,
      })

      await this.client.send(command)
    } catch (error) {
      const { ErrorHandler } = await import('@/lib/errors/errorHandler')
      throw ErrorHandler.handleStorageError(error instanceof Error ? error : new Error(String(error)), 'move', fromPath)
    }
  }

  async list(prefix: string, options?: ListOptions & { delimiter?: string }): Promise<StorageFile[]> {
    const { logger } = await import('@/lib/services/Logger')
    const endTimer = logger.startTimer('r2.list')
    const normalizedPrefix = prefix && !prefix.endsWith('/') ? `${prefix}/` : prefix

    try {
      const files: StorageFile[] = []
      let continuationToken: string | undefined
      const maxKeys = options?.limit ?? 1000

      do {
        const data = await withRetry(
          async () => {
            const command = new ListObjectsV2Command({
              Bucket: this.bucketName,
              Prefix: normalizedPrefix || undefined,
              MaxKeys: maxKeys,
              ...(options?.delimiter ? { Delimiter: options.delimiter } : {}),
              ...(continuationToken ? { ContinuationToken: continuationToken } : {}),
            })

            return await this.client.send(command)
          },
          {
            maxAttempts: 3,
            initialDelay: 1000,
            backoffMultiplier: 2
          }
        )

        for (const item of data.Contents ?? []) {
          const path = item.Key ?? ''
          const name = path.split('/').pop() ?? path
          files.push({
            name,
            id: item.ETag?.replace(/"/g, '') || path || null,
            path
          })
        }

        for (const commonPrefix of data.CommonPrefixes ?? []) {
          const dirPath = (commonPrefix.Prefix ?? '').replace(/\/$/, '')
          if (!dirPath) continue
          const name = dirPath.split('/').pop() ?? dirPath
          files.push({
            name,
            id: null,
            path: dirPath
          })
        }

        continuationToken = data.IsTruncated ? data.NextContinuationToken : undefined
      } while (continuationToken)

      return assertStorageFileArray(files)
    } catch (error) {
        const { ErrorHandler } = await import('@/lib/errors/errorHandler')
        throw ErrorHandler.handleStorageError(error instanceof Error ? error : new Error(String(error)), 'list', prefix)
    } finally {
      endTimer()
    }
  }

  getPublicUrl(path: string): string {
    const formattedUrl = this.publicUrl.endsWith('/') ? this.publicUrl : `${this.publicUrl}/`
    const formattedPath = path.startsWith('/') ? path.substring(1) : path
    return `${formattedUrl}${formattedPath}`
  }
}
