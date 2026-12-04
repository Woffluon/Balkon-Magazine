import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { AppError } from '@/lib/errors/AppError'
import { AuthorizationError, CSRFError } from '@/lib/services/authorization'
import { RateLimiter } from '@/lib/services/rateLimiting'
import { TransactionError, TransactionManager } from '@/lib/services/TransactionManager'
import { PageEngagementBatchSchema } from '@/lib/validators/analytics'
import { parseFormDataWithZod } from '@/lib/validators/formDataParser'
import { DeleteMagazineSchema, MagazineFormSchema } from '@/lib/validators/formDataSchemas'
import {
  MagazineDeleteSchema,
  MagazineInputSchema,
  loginSchema,
} from '@/lib/validators/magazineSchemas'

const SAMPLE_UUID = '550e8400-e29b-41d4-a716-446655440000'

describe('AuthorizationError and CSRFError', () => {
  it('extend AppError with non-retryable HTTP status codes', () => {
    const unauthErr = new AuthorizationError('Login required', 401)
    assert.ok(unauthErr instanceof Error)
    assert.ok(unauthErr instanceof AppError)
    assert.equal(unauthErr.statusCode, 401)
    assert.equal(unauthErr.code, 'AUTH_LOGIN_REQUIRED')
    assert.equal(unauthErr.isRetryable, false)

    const forbiddenErr = new AuthorizationError('Forbidden')
    assert.ok(forbiddenErr instanceof AppError)
    assert.equal(forbiddenErr.statusCode, 403)
    assert.equal(forbiddenErr.code, 'AUTH_UNAUTHORIZED')
    assert.equal(forbiddenErr.isRetryable, false)

    const csrfErr = new CSRFError('Origin mismatch')
    assert.ok(csrfErr instanceof Error)
    assert.ok(csrfErr instanceof AppError)
    assert.equal(csrfErr.statusCode, 403)
    assert.equal(csrfErr.code, 'CSRF_VALIDATION_FAILED')
    assert.equal(csrfErr.isRetryable, false)
  })
})

describe('RateLimiter atomic consumption and bounded store', () => {
  it('atomically consumes attempts up to limit and blocks overflow', () => {
    const limiter = new RateLimiter()

    for (let i = 0; i < 5; i++) {
      assert.equal(limiter.checkAndConsumeLogin('198.51.100.1'), true)
    }
    assert.equal(limiter.checkAndConsumeLogin('198.51.100.1'), false)
    assert.equal(limiter.getRemainingLoginAttempts('198.51.100.1'), 0)

    limiter.resetLoginAttempts('198.51.100.1')
    assert.equal(limiter.checkAndConsumeLogin('198.51.100.1'), true)

    for (let i = 0; i < 10; i++) {
      assert.equal(limiter.checkAndConsumeUpload('admin-1'), true)
    }
    assert.equal(limiter.checkAndConsumeUpload('admin-1'), false)

    for (let i = 0; i < 60; i++) {
      assert.equal(limiter.checkAndConsumeVitals('198.51.100.2'), true)
      assert.equal(limiter.checkAndConsumeEngagement('198.51.100.2'), true)
    }
    assert.equal(limiter.checkAndConsumeVitals('198.51.100.2'), false)
    assert.equal(limiter.checkAndConsumeEngagement('198.51.100.2'), false)
  })

  it('bounds internal Map size at MAX_STORE_SIZE via eviction', () => {
    const limiter = new RateLimiter()

    for (let i = 0; i < 10_050; i++) {
      assert.equal(limiter.checkAndConsumeLogin(`ip-${i}`), true)
    }

    const internalStore = (limiter as unknown as { loginAttempts: Map<string, unknown> }).loginAttempts
    assert.ok(internalStore.size <= 10_000)
    assert.equal(internalStore.has('ip-0'), false)
    assert.equal(internalStore.has('ip-10049'), true)
  })
})

describe('PageEngagementBatchSchema boundaries', () => {
  it('enforces batch size, pageNumber, and durationSeconds limits', () => {
    assert.equal(PageEngagementBatchSchema.safeParse([]).success, false)

    const validEvent = {
      magazineId: SAMPLE_UUID,
      pageNumber: 1,
      durationSeconds: 0,
    }
    assert.equal(PageEngagementBatchSchema.safeParse([validEvent]).success, true)

    const maxValidBatch = Array.from({ length: 50 }, (_, idx) => ({
      magazineId: SAMPLE_UUID,
      pageNumber: idx === 0 ? 1000 : idx + 1,
      durationSeconds: 600,
    }))
    assert.equal(PageEngagementBatchSchema.safeParse(maxValidBatch).success, true)

    const tooManyBatch = Array.from({ length: 51 }, () => validEvent)
    assert.equal(PageEngagementBatchSchema.safeParse(tooManyBatch).success, false)

    assert.equal(
      PageEngagementBatchSchema.safeParse([{ ...validEvent, pageNumber: 0 }]).success,
      false
    )
    assert.equal(
      PageEngagementBatchSchema.safeParse([{ ...validEvent, pageNumber: 1001 }]).success,
      false
    )
    assert.equal(
      PageEngagementBatchSchema.safeParse([{ ...validEvent, durationSeconds: -1 }]).success,
      false
    )
    assert.equal(
      PageEngagementBatchSchema.safeParse([{ ...validEvent, durationSeconds: 601 }]).success,
      false
    )
  })
})

describe('formDataParser string preservation and explicit schema coercion', () => {
  it('preserves numeric and boolean-like strings without blind pre-conversion', () => {
    const loginForm = new FormData()
    loginForm.set('email', 'admin@balkon.example')
    loginForm.set('password', '00123456')

    const parsedLogin = parseFormDataWithZod(loginForm, loginSchema)
    assert.equal(typeof parsedLogin.password, 'string')
    assert.equal(parsedLogin.password, '00123456')

    const boolPasswordForm = new FormData()
    boolPasswordForm.set('email', 'admin@balkon.example')
    boolPasswordForm.set('password', 'false123')
    assert.equal(parseFormDataWithZod(boolPasswordForm, loginSchema).password, 'false123')
  })

  it('uses z.coerce.number and z.stringbool cleanly for MagazineFormSchema and DeleteMagazineSchema', () => {
    const magForm = new FormData()
    magForm.set('title', '007 Sayı')
    magForm.set('issue_number', '7')
    magForm.set('publication_date', '2026-03-15')
    magForm.set('page_count', '')
    magForm.set('is_published', 'false')

    const parsedMag = parseFormDataWithZod(magForm, MagazineFormSchema)
    assert.equal(parsedMag.title, '007 Sayı')
    assert.equal(parsedMag.issue_number, 7)
    assert.equal(parsedMag.page_count, undefined)
    assert.equal(parsedMag.is_published, false)

    const delFormWithVersion = new FormData()
    delFormWithVersion.set('id', SAMPLE_UUID)
    delFormWithVersion.set('issue_number', '7')
    delFormWithVersion.set('version', '3')

    const parsedDelete = parseFormDataWithZod(delFormWithVersion, DeleteMagazineSchema)
    assert.equal(parsedDelete.issue_number, 7)
    assert.equal(parsedDelete.version, 3)

    const delFormWithoutVersion = new FormData()
    delFormWithoutVersion.set('id', SAMPLE_UUID)
    delFormWithoutVersion.set('issue_number', '7')
    assert.equal(parseFormDataWithZod(delFormWithoutVersion, DeleteMagazineSchema).version, undefined)

    assert.equal(
      MagazineDeleteSchema.parse({ id: SAMPLE_UUID, issue_number: 7, version: 2 }).version,
      2
    )
    assert.equal(
      MagazineDeleteSchema.parse({ id: SAMPLE_UUID, issue_number: 7 }).version,
      undefined
    )
  })

  it('accepts relative cover storage paths as well as http(s) URLs in MagazineFormSchema and MagazineInputSchema', () => {
    const withRelativeCover = new FormData()
    withRelativeCover.set('title', 'Test Dergi')
    withRelativeCover.set('issue_number', '12')
    withRelativeCover.set('publication_date', '2026-04-01')
    withRelativeCover.set('cover_image_url', '12/kapak.webp')

    assert.equal(
      parseFormDataWithZod(withRelativeCover, MagazineFormSchema).cover_image_url,
      '12/kapak.webp'
    )
    assert.equal(
      MagazineInputSchema.parse({
        title: 'Test Dergi',
        issue_number: 12,
        publication_date: '2026-04-01',
        cover_image_url: '12/kapak.webp',
      }).cover_image_url,
      '12/kapak.webp'
    )
    assert.equal(
      MagazineInputSchema.parse({
        title: 'Test Dergi',
        issue_number: 12,
        publication_date: '2026-04-01',
        cover_image_url: 'https://cdn.example.com/12/kapak.webp',
      }).cover_image_url,
      'https://cdn.example.com/12/kapak.webp'
    )

    assert.throws(() =>
      MagazineInputSchema.parse({
        title: 'Test Dergi',
        issue_number: 12,
        publication_date: '2026-04-01',
        cover_image_url: '../12/kapak.webp',
      })
    )
    assert.throws(() =>
      MagazineInputSchema.parse({
        title: 'Test Dergi',
        issue_number: 12,
        publication_date: '2026-04-01',
        cover_image_url: 'javascript:alert(1)',
      })
    )
  })
})

describe('TransactionManager error preservation', () => {
  it('preserves original error and rollback failures in TransactionError', async () => {
    const tm = new TransactionManager()
    const rootCause = new Error('DB insert failed')

    tm.addStep({
      name: 'move-files',
      execute: async () => {},
      rollback: async () => {
        throw new Error('Reverse move failed')
      },
    })

    tm.addStep({
      name: 'update-db',
      execute: async () => {
        throw rootCause
      },
      rollback: async () => {},
    })

    await assert.rejects(
      () => tm.execute(),
      (err: unknown) => {
        assert.ok(err instanceof TransactionError)
        assert.equal(err.failedStep, 'update-db')
        assert.equal(err.rollbackSuccess, false)
        assert.equal(err.rollbackErrors.length, 1)
        assert.equal(err.rollbackErrors[0].step, 'move-files')
        assert.equal(err.originalError, rootCause)
        assert.equal(err.cause, rootCause)
        return true
      }
    )
  })
})
