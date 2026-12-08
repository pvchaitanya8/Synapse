import React, { useEffect, useRef } from 'react'
import { useSettingsStore } from '../store/settingsStore'

interface VoiceWaveformProps {
  analyserNode: AnalyserNode | null
  isActive: boolean
  width?: number
  height?: number
  barCount?: number
  className?: string
}

const BAR_COUNT_DEFAULT = 32
const TARGET_FPS = 30
const FRAME_INTERVAL = 1000 / TARGET_FPS

function VoiceWaveformComponent({
  analyserNode,
  isActive,
  width = 280,
  height = 64,
  barCount = BAR_COUNT_DEFAULT,
  className = '',
}: VoiceWaveformProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const animFrameRef = useRef<number>(0)
  const lastFrameTimeRef = useRef<number>(0)
  const dataArrayRef = useRef<Uint8Array<ArrayBuffer> | null>(null)
  const accentColorRef = useRef<string>('')
  const reduceMotion = useSettingsStore((s) => s.reduceMotion)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    const dpr = window.devicePixelRatio || 1
    canvas.width = width * dpr
    canvas.height = height * dpr
    canvas.style.width = `${width}px`
    canvas.style.height = `${height}px`
  }, [width, height])

  useEffect(() => {
    if (!isActive || !canvasRef.current) return

    const raw = getComputedStyle(canvasRef.current).getPropertyValue('--accent-blue-bright').trim()
    accentColorRef.current = raw || 'var(--accent-blue-bright)'
  }, [isActive])

  useEffect(() => {
    if (!isActive || !analyserNode || reduceMotion) return undefined

    function draw(timestamp: number) {
      const canvas = canvasRef.current
      if (!canvas || !analyserNode || !isActive) return

      const elapsed = timestamp - lastFrameTimeRef.current
      if (elapsed < FRAME_INTERVAL) {
        animFrameRef.current = requestAnimationFrame(draw)
        return
      }
      lastFrameTimeRef.current = timestamp

      const ctx = canvas.getContext('2d')
      if (!ctx) return

      if (!dataArrayRef.current || dataArrayRef.current.length !== analyserNode.frequencyBinCount) {
        dataArrayRef.current = new Uint8Array(analyserNode.frequencyBinCount)
      }

      analyserNode.getByteFrequencyData(dataArrayRef.current)

      const dpr = window.devicePixelRatio || 1
      const w = canvas.width / dpr
      const h = canvas.height / dpr

      ctx.clearRect(0, 0, canvas.width, canvas.height)

      const gap = 2
      const barWidth = (w - gap * (barCount - 1)) / barCount
      const binStep = Math.max(1, Math.floor(analyserNode.frequencyBinCount / barCount))
      const accentColor = accentColorRef.current

      for (let i = 0; i < barCount; i++) {
        const value = dataArrayRef.current[i * binStep] ?? 0
        const barHeight = Math.max(2, (value / 255) * h)
        const x = i * (barWidth + gap)
        const y = (h - barHeight) / 2

        ctx.fillStyle = accentColor
        ctx.globalAlpha = 0.6 + (value / 255) * 0.4
        ctx.beginPath()
        ctx.roundRect(x * dpr, y * dpr, barWidth * dpr, barHeight * dpr, 2 * dpr)
        ctx.fill()
      }

      ctx.globalAlpha = 1
      animFrameRef.current = requestAnimationFrame(draw)
    }

    lastFrameTimeRef.current = 0
    animFrameRef.current = requestAnimationFrame(draw)
    return () => {
      if (animFrameRef.current) {
        cancelAnimationFrame(animFrameRef.current)
        animFrameRef.current = 0
      }
    }
  }, [analyserNode, barCount, isActive, reduceMotion])

  useEffect(() => {
    if (isActive) return

    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height)
  }, [isActive])

  return (
    <canvas
      ref={canvasRef}
      className={`block rounded-[var(--radius-md)] ${className}`}
      style={{ background: 'var(--bg-surface-1)' }}
      aria-label="Voice waveform visualization"
      role="img"
    />
  )
}

const VoiceWaveform = React.memo(VoiceWaveformComponent)
export default VoiceWaveform
