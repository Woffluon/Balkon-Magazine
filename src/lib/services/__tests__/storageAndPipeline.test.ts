import { describe, it, before } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import type { S3Client } from '@aws-sdk/client-s3'
import { AppError, StorageError, ValidationError } from '@/lib/errors/AppError'
import type { IStorageService } from '@/lib/services/storage/IStorageService'
import type { IMagazineRepository } from '@/lib/repositories/IMagazineRepository'
import type { FileProcessorFactory } from '@/lib/processors/FileProcessorFactory'
import type { StorageFile } from '@/types/storage'
import type { R2StorageService as R2StorageServiceType } from '../storage/R2StorageService'
import type { StorageService as StorageServiceType } from '../storage/StorageService'
import { UploadService } from '../UploadService'
import { sortFilesByNumber, extractNumberFromFilename } from '@/lib/utils/fileSort'
import { validateFileSize } from '../fileValidation'
import { categorizeError } from '@/lib/utils/uploadErrors'
import { StoragePaths, PathValidators, PathParsers } from '@/lib/utils/storage-paths'

// Neutralize Next.js 'server-only' guard before importing R2StorageService / StorageService under tsx --test
const require = createRequire(import.meta.url)
const serverOnlyPath = require.resolve('server-only')
require.cache[serverOnlyPath] = {
  id: serverOnlyPath,
  filename: serverOnlyPath,
  loaded: true,
  exports: {},
} as NodeModule

let R2StorageService: typeof R2StorageServiceType
let StorageService: typeof StorageServiceType

describe('storageAndPipeline regression suite', () => {
  before(async () => {
    ({ R2StorageService } = await import('../storage/R2StorageService'));
    ({ StorageService } = await import('../storage/StorageService'))
  })
  describe('R2StorageService', () => {
    it('isolates prefix "1" from "10" by appending trailing slash in ListObjectsV2Command', async () => {
      const sentInputs: Array<Record<string, unknown>> = []
      const mockClient = {
        send: async (command: { input: Record<string, unknown> }) => {
          sentInputs.push(command.input)
          return {
            Contents: [
              { Key: '1/kapak.webp', ETag: '"etag-cover"' },
              { Key: '1/pages/sayfa_001.webp', ETag: '"etag-p1"' },
            ],
            CommonPrefixes: [],
            IsTruncated: false,
          }
        },
      } as unknown as S3Client

      const service = new R2StorageService('magazines', mockClient)
      const files = await service.list('1')

      assert.equal(sentInputs.length, 1)
      assert.equal(sentInputs[0].Prefix, '1/')
      assert.deepEqual(
        files.map((f) => f.path),
        ['1/kapak.webp', '1/pages/sayfa_001.webp']
      )
    })

    it('paginates through all pages using ContinuationToken when IsTruncated is true', async () => {
      const sentTokens: Array<unknown> = []
      let callCount = 0
      const mockClient = {
        send: async (command: { input: { ContinuationToken?: string } }) => {
          sentTokens.push(command.input.ContinuationToken)
          callCount++
          if (callCount === 1) {
            return {
              Contents: [{ Key: '5/pages/sayfa_001.webp', ETag: '"e1"' }],
              IsTruncated: true,
              NextContinuationToken: 'token-page-2',
            }
          }
          return {
            Contents: [{ Key: '5/pages/sayfa_002.webp', ETag: '"e2"' }],
            IsTruncated: false,
          }
        },
      } as unknown as S3Client

      const service = new R2StorageService('magazines', mockClient)
      const files = await service.list('5/pages')

      assert.equal(callCount, 2)
      assert.deepEqual(sentTokens, [undefined, 'token-page-2'])
      assert.deepEqual(
        files.map((f) => f.path),
        ['5/pages/sayfa_001.webp', '5/pages/sayfa_002.webp']
      )
    })

    it('throws StorageError when DeleteObjectsCommand returns an Errors array', async () => {
      const mockClient = {
        send: async () => ({
          Deleted: [],
          Errors: [
            {
              Key: '12/kapak.webp',
              Code: 'AccessDenied',
              Message: 'Access Denied',
            },
          ],
        }),
      } as unknown as S3Client

      const service = new R2StorageService('magazines', mockClient)

      await assert.rejects(
        () => service.delete(['12/kapak.webp']),
        (err: unknown) => err instanceof StorageError
      )
    })
  })

  describe('StorageService.listFilesRecursive', () => {
    it('preserves /pages/ segment for both flat (R2) and hierarchical (Supabase) listings', async () => {
      const flatProvider: IStorageService = {
        upload: async () => {},
        delete: async () => {},
        deleteWithPartialRetry: async () => ({ successes: [], failures: [] }),
        move: async () => {},
        copy: async () => {},
        list: async (): Promise<StorageFile[]> => [
          { name: 'kapak.webp', id: 'e0', path: '12/kapak.webp' },
          { name: 'sayfa_001.webp', id: 'e1', path: '12/pages/sayfa_001.webp' },
        ],
        getPublicUrl: (p) => `https://cdn.example.com/${p}`,
      }

      const flatService = new StorageService(flatProvider)
      const flatPaths = await flatService.listFilesRecursive('magazines', '12')
      assert.deepEqual(flatPaths, ['12/kapak.webp', '12/pages/sayfa_001.webp'])

      const treeProvider: IStorageService = {
        upload: async () => {},
        delete: async () => {},
        deleteWithPartialRetry: async () => ({ successes: [], failures: [] }),
        move: async () => {},
        copy: async () => {},
        list: async (prefix: string): Promise<StorageFile[]> => {
          if (prefix === '12') {
            return [
              { name: 'kapak.webp', id: 'id-cover', path: '12/kapak.webp' },
              { name: 'pages', id: null, path: '12/pages' },
            ]
          }
          if (prefix === '12/pages') {
            return [
              { name: 'sayfa_001.webp', id: 'id-p1', path: '12/pages/sayfa_001.webp' },
            ]
          }
          return []
        },
        getPublicUrl: (p) => `https://cdn.example.com/${p}`,
      }

      const treeService = new StorageService(treeProvider)
      const treePaths = await treeService.listFilesRecursive('magazines', '12')
      assert.deepEqual(treePaths, ['12/kapak.webp', '12/pages/sayfa_001.webp'])
    })
  })

  describe('fileSort', () => {
    it('sorts prefixed storage paths by page filename number rather than issue prefix', () => {
      const input = [
        { name: '12/pages/sayfa_010.webp' },
        { name: '12/pages/sayfa_002.webp' },
        { name: '12/pages/sayfa_001.webp' },
        { name: '3/pages/sayfa_005.webp' },
      ]

      assert.equal(extractNumberFromFilename('12/pages/sayfa_001.webp'), 1)
      assert.equal(extractNumberFromFilename('12/pages/sayfa_1000.webp'), 1000)

      const sorted = sortFilesByNumber(input)
      assert.deepEqual(
        sorted.map((f) => f.name),
        [
          '12/pages/sayfa_001.webp',
          '12/pages/sayfa_002.webp',
          '3/pages/sayfa_005.webp',
          '12/pages/sayfa_010.webp',
        ]
      )
    })
  })

  describe('fileValidation', () => {
    it('rejects 0-byte files and accepts non-empty files within size limit', async () => {
      const emptyFile = new File([], 'empty.pdf', { type: 'application/pdf' })
      const emptyResult = await validateFileSize(emptyFile, 1024 * 1024)
      assert.equal(emptyResult.valid, false)
      assert.equal(emptyResult.error, 'Dosya boş olamaz.')

      const validFile = new File([new Uint8Array([1, 2, 3])], 'ok.pdf', {
        type: 'application/pdf',
      })
      const validResult = await validateFileSize(validFile, 1024 * 1024)
      assert.equal(validResult.valid, true)
    })
  })

  describe('uploadErrors.categorizeError', () => {
    it('classifies AppError instances by error.code regardless of message wording', () => {
      const netErr = new AppError('opaque', 'NETWORK_TIMEOUT', 504, 'Zaman aşımı', true)
      assert.equal(categorizeError(netErr).type, 'network')

      const sizeErr = new ValidationError('opaque', 'fileSize', 'max', 'Maksimum 500 MB')
      assert.equal(categorizeError(sizeErr).type, 'file_size')

      const codeSizeErr = new AppError('opaque', 'VALIDATION_FILE_TOO_LARGE', 400, 'Boyut 100 MB', false)
      assert.equal(categorizeError(codeSizeErr).type, 'file_size')

      const typeErr = new AppError('opaque', 'VALIDATION_INVALID_FILE_TYPE', 400, 'Geçersiz', false)
      assert.equal(categorizeError(typeErr).type, 'file_type')

      const storageErr = new StorageError('opaque', 'upload', '1/kapak.webp', 'Yüklenemedi', true)
      assert.equal(categorizeError(storageErr).type, 'server')
    })
  })

  describe('storage-paths (> 999 pages & security)', () => {
    it('supports 4-digit page numbers (>999) in PathValidators and PathParsers', () => {
      const path = StoragePaths.pagePath(12, 1000)
      assert.equal(path, '12/pages/sayfa_1000.webp')
      assert.equal(PathValidators.isValidPagePath(path), true)
      assert.equal(PathValidators.isValidMagazinePath(path), true)
      assert.equal(PathParsers.extractPageNumber(path), 1000)
    })

    it('rejects encoded traversal sequences across all PathValidators', () => {
      assert.equal(PathValidators.isValidPagePath('12/pages/%2e%2e/sayfa_001.webp'), false)
      assert.equal(PathValidators.isValidCoverPath('12/%2fkapak.webp'), false)
      assert.equal(PathValidators.isValidLogsPath('12/logs/upload-a/b.txt'), false)
    })
  })

  describe('UploadService resilience & compensation', () => {
    it('does not retry non-retryable AppError and deletes uploaded paths on repository failure', async () => {
      let uploadCalls = 0
      const deletedBatches: string[][] = []

      const nonRetryableStorage: IStorageService = {
        upload: async () => {
          uploadCalls++
          throw new StorageError('Forbidden', 'upload', '7/pages/sayfa_001.webp', 'Yetki yok', false)
        },
        delete: async (paths) => {
          deletedBatches.push(paths)
        },
        deleteWithPartialRetry: async () => ({ successes: [], failures: [] }),
        move: async () => {},
        copy: async () => {},
        list: async () => [],
        getPublicUrl: (p) => `https://cdn.example.com/${p}`,
      }

      const mockRepo = {
        create: async () => {
          throw new Error('DB insert failed')
        },
      } as unknown as IMagazineRepository

      const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34])
      const pdfFile = new File([pdfBytes], 'issue7.pdf', { type: 'application/pdf' })

      const mockFactory = {
        getProcessor: async () => ({
          canProcess: () => true,
          process: async (_file: File, options?: { onProgress?: (p: number, t: number, b: Blob) => Promise<void> }) => {
            const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/webp' })
            if (options?.onProgress) {
              await options.onProgress(1, 1, blob)
            }
            return { blob, pages: [{ pageNumber: 1, blob }] }
          },
        }),
      } as unknown as FileProcessorFactory

      const serviceNoRetry = new UploadService(nonRetryableStorage, mockRepo, mockFactory)
      await assert.rejects(() =>
        serviceNoRetry.uploadMagazine({
          pdf: pdfFile,
          cover: null,
          title: 'Test Sayı',
          issueNumber: 7,
          publicationDate: '2026-01-01',
        })
      )
      assert.equal(uploadCalls, 1)

      const succeedingStorage: IStorageService = {
        ...nonRetryableStorage,
        upload: async () => {},
      }
      const serviceRollback = new UploadService(succeedingStorage, mockRepo, mockFactory)
      await assert.rejects(() =>
        serviceRollback.uploadMagazine({
          pdf: pdfFile,
          cover: null,
          title: 'Test Sayı',
          issueNumber: 7,
          publicationDate: '2026-01-01',
        })
      )
      assert.deepEqual(deletedBatches, [['7/pages/sayfa_001.webp', '7/kapak.webp']])
    })
  })
})
