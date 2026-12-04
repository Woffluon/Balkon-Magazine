'use client'

import React, { useRef, useState, useEffect, useCallback } from 'react'

interface ZoomContainerProps {
    children: React.ReactNode
    minScale?: number
    maxScale?: number
    onZoomChange?: (scale: number) => void
    disabled?: boolean
    locked?: boolean // If true, prevents interaction with children (e.g. page turning) even at scale 1
}

export interface ZoomContainerRef {
    zoomIn: () => void
    zoomOut: () => void
    reset: () => void
}

const ZoomContainerInner = React.forwardRef<ZoomContainerRef, ZoomContainerProps>(({
    children,
    minScale = 1,
    maxScale = 4,
    onZoomChange,
    disabled = false,
    locked = false
}, ref) => {
    const containerRef = useRef<HTMLDivElement>(null)
    const [scale, setScale] = useState(1)
    const [position, setPosition] = useState({ x: 0, y: 0 })
    const [isDragging, setIsDragging] = useState(false)

    // Refs for gesture tracking to avoid closure staleness in event listeners
    const stateRef = useRef({
        scale: 1,
        position: { x: 0, y: 0 },
        isDragging: false,
        startDragPosition: { x: 0, y: 0 },
        lastPosition: { x: 0, y: 0 },
        initialPinchDistance: null as number | null,
        initialScale: 1
    })

    // Sync stateRef with state
    useEffect(() => {
        stateRef.current.scale = scale
        stateRef.current.position = position
        stateRef.current.isDragging = isDragging
    }, [scale, position, isDragging])

    const clampPosition = useCallback((pos: { x: number; y: number }, currentScale: number) => {
        const el = containerRef.current
        if (!el) return pos

        const rect = el.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return pos

        const maxX = Math.max(0, (rect.width * (currentScale - 1)) / 2)
        const maxY = Math.max(0, (rect.height * (currentScale - 1)) / 2)

        return {
            x: Math.min(Math.max(pos.x, -maxX), maxX),
            y: Math.min(Math.max(pos.y, -maxY), maxY),
        }
    }, [])

    const updatePosition = useCallback((nextPos: { x: number; y: number }, currentScale = stateRef.current.scale) => {
        const clamped = clampPosition(nextPos, currentScale)
        stateRef.current.position = clamped
        setPosition(clamped)
        return clamped
    }, [clampPosition])

    // -- Helper to update scale and notify --
    const updateScale = useCallback((newScale: number) => {
        const clamped = Math.min(Math.max(newScale, minScale), maxScale)
        stateRef.current.scale = clamped
        setScale(clamped)
        updatePosition(stateRef.current.position, clamped)
        onZoomChange?.(clamped)
        return clamped
    }, [minScale, maxScale, onZoomChange, updatePosition])

    // -- Imperative Handle --
    React.useImperativeHandle(ref, () => ({
        zoomIn: () => updateScale(stateRef.current.scale + 0.5),
        zoomOut: () => updateScale(stateRef.current.scale - 0.5),
        reset: () => {
            stateRef.current.scale = 1
            stateRef.current.position = { x: 0, y: 0 }
            stateRef.current.isDragging = false
            setScale(1)
            setPosition({ x: 0, y: 0 })
            setIsDragging(false)
            onZoomChange?.(1)
        }
    }), [updateScale, onZoomChange])

    // -- Event Handlers (Non-React for Passive: false) --

    const handleWheel = useCallback((e: WheelEvent) => {
        if (disabled) return
        e.preventDefault()
        e.stopPropagation()

        const delta = -e.deltaY * 0.005
        const currentScale = stateRef.current.scale
        const newScale = currentScale + delta
        updateScale(newScale)
    }, [disabled, updateScale])

    const handleTouchStart = useCallback((e: TouchEvent) => {
        if (disabled) return

        if (e.touches.length === 2) {
            // Start Pinch
            const touch1 = e.touches[0]
            const touch2 = e.touches[1]
            const dist = Math.hypot(touch1.clientX - touch2.clientX, touch1.clientY - touch2.clientY)

            stateRef.current.initialPinchDistance = dist
            stateRef.current.initialScale = stateRef.current.scale

            // Always prevent default on pinch to stop browser zoom
            if (e.cancelable) {
                e.preventDefault()
                e.stopPropagation()
            }
        } else if (e.touches.length === 1) {
            // Start Pan (enabled if zoomed OR locked)
            const currentScale = stateRef.current.scale

            if (locked) {
                if (e.cancelable) e.stopPropagation() // Stop flipbook from seeing this
            } else {
                if (currentScale === 1) return // Let normal scroll/flip happen if not zoomed and not locked
            }

            stateRef.current.isDragging = true
            stateRef.current.startDragPosition = { x: e.touches[0].clientX, y: e.touches[0].clientY }
            stateRef.current.lastPosition = { ...stateRef.current.position }
            setIsDragging(true)

            // If we are dragging (zoomed or locked), prevent default to stop browser scroll
            if ((currentScale > 1 || locked) && e.cancelable) {
                e.preventDefault()
                e.stopPropagation()
            }
        }
    }, [disabled, locked])

    const handleTouchMove = useCallback((e: TouchEvent) => {
        if (disabled) return

        if (e.touches.length === 2 && stateRef.current.initialPinchDistance !== null) {
            // Pinching
            if (e.cancelable) {
                e.preventDefault()
                e.stopPropagation()
            }

            const touch1 = e.touches[0]
            const touch2 = e.touches[1]
            const dist = Math.hypot(touch1.clientX - touch2.clientX, touch1.clientY - touch2.clientY)

            const scaleChange = dist / stateRef.current.initialPinchDistance
            updateScale(stateRef.current.initialScale * scaleChange)

        } else if (e.touches.length === 1) {
            if (stateRef.current.isDragging) {
                // Panning
                if (e.cancelable) {
                    e.preventDefault()
                    e.stopPropagation()
                }

                const deltaX = e.touches[0].clientX - stateRef.current.startDragPosition.x
                const deltaY = e.touches[0].clientY - stateRef.current.startDragPosition.y

                updatePosition({
                    x: stateRef.current.lastPosition.x + deltaX,
                    y: stateRef.current.lastPosition.y + deltaY
                })
            }
        }
    }, [disabled, updatePosition, updateScale])

    const handleTouchEnd = useCallback(() => {
        stateRef.current.isDragging = false
        stateRef.current.initialPinchDistance = null
        setIsDragging(false)
    }, [])

    // -- Bind Listeners --
    useEffect(() => {
        const el = containerRef.current
        if (!el) return

        // Use non-passive listeners to allow preventDefault()
        // and capture: true to intercept events before they reach the flipbook
        const options = { passive: false, capture: true }

        el.addEventListener('wheel', handleWheel, options)
        el.addEventListener('touchstart', handleTouchStart, options)
        el.addEventListener('touchmove', handleTouchMove, options)
        el.addEventListener('touchend', handleTouchEnd, options)
        el.addEventListener('touchcancel', handleTouchEnd, options)

        return () => {
            el.removeEventListener('wheel', handleWheel, true)
            el.removeEventListener('touchstart', handleTouchStart, true)
            el.removeEventListener('touchmove', handleTouchMove, true)
            el.removeEventListener('touchend', handleTouchEnd, true)
            el.removeEventListener('touchcancel', handleTouchEnd, true)
        }
    }, [handleWheel, handleTouchStart, handleTouchMove, handleTouchEnd])

    // Window mouse drag tracking so cursor leaving container doesn't get stuck
    useEffect(() => {
        if (!isDragging) return

        const handleWindowMouseMove = (e: MouseEvent) => {
            if (!stateRef.current.isDragging) return
            e.preventDefault()

            const deltaX = e.clientX - stateRef.current.startDragPosition.x
            const deltaY = e.clientY - stateRef.current.startDragPosition.y

            updatePosition({
                x: stateRef.current.lastPosition.x + deltaX,
                y: stateRef.current.lastPosition.y + deltaY
            })
        }

        const handleWindowMouseUp = () => {
            if (stateRef.current.isDragging) {
                stateRef.current.isDragging = false
                setIsDragging(false)
            }
        }

        window.addEventListener('mousemove', handleWindowMouseMove)
        window.addEventListener('mouseup', handleWindowMouseUp)

        return () => {
            window.removeEventListener('mousemove', handleWindowMouseMove)
            window.removeEventListener('mouseup', handleWindowMouseUp)
        }
    }, [isDragging, updatePosition])

    // Reset context
    useEffect(() => {
        if (disabled) {
            stateRef.current.scale = 1
            stateRef.current.position = { x: 0, y: 0 }
            stateRef.current.isDragging = false
            setScale(1)
            setPosition({ x: 0, y: 0 })
            setIsDragging(false)
            onZoomChange?.(1)
        }
    }, [disabled, onZoomChange])

    // Auto-reset position if scale goes back to 1
    useEffect(() => {
        if (scale === 1 && !locked) {
            stateRef.current.position = { x: 0, y: 0 }
            setPosition({ x: 0, y: 0 })
        }
    }, [scale, locked])

    const handleMouseDown = (e: React.MouseEvent) => {
        if (disabled) return

        // If locked, prevent default to stop page flip, but allow dragging logic below
        if (!locked && stateRef.current.scale === 1) {
            return
        }

        // Prevent default for dragging
        e.preventDefault()
        e.stopPropagation()

        stateRef.current.isDragging = true
        stateRef.current.startDragPosition = { x: e.clientX, y: e.clientY }
        stateRef.current.lastPosition = { ...stateRef.current.position }
        setIsDragging(true)
    }

    return (
        <div
            ref={containerRef}
            className={`relative w-full h-full overflow-hidden ${locked || scale > 1 ? 'touch-none' : ''}`}
            // Use Capture phase for MouseDown to intercept before children
            onMouseDownCapture={handleMouseDown}
            style={{
                cursor: scale > 1 || locked ? (isDragging ? 'grabbing' : 'grab') : 'auto'
            }}
        >
            <div
                style={{
                    // Use translate3d for GPU acceleration
                    transform: `translate3d(${position.x}px, ${position.y}px, 0) scale(${scale})`,
                    transformOrigin: 'center center',
                    transition: isDragging ? 'none' : 'transform 0.1s ease-out',
                    width: '100%',
                    height: '100%',
                    backfaceVisibility: 'hidden',
                    perspective: 1000,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center'
                }}
            >
                {children}
            </div>
        </div>
    )
})

ZoomContainerInner.displayName = 'ZoomContainer'

export const ZoomContainer = React.memo(ZoomContainerInner)
ZoomContainer.displayName = 'ZoomContainer'
