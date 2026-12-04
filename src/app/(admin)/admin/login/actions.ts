'use server'

import { getServerClient } from '@/lib/supabase/server'
import { revalidatePath } from 'next/cache'
import { redirect, unstable_rethrow } from 'next/navigation'
import { headers } from 'next/headers'
import { parseFormDataWithZod } from '@/lib/validators/formDataParser'
import { loginSchema } from '@/lib/validators/magazineSchemas'
import { AppError, ValidationError } from '@/lib/errors/AppError'
import { verifyCSRFOrigin } from '@/lib/services/authorization'
import { rateLimiter } from '@/lib/services/rateLimiting'
import { getErrorEntry } from '@/lib/constants/errorCatalog'

export type LoginState = {
  error?: string
}

export type LogoutState = {
  error?: string
}

/**
 * Extract client IP address from the single trusted proxy header.
 */
async function getClientIP(): Promise<string> {
  const headersList = await headers()
  return headersList.get('x-real-ip')?.trim() || 'unknown'
}

export async function login(
  _prevState: LoginState,
  formData: FormData
): Promise<LoginState> {
  try {
    const clientIP = await getClientIP()

    if (!rateLimiter.checkAndConsumeLogin(clientIP)) {
      const resetTime = rateLimiter.getLoginResetTime(clientIP)
      const minutesRemaining = resetTime ? Math.ceil(resetTime / 60000) : 15
      return {
        error: `Çok fazla başarısız giriş denemesi. Lütfen ${minutesRemaining} dakika sonra tekrar deneyin.`,
      }
    }

    const supabase = await getServerClient()
    const data = parseFormDataWithZod(formData, loginSchema)

    const { data: signInData, error } = await supabase.auth.signInWithPassword({
      email: data.email,
      password: data.password,
    })

    if (error || !signInData.user) {
      const errorEntry = getErrorEntry('AUTH_INVALID_CREDENTIALS')
      return { error: errorEntry.userMessage }
    }

    const { data: profile, error: profileError } = await supabase
      .from('user_profiles')
      .select('role')
      .eq('user_id', signInData.user.id)
      .single()

    if (profileError || !profile || profile.role !== 'admin') {
      await supabase.auth.signOut()
      const errorEntry = getErrorEntry('AUTH_UNAUTHORIZED')
      return { error: errorEntry.userMessage }
    }

    rateLimiter.resetLoginAttempts(clientIP)
    revalidatePath('/', 'layout')
  } catch (error) {
    unstable_rethrow(error)
    if (error instanceof ValidationError) {
      return { error: error.userMessage }
    }

    const errorEntry = getErrorEntry('GENERAL_OPERATION_FAILED')
    return { error: errorEntry.userMessage }
  }

  redirect('/admin')
}

export async function logout(): Promise<LogoutState> {
  try {
    await verifyCSRFOrigin()
    const supabase = await getServerClient()
    const { error } = await supabase.auth.signOut()

    if (error) {
      const { logger } = await import('@/lib/services/Logger')
      logger.error('Logout sign-out failed', {
        operation: 'logout',
        error: error.message,
        errorCode: error.status,
      })
      return { error: 'Çıkış işlemi tamamlanamadı. Lütfen tekrar deneyin.' }
    }
  } catch (error) {
    unstable_rethrow(error)
    if (error instanceof AppError) {
      return { error: error.userMessage }
    }

    const { logger } = await import('@/lib/services/Logger')
    logger.error('Logout operation failed', {
      operation: 'logout',
      error: error instanceof Error ? error.message : 'Unknown error',
      stack: error instanceof Error ? error.stack : undefined,
    })
    return { error: 'Çıkış işlemi tamamlanamadı. Lütfen tekrar deneyin.' }
  }

  redirect('/admin/login')
}
