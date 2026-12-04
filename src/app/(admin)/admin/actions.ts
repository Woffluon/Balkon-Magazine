'use server'

import { revalidatePath, updateTag } from 'next/cache'
import { unstable_rethrow } from 'next/navigation'
import type { SupabaseClient } from '@supabase/supabase-js'
import { parseFormDataWithZod } from '@/lib/validators/formDataParser'
import {
  MagazineFormSchema,
  DeleteMagazineSchema,
  RenameMagazineSchema,
} from '@/lib/validators/formDataSchemas'
import { MagazineService } from '@/lib/services/MagazineService'
import { StorageFactory } from '@/lib/services/storage/StorageFactory'
import { STORAGE_PATHS } from '@/lib/constants/storage'
import { IMAGE_CONFIG, UPLOAD_LIMITS } from '@/lib/constants/upload'
import { rateLimiter } from '@/lib/services/rateLimiting'
import { verifyCSRFOrigin, requireAdmin } from '@/lib/services/authorization'
import { APP_CONFIG } from '@/lib/config/app-config'
import { ValidationError } from '@/lib/errors/AppError'
import { ErrorHandler, type Result } from '@/lib/errors/errorHandler'

/**
 * Validates authentication and rate limiting for magazine record addition
 */
async function validateAddMagazineRequest(formData: FormData) {
  const { logger } = await import('@/lib/services/Logger')

  const authContext = await requireAdmin()
  const userId = authContext.userId

  logger.info('Add magazine record request received', {
    operation: 'addMagazineRecord',
    userId,
  })

  await verifyCSRFOrigin()

  if (!rateLimiter.checkAndConsumeUpload(userId)) {
    const resetTime = rateLimiter.getUploadResetTime(userId)
    const { millisecondsPerMinute } = APP_CONFIG.system.time
    const defaultWaitMinutes = 60
    const minutesRemaining = resetTime ? Math.ceil(resetTime / millisecondsPerMinute) : defaultWaitMinutes

    throw new ValidationError(
      `Upload limit exceeded. Maximum 10 uploads per hour. Please try again in ${minutesRemaining} minutes.`,
      'rate_limit',
      'upload_limit',
      `Yükleme limiti aşıldı. Lütfen ${minutesRemaining} dakika sonra tekrar deneyin.`
    )
  }

  const data = parseFormDataWithZod(formData, MagazineFormSchema)

  logger.info('Validated add magazine request', {
    operation: 'addMagazineRecord',
    issueNumber: data.issue_number,
    title: data.title,
    userId,
  })

  return { authContext, data }
}

/**
 * Performs the magazine creation operation
 */
async function performMagazineCreation(
  data: unknown,
  userId: string,
  supabase: SupabaseClient
) {
  const { logger } = await import('@/lib/services/Logger')

  const magazineService = new MagazineService(supabase)
  await magazineService.createMagazine(data)

  logger.info('Magazine record added successfully', {
    operation: 'addMagazineRecord',
    issueNumber: (data as { issue_number?: unknown })?.issue_number,
    userId,
  })
}

/**
 * Revalidates cache and paths after magazine creation
 */
function revalidateAfterCreation(issueNumber: number) {
  updateTag('magazines')
  revalidatePath('/admin')
  revalidatePath('/')
  revalidatePath(`/dergi/${issueNumber}`)
}

/**
 * Adds a magazine record in the database
 */
export async function addMagazineRecord(formData: FormData): Promise<Result<void>> {
  const { logger } = await import('@/lib/services/Logger')

  try {
    const { authContext, data } = await validateAddMagazineRequest(formData)
    await performMagazineCreation(data, authContext.userId, authContext.supabase)
    revalidateAfterCreation(data.issue_number)

    return ErrorHandler.success(undefined)
  } catch (error) {
    unstable_rethrow(error)
    logger.error('Failed to add magazine record', {
      operation: 'addMagazineRecord',
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    })

    const appError = ErrorHandler.handleUnknownError(error)
    return ErrorHandler.failure(appError)
  }
}

/**
 * Validates and authenticates delete magazine request
 */
async function validateDeleteMagazineRequest(formData: FormData) {
  const { logger } = await import('@/lib/services/Logger')

  const authContext = await requireAdmin()

  logger.info('Delete magazine request received', {
    operation: 'deleteMagazine',
    userId: authContext.userId,
  })

  await verifyCSRFOrigin()

  const data = parseFormDataWithZod(formData, DeleteMagazineSchema)

  logger.info('Validated delete magazine request', {
    operation: 'deleteMagazine',
    magazineId: data.id,
    issueNumber: data.issue_number,
    version: data.version,
    userId: authContext.userId,
  })

  return { authContext, data }
}

/**
 * Performs the magazine deletion operation
 */
async function performMagazineDeletion(
  data: { id: string; issue_number: number; version?: number },
  userId: string,
  supabase: SupabaseClient
) {
  const { logger } = await import('@/lib/services/Logger')

  const magazineService = new MagazineService(supabase)
  await magazineService.deleteMagazine(data)

  logger.info('Magazine deleted successfully', {
    operation: 'deleteMagazine',
    magazineId: data.id,
    issueNumber: data.issue_number,
    userId,
  })
}

/**
 * Revalidates cache and paths after magazine deletion
 */
function revalidateAfterDeletion(issueNumber: number) {
  updateTag('magazines')
  revalidatePath('/admin')
  revalidatePath('/')
  revalidatePath(`/dergi/${issueNumber}`)
}

/**
 * Deletes a magazine and all its associated storage files
 */
export async function deleteMagazine(formData: FormData): Promise<Result<void>> {
  const { logger } = await import('@/lib/services/Logger')

  try {
    const { authContext, data } = await validateDeleteMagazineRequest(formData)
    await performMagazineDeletion(data, authContext.userId, authContext.supabase)
    revalidateAfterDeletion(data.issue_number)

    return ErrorHandler.success(undefined)
  } catch (error) {
    unstable_rethrow(error)
    logger.error('Failed to delete magazine', {
      operation: 'deleteMagazine',
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    })

    const appError = ErrorHandler.handleUnknownError(error)
    return ErrorHandler.failure(appError)
  }
}

/**
 * Validates and authenticates rename magazine request
 */
async function validateRenameMagazineRequest(formData: FormData) {
  const { logger } = await import('@/lib/services/Logger')

  const authContext = await requireAdmin()

  logger.info('Rename magazine request received', {
    operation: 'renameMagazine',
    userId: authContext.userId,
  })

  await verifyCSRFOrigin()

  const data = parseFormDataWithZod(formData, RenameMagazineSchema)

  logger.info('Validated rename magazine request', {
    operation: 'renameMagazine',
    magazineId: data.id,
    oldIssue: data.old_issue,
    newIssue: data.new_issue,
    newTitle: data.new_title,
    version: data.version,
    userId: authContext.userId,
  })

  return { authContext, data }
}

/**
 * Performs the magazine rename operation
 */
async function performMagazineRename(
  data: { id: string; old_issue: number; new_issue: number; new_title?: string; version: number },
  userId: string,
  supabase: SupabaseClient
) {
  const { logger } = await import('@/lib/services/Logger')

  const magazineService = new MagazineService(supabase)
  await magazineService.renameMagazine(data)

  logger.info('Magazine renamed successfully', {
    operation: 'renameMagazine',
    magazineId: data.id,
    oldIssue: data.old_issue,
    newIssue: data.new_issue,
    userId,
  })
}

/**
 * Revalidates cache and paths after magazine rename
 */
function revalidateAfterRename(oldIssue: number, newIssue: number) {
  updateTag('magazines')
  revalidatePath('/admin')
  revalidatePath('/')
  revalidatePath(`/dergi/${oldIssue}`)
  revalidatePath(`/dergi/${newIssue}`)
}

/**
 * Renames a magazine by updating issue number and/or title
 * Moves all associated storage files to new paths
 */
export async function renameMagazine(formData: FormData): Promise<Result<void>> {
  const { logger } = await import('@/lib/services/Logger')

  try {
    const { authContext, data } = await validateRenameMagazineRequest(formData)
    await performMagazineRename(data, authContext.userId, authContext.supabase)
    revalidateAfterRename(data.old_issue, data.new_issue)

    return ErrorHandler.success(undefined)
  } catch (error) {
    unstable_rethrow(error)
    logger.error('Failed to rename magazine', {
      operation: 'renameMagazine',
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    })

    const appError = ErrorHandler.handleUnknownError(error)
    return ErrorHandler.failure(appError)
  }
}

/**
 * Prepares log data and path for upload
 */
async function prepareLogData(issue: string, content: string) {
  const { logger } = await import('@/lib/services/Logger')

  const decimalBase = 10
  const issueNumber = parseInt(issue, decimalBase)
  if (!Number.isInteger(issueNumber) || issueNumber <= 0) {
    throw new ValidationError(
      'Invalid issue number',
      'issue',
      'positive_integer',
      'Sayı numarası geçerli bir pozitif tam sayı olmalıdır.'
    )
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  const path = STORAGE_PATHS.getLogsPath(issueNumber, timestamp)

  logger.debug('Preparing upload log', {
    operation: 'saveUploadLog',
    issueNumber,
    path,
  })

  return { path, issueNumber, contentLength: content.length }
}

/**
 * Captures upload logs server-side
 */
export async function saveUploadLog(issue: string, content: string): Promise<Result<string>> {
  const { logger } = await import('@/lib/services/Logger')

  try {
    await requireAdmin()
    await verifyCSRFOrigin()
    const { path, issueNumber, contentLength } = await prepareLogData(issue, content)
    logger.info('Upload log captured server-side', {
      operation: 'saveUploadLog',
      issueNumber,
      path,
      contentLength,
    })

    return ErrorHandler.success(path)
  } catch (error) {
    unstable_rethrow(error)
    logger.error('Failed to save upload log', {
      operation: 'saveUploadLog',
      issue,
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    })

    const appError = ErrorHandler.handleUnknownError(error)
    return ErrorHandler.failure(appError)
  }
}

/**
 * Revalidates a specific magazine page by issue number
 */
export async function revalidateMagazinePage(
  issueNumber: number
): Promise<Result<{ revalidated: string[] }>> {
  const { logger } = await import('@/lib/services/Logger')

  try {
    await requireAdmin()
    await verifyCSRFOrigin()

    if (!Number.isInteger(issueNumber) || issueNumber <= 0) {
      throw new ValidationError(
        'Invalid issue number for revalidation',
        'issueNumber',
        'positive_integer',
        'Geçersiz sayı numarası.'
      )
    }

    revalidatePath(`/dergi/${issueNumber}`)
    revalidatePath('/')

    return ErrorHandler.success({ revalidated: [`/dergi/${issueNumber}`, '/'] })
  } catch (error) {
    unstable_rethrow(error)
    logger.error('Failed to revalidate magazine page', {
      operation: 'revalidateMagazinePage',
      issueNumber,
      error: error instanceof Error ? error.message : String(error),
    })

    const appError = ErrorHandler.handleUnknownError(error)
    return ErrorHandler.failure(appError)
  }
}

/**
 * Revalidates the magazines cache tag
 */
export async function revalidateMagazines(): Promise<Result<{ revalidated: string }>> {
  const { logger } = await import('@/lib/services/Logger')

  try {
    await requireAdmin()
    await verifyCSRFOrigin()

    updateTag('magazines')
    revalidatePath('/')

    return ErrorHandler.success({ revalidated: 'magazines tag' })
  } catch (error) {
    unstable_rethrow(error)
    logger.error('Failed to revalidate magazines', {
      operation: 'revalidateMagazines',
      error: error instanceof Error ? error.message : String(error),
    })

    const appError = ErrorHandler.handleUnknownError(error)
    return ErrorHandler.failure(appError)
  }
}

/**
 * Validates authentication, rate limiting, file content, and issue uniqueness for file upload
 */
async function validateFileUploadRequest(
  path: string,
  fileData: ArrayBuffer,
  contentType: string
) {
  const { logger } = await import('@/lib/services/Logger')

  const authContext = await requireAdmin()
  await verifyCSRFOrigin()

  if (!rateLimiter.checkAndConsumeFileUpload(authContext.userId)) {
    const resetTime = rateLimiter.getFileUploadResetTime(authContext.userId)
    const { millisecondsPerMinute } = APP_CONFIG.system.time
    const minutesRemaining = resetTime ? Math.ceil(resetTime / millisecondsPerMinute) : 60

    throw new ValidationError(
      `File upload limit exceeded. Please try again in ${minutesRemaining} minutes.`,
      'rate_limit',
      'file_upload_limit',
      `Dosya yükleme limiti aşıldı. Lütfen ${minutesRemaining} dakika sonra tekrar deneyin.`
    )
  }

  if (fileData.byteLength <= 0 || fileData.byteLength > UPLOAD_LIMITS.MAX_BODY_SIZE) {
    throw new ValidationError(
      'Invalid upload size',
      'fileSize',
      'max',
      `Dosya boyutu 1 byte ile ${UPLOAD_LIMITS.MAX_BODY_SIZE_MB} MB arasında olmalıdır.`
    )
  }

  validateMagazineImagePath(path)

  if (contentType !== IMAGE_CONFIG.FORMAT) {
    throw new ValidationError(
      'Invalid upload MIME type',
      'contentType',
      'mime',
      'Yalnızca WebP görseller yüklenebilir.'
    )
  }

  if (!hasWebPMagicBytes(fileData)) {
    throw new ValidationError(
      'Invalid WebP signature',
      'fileData',
      'magic_bytes',
      'Dosya içeriği geçerli bir WebP görseli değil.'
    )
  }

  const issueNumber = parseInt(path.split('/')[0], 10)
  const { data: existingMagazine, error: existingError } = await authContext.supabase
    .from('magazines')
    .select('id')
    .eq('issue_number', issueNumber)
    .maybeSingle()

  if (existingError) {
    throw ErrorHandler.handleSupabaseError(existingError, 'select', 'magazines')
  }

  if (existingMagazine) {
    throw new ValidationError(
      `Issue number ${issueNumber} already exists`,
      'path',
      'duplicate_issue',
      `Sayı ${issueNumber} zaten mevcut. Mevcut bir sayının dosyalarının üzerine yazılamaz.`
    )
  }

  logger.debug('Starting file upload', {
    operation: 'uploadFileToStorage',
    path,
    contentType,
    size: fileData.byteLength,
    userId: authContext.userId,
  })

  return authContext
}

function validateMagazineImagePath(path: string): void {
  if (!/^\d+\/(?:kapak\.webp|pages\/sayfa_\d{3}\.webp)$/.test(path)) {
    throw new ValidationError(
      'Invalid storage path',
      'path',
      'format',
      'Dosya yolu yalnızca dergi kapak veya sayfa görseli olabilir.'
    )
  }
}

function hasWebPMagicBytes(fileData: ArrayBuffer): boolean {
  if (fileData.byteLength < 12) {
    return false
  }

  const bytes = new Uint8Array(fileData, 0, 12)
  const riff = String.fromCharCode(...bytes.slice(0, 4))
  const webp = String.fromCharCode(...bytes.slice(8, 12))

  return riff === 'RIFF' && webp === 'WEBP'
}

/**
 * Performs the file upload operation using the already-authenticated Supabase client
 */
async function performFileUpload(
  path: string,
  fileData: ArrayBuffer,
  contentType: string,
  supabase: SupabaseClient
) {
  const { logger } = await import('@/lib/services/Logger')

  const storageService = StorageFactory.getStorageService(supabase)
  const blob = new Blob([fileData], { type: contentType })

  await storageService.upload(path, blob, {
    upsert: true,
    contentType,
  })

  logger.info('File uploaded successfully', {
    operation: 'uploadFileToStorage',
    path,
    size: fileData.byteLength,
  })
}

/**
 * Uploads a file to storage using server-side Supabase client
 */
export async function uploadFileToStorage(
  formData: FormData
): Promise<Result<void>> {
  const { logger } = await import('@/lib/services/Logger')

  const path = formData.get('path') as string
  const file = formData.get('file') as File
  const contentType = formData.get('contentType') as string

  try {
    if (!path || !file || !contentType) {
      throw new ValidationError(
        'Missing upload parameters',
        'formData',
        'required',
        'Yükleme parametreleri eksik.'
      )
    }

    const fileData = await file.arrayBuffer()
    const authContext = await validateFileUploadRequest(path, fileData, contentType)
    await performFileUpload(path, fileData, contentType, authContext.supabase)

    return ErrorHandler.success(undefined)
  } catch (error) {
    unstable_rethrow(error)
    logger.error('Server-side upload error', {
      operation: 'uploadFileToStorage',
      path: path || 'unknown',
      contentType: contentType || 'unknown',
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    })

    const appError = ErrorHandler.handleUnknownError(error)
    return ErrorHandler.failure(appError)
  }
}

/**
 * Cleans up previously uploaded storage paths when an upload flow fails before completion.
 */
export async function cleanupUploadedPaths(paths: string[]): Promise<Result<void>> {
  const { logger } = await import('@/lib/services/Logger')

  try {
    const authContext = await requireAdmin()
    await verifyCSRFOrigin()

    if (!Array.isArray(paths) || paths.length === 0) {
      return ErrorHandler.success(undefined)
    }

    if (paths.length > UPLOAD_LIMITS.MAX_PDF_PAGES + 1) {
      throw new ValidationError(
        'Too many paths for cleanup',
        'paths',
        'max',
        'Temizlenecek dosya sayısı limiti aşıldı.'
      )
    }

    for (const path of paths) {
      if (typeof path !== 'string') {
        throw new ValidationError(
          'Invalid storage path type',
          'paths',
          'type',
          'Geçersiz dosya yolu.'
        )
      }
      validateMagazineImagePath(path)
    }

    const storageService = StorageFactory.getStorageService(authContext.supabase)
    await storageService.delete(paths)

    logger.info('Cleaned up uploaded storage paths', {
      operation: 'cleanupUploadedPaths',
      count: paths.length,
      userId: authContext.userId,
    })

    return ErrorHandler.success(undefined)
  } catch (error) {
    unstable_rethrow(error)
    logger.error('Failed to clean up uploaded storage paths', {
      operation: 'cleanupUploadedPaths',
      count: Array.isArray(paths) ? paths.length : 0,
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    })

    const appError = ErrorHandler.handleUnknownError(error)
    return ErrorHandler.failure(appError)
  }
}
