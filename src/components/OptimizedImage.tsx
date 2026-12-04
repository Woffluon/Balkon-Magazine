'use client'

import React, { useState } from 'react'
import Image, { ImageProps } from 'next/image'
import { logger } from '@/lib/services/Logger'

// Helper to generate a SVG Gaussian Blur placeholder
export function generateBlurPlaceholder(width: number = 300, height: number = 400): string {
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">
      <filter id="b">
        <feGaussianBlur stdDeviation="20" />
      </filter>
      <rect width="100%" height="100%" fill="#e5e7eb" />
      <rect width="100%" height="100%" fill="#f3f4f6" filter="url(#b)" />
    </svg>
  `
  const base64 = typeof window !== 'undefined'
    ? btoa(unescape(encodeURIComponent(svg)))
    : Buffer.from(svg).toString('base64')

  return `data:image/svg+xml;base64,${base64}`
}

interface OptimizedImageProps extends Omit<ImageProps, 'src'> {
  src: string
  fallbackSrc?: string
}

export default function OptimizedImage({
  src,
  alt,
  width,
  height,
  priority = false,
  loading,
  className = '',
  sizes,
  unoptimized = true, // Preserve default unoptimized configuration requirement
  fallbackSrc,
  ...rest
}: OptimizedImageProps) {
  const [hasError, setHasError] = useState(false)
  const [isLoaded, setIsLoaded] = useState(false)

  const processedSrc = hasError && fallbackSrc ? fallbackSrc : (src || '')

  const computedWidth = typeof width === 'number' ? width : 400
  const computedHeight = typeof height === 'number' ? height : 300
  const showBlurPlaceholder = !priority && !isLoaded
  const blurData = showBlurPlaceholder ? generateBlurPlaceholder(computedWidth, computedHeight) : ''

  const handleLoad = () => {
    setIsLoaded(true)
  }

  const handleError = () => {
    logger.warn('Failed to load optimized image', {
      component: 'OptimizedImage',
      src: processedSrc,
      alt
    })
    setHasError(true)
  }

  // Fallback UI when load fails completely
  if (hasError && !fallbackSrc) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-neutral-100 text-neutral-400 border border-neutral-200 rounded-xl ${className}`}
        style={{ width: width || '100%', height: height || '100%', minHeight: '120px' }}
      >
        <span className="text-xl mb-1">⚠️</span>
        <span className="text-[10px] font-medium text-center px-2">Resim yüklenemedi</span>
      </div>
    )
  }

  return (
    <div className="relative w-full h-full overflow-hidden" style={{ aspectRatio: width && height ? `${width}/${height}` : 'auto' }}>
      {/* Visual blurred placeholder displayed for non-priority images until primary image loads */}
      {showBlurPlaceholder && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={blurData}
          alt="Yükleniyor..."
          className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-300 ${className}`}
          style={{ filter: 'blur(10px)' }}
        />
      )}

      <Image
        src={processedSrc}
        alt={alt}
        width={width}
        height={height}
        priority={priority}
        loading={priority ? undefined : (loading || 'lazy')}
        className={
          priority
            ? className
            : `transition-all duration-500 ${isLoaded ? 'opacity-100 scale-100' : 'opacity-0 scale-95'} ${className}`
        }
        sizes={sizes || '(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw'}
        unoptimized={unoptimized}
        onLoad={handleLoad}
        onError={handleError}
        {...rest}
      />
    </div>
  )
}
