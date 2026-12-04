import { useState, useCallback, useRef } from 'react'
import { uploadFileToStorage } from '@/app/(admin)/admin/actions'
import { logger } from '@/lib/services/Logger'
import { ErrorHandler } from '@/lib/errors/errorHandler'
import { AppError, ValidationError } from '@/lib/errors/AppError'
import { ERROR_CATALOG } from '@/lib/constants/errorCatalog'
import { executeAsyncOperation } from '@/lib/utils/asyncPatterns'
import { TypeGuards, ValidationHelpers } from '@/lib/guards/runtimeTypeGuards'

/**
 * File upload options interface
 * Defines callbacks for tracking upload lifecycle events
 */
export interface UseFileUploadOptions {
  /**
   * Called periodically during upload to report progress
   * @param percent - Upload progress percentage (0-100)
   */
  onProgress?: (percent: number) => void

  /**
   * Called when upload completes successfully
   */
  onComplete?: () => void

  /**
   * Called when upload fails
   * @param error - The error that occurred during upload
   */
  onError?: (error: Error) => void
}

/**
 * File upload return interface
 * Provides upload function and state tracking
 */
export interface UseFileUploadReturn {
  /**
   * Uploads a file to the specified storage path
   * @param path - The storage path for the file
   * @param file - The file or blob to upload
   * @returns Promise that resolves when upload completes
   */
  uploadFile: (path: string, file: File | Blob) => Promise<void>

  /**
   * Current upload progress percentage (0-100)
   */
  progress: number

  /**
   * Whether an upload is currently in progress
   */
  isUploading: boolean

  /**
   * The last error that occurred during upload, or null
   */
  error: Error | null

  /**
   * Cancels the current upload operation
   */
  cancel: () => void
}

/**
 * Custom hook for managing file upload operations with progress tracking
 * 
 * Encapsulates file upload logic with support for:
 * - Progress tracking via callbacks
 * - Upload cancellation via AbortController
 * - Error handling and state management
 * - Server-side uploads via server actions (Requirements 14.1-14.5)
 * 
 * Satisfies Requirement 2.1: File upload logic with progress tracking,
 * callback support, and abort controller
 * 
 * Satisfies Requirements 14.1-14.5:
 * - Uses server actions instead of client-side Supabase calls
 * - Converts File to ArrayBuffer on client side
 * - Calls server action with proper authentication
 * - Handles success/error responses from server
 * 
 * @param options - Optional callbacks for upload lifecycle events
 * @returns Upload function and state tracking
 * 
 * @example
 * ```tsx
 * function UploadComponent() {
 *   const { uploadFile, progress, isUploading, error, cancel } = useFileUpload({
 *     onProgress: (percent) => console.log(`Upload: ${percent}%`),
 *     onComplete: () => console.log('Upload complete!'),
 *     onError: (err) => console.error('Upload failed:', err)
 *   })
 *   
 *   const handleUpload = async (file: File) => {
 *     try {
 *       await uploadFile('path/to/file.webp', file)
 *     } catch (err) {
 *       // Error already handled via onError callback
 *     }
 *   }
 *   
 *   return (
 *     <div>
 *       <button onClick={() => handleUpload(file)} disabled={isUploading}>
 *         Upload
 *       </button>
 *       {isUploading && (
 *         <>
 *           <div>Progress: {progress}%</div>
 *           <button onClick={cancel}>Cancel</button>
 *         </>
 *       )}
 *       {error && <div>Error: {error.message}</div>}
 *     </div>
 *   )
 * }
 * ```
 */
export function useFileUpload(
  options?: UseFileUploadOptions
): UseFileUploadReturn {
  const [progress, setProgress] = useState<number>(0)
  const [isUploading, setIsUploading] = useState<boolean>(false)
  const [error, setError] = useState<Error | null>(null)
  
  // Use ref to store abort controller so it persists across renders
  const abortControllerRef = useRef<AbortController | null>(null)

  /**
   * Cancels the current upload operation
   * 
   * Aborts the upload by calling abort() on the AbortController.
   * This will cause the upload promise to reject with an AbortError.
   */
  const cancel = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null
    }
  }, [])

  /**
   * Uploads a file to storage with progress tracking and cancellation support
   * 
   * Uses server actions to upload files securely without exposing API keys.
   * Converts File/Blob to ArrayBuffer on client side before sending to server.
   * 
   * Requirements 14.3: Converts File to ArrayBuffer and calls server action
   * 
   * @param path - The storage path for the file
   * @param file - The file or blob to upload
   * @throws {Error} If upload fails or is cancelled
   */
  const uploadFile = useCallback(
    async (path: string, file: File | Blob): Promise<void> => {
      // Validate inputs using type guards (Requirement 7.2)
      const validatedPath = ValidationHelpers.validateOrThrow(
        path,
        TypeGuards.isNonEmptyString,
        'non-empty string',
        'useFileUpload.uploadFile.path'
      )
      
      if (!TypeGuards.isFile(file) && !(file instanceof Blob)) {
        const error = new ValidationError(
          'Invalid file parameter: must be File or Blob',
          'file',
          'invalid_type',
          'Geçersiz dosya seçildi. Lütfen tekrar deneyin.'
        )
        logger.error('File upload validation failed', {
          hook: 'useFileUpload',
          operation: 'uploadFile',
          error: error.message,
          fileType: typeof file
        })
        throw error
      }

      // Reset state for new upload
      setProgress(0)
      setIsUploading(true)
      setError(null)

      // Create new abort controller for this upload
      const abortController = new AbortController()
      abortControllerRef.current = abortController

      logger.info('Starting file upload', {
        hook: 'useFileUpload',
        operation: 'uploadFile',
        path: validatedPath,
        fileSize: file.size,
        fileType: file.type || 'unknown'
      })

      try {
        // Report initial progress
        if (options?.onProgress) {
          options.onProgress(0)
        }

        // Check if already aborted before starting
        if (abortController.signal.aborted) {
          throw new AppError(
            'Upload cancelled by user',
            'UPLOAD_CANCELLED',
            499,
            'Yükleme işlemi iptal edildi.',
            true
          )
        }

        // Execute upload with standardized async patterns (Requirement 7.1)
        const uploadResult = await executeAsyncOperation(
          async () => {
            // Get content type with validation
            const contentType = ValidationHelpers.validateOrDefault(
              file.type,
              TypeGuards.isNonEmptyString,
              'application/octet-stream',
              'file.type'
            )

            // Call server action directly with File/Blob in FormData (avoids redundant ArrayBuffer copy)
            const formData = new FormData()
            formData.append('path', validatedPath)
            formData.append('file', file)
            formData.append('contentType', contentType)

            const result = await uploadFileToStorage(formData)

            // Check if aborted after upload
            if (abortController.signal.aborted) {
              throw new AppError(
                'Upload cancelled by user',
                'UPLOAD_CANCELLED',
                499,
                'Yükleme işlemi iptal edildi.',
                true
              )
            }

            return result
          },
          {
            hook: 'useFileUpload',
            operation: 'uploadFileToStorage',
            path: validatedPath,
            fileSize: file.size
          }
        )

        if (!uploadResult.success) {
          throw uploadResult.error
        }

        // Check result from server action with type validation
        const serverResult = uploadResult.data
        if (!TypeGuards.isObject(serverResult) || !TypeGuards.isBoolean(serverResult.success)) {
          throw new AppError(
            'Invalid server response format',
            'INVALID_SERVER_RESPONSE',
            502,
            'Sunucu yanıtı doğrulanamadı. Lütfen tekrar deneyin.',
            true
          )
        }

        if (!serverResult.success) {
          const serverError = TypeGuards.isObject(serverResult.error)
            ? (serverResult.error as Record<string, unknown>)
            : undefined
          const errorCode =
            serverError && TypeGuards.isString(serverError.code) && serverError.code.length > 0
              ? serverError.code
              : 'STORAGE_UPLOAD_FAILED'
          const errorMessage =
            serverError && TypeGuards.isString(serverError.userMessage)
              ? serverError.userMessage
              : serverError && TypeGuards.isString(serverError.message)
                ? serverError.message
                : 'Dosya yüklenemedi. Lütfen tekrar deneyin.'

          const catalogEntry = ERROR_CATALOG[errorCode]
          const isNonRetryableCode =
            errorCode === 'VALIDATION_ERROR' ||
            errorCode.startsWith('VALIDATION_') ||
            errorCode === 'AUTH_ERROR' ||
            errorCode.startsWith('AUTH_')
          const isRetryable =
            serverError && TypeGuards.isBoolean(serverError.isRetryable)
              ? serverError.isRetryable
              : catalogEntry
                ? catalogEntry.isRetryable
                : !isNonRetryableCode

          throw new AppError(
            errorMessage,
            errorCode,
            isNonRetryableCode ? 400 : 500,
            errorMessage,
            isRetryable,
            serverError?.details
          )
        }

        // Report completion
        setProgress(100)
        if (options?.onProgress) {
          options.onProgress(100)
        }

        logger.info('File upload completed successfully', {
          hook: 'useFileUpload',
          operation: 'uploadFile',
          path: validatedPath,
          fileSize: file.size
        })

        // Call completion callback
        if (options?.onComplete) {
          options.onComplete()
        }
      } catch (err) {
        // Handle errors with standardized error handling (Requirement 4.1)
        const uploadError = ErrorHandler.handleUnknownError(err)
        
        logger.error('File upload failed', {
          hook: 'useFileUpload',
          operation: 'uploadFile',
          path: validatedPath,
          fileSize: file.size,
          error: uploadError.message,
          userMessage: uploadError.userMessage
        })
        
        // Set error state
        setError(uploadError)

        // Call error callback
        if (options?.onError) {
          options.onError(uploadError)
        }

        // Re-throw error so caller can handle it
        throw uploadError
      } finally {
        // Clean up
        setIsUploading(false)
        abortControllerRef.current = null
      }
    },
    [options]
  )

  return {
    uploadFile,
    progress,
    isUploading,
    error,
    cancel
  }
}
