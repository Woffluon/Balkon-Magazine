import { env } from '@/lib/config/env'
import { APP_CONFIG } from '@/lib/config/app-config'

/**
 * Upload Configuration Constants
 *
 * Derived from the single source of truth in APP_CONFIG.
 */

export const IMAGE_CONFIG = {
  /** WebP quality for converted images (0.0 - 1.0) */
  WEBP_QUALITY: APP_CONFIG.upload.image.webpQuality,

  /** Default image format for storage */
  FORMAT: APP_CONFIG.upload.image.format,

  /** File extension for converted images */
  EXTENSION: APP_CONFIG.upload.image.extension,
} as const

export const PDF_CONFIG = {
  /** Target height in pixels for PDF page rendering */
  TARGET_HEIGHT: APP_CONFIG.upload.pdf.targetHeight,

  /** PDF.js worker source URL - uses pre-validated environment variable */
  WORKER_SRC: env.NEXT_PUBLIC_PDFJS_WORKER_URL,

  /** Canvas rendering context type */
  CONTEXT_TYPE: APP_CONFIG.upload.pdf.contextType,
} as const

export const UPLOAD_LIMITS = {
  /** Maximum file size for server action uploads (in bytes) */
  MAX_BODY_SIZE: APP_CONFIG.upload.limits.maxBodySize,

  /** Maximum file size for server action uploads (human-readable MB) */
  MAX_BODY_SIZE_MB: APP_CONFIG.upload.limits.maxBodySizeMB,

  /** Maximum number of pages allowed in a PDF */
  MAX_PDF_PAGES: APP_CONFIG.upload.limits.maxPdfPages,

  /** Maximum individual file size for client uploads (in bytes) */
  MAX_CLIENT_FILE_SIZE: APP_CONFIG.upload.limits.maxClientFileSize,

  /** Number of concurrent page uploads to process in parallel */
  CONCURRENT_UPLOADS: APP_CONFIG.upload.limits.concurrentUploads,
} as const

export const UPLOAD_CONFIG = {
  IMAGE: IMAGE_CONFIG,
  PDF: PDF_CONFIG,
  LIMITS: UPLOAD_LIMITS,
} as const
