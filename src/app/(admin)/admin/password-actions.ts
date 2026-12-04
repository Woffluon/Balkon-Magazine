'use server'

import { unstable_rethrow } from 'next/navigation'
import { createPublicClient } from '@/lib/supabase/server'
import { passwordChangeSchema } from '@/lib/validators/magazineSchemas'
import { AppError, AuthenticationError } from '@/lib/errors/AppError'
import { requireAdmin, verifyCSRFOrigin } from '@/lib/services/authorization'
import { rateLimiter } from '@/lib/services/rateLimiting'
import { getErrorEntry } from '@/lib/constants/errorCatalog'

export type PasswordChangeState = {
  success?: boolean
  error?: string
}

export async function changePassword(
  currentPassword: string,
  newPassword: string
): Promise<PasswordChangeState> {
  try {
    const validationResult = passwordChangeSchema.safeParse({
      currentPassword,
      newPassword,
    })

    if (!validationResult.success) {
      const firstError = validationResult.error.issues[0]
      return {
        success: false,
        error: firstError.message,
      }
    }

    const { userId, userEmail, supabase } = await requireAdmin()

    if (!userEmail) {
      const errorEntry = getErrorEntry('AUTH_SESSION_EXPIRED')
      throw new AuthenticationError(
        'Session email not found',
        'session_expired',
        errorEntry.userMessage
      )
    }

    await verifyCSRFOrigin()

    if (!rateLimiter.checkAndConsumePasswordChange(userId)) {
      const resetTime = rateLimiter.getPasswordChangeResetTime(userId)
      const minutesRemaining = resetTime ? Math.ceil(resetTime / 60000) : 15
      return {
        success: false,
        error: `Çok fazla şifre değiştirme denemesi. Lütfen ${minutesRemaining} dakika sonra tekrar deneyin.`,
      }
    }

    // Verify current password with a stateless public client so session cookies are not overwritten
    const publicClient = createPublicClient()
    const { error: signInError } = await publicClient.auth.signInWithPassword({
      email: userEmail,
      password: currentPassword,
    })

    if (signInError) {
      const errorEntry = getErrorEntry('AUTH_INVALID_CREDENTIALS')
      return {
        success: false,
        error: errorEntry.userMessage,
      }
    }

    const { error: updateError } = await supabase.auth.updateUser({
      password: newPassword,
    })

    if (updateError) {
      const errorEntry = getErrorEntry('GENERAL_OPERATION_FAILED')
      return {
        success: false,
        error: errorEntry.userMessage,
      }
    }

    rateLimiter.resetPasswordChangeAttempts(userId)

    return {
      success: true,
    }
  } catch (error) {
    unstable_rethrow(error)
    if (error instanceof AppError) {
      return {
        success: false,
        error: error.userMessage,
      }
    }

    const errorEntry = getErrorEntry('GENERAL_OPERATION_FAILED')
    return {
      success: false,
      error: errorEntry.userMessage,
    }
  }
}
