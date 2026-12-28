import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

export type SelectionJourneyRequest = {
  key: number
  nodeId: string
  color: string
  symbol: string
  start: { x: number; y: number }
}

type Props = {
  journey?: SelectionJourneyRequest
  onArrive: (journey: SelectionJourneyRequest) => void
  onDone: (key: number) => void
}

const TRAVEL_MS = 1000
const TOTAL_MS = 1500
const PARTICLE_COUNT = 118

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2)

const mulberry32 = (seed: number) => {
  let state = seed | 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const hexToRgb = (hex: string) => {
  const normalized = hex.replace('#', '')
  const value = parseInt(normalized.length === 3
    ? normalized.split('').map((char) => char + char).join('')
    : normalized, 16)
  return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 }
}

const makeSoftSprite = (inner: string, mid: string) => {
  const canvas = document.createElement('canvas')
  canvas.width = 64
  canvas.height = 64
  const ctx = canvas.getContext('2d')!
  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32)
  gradient.addColorStop(0, inner)
  gradient.addColorStop(0.32, mid)
  gradient.addColorStop(1, 'rgba(0, 0, 0, 0)')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, 64, 64)
  return canvas
}

type Particle = {
  spawn: number
  travelScale: number
  lateral: number
  size: number
  alphaScale: number
  driftSpeed: number
  phase: number
  twinkleSpeed: number
  white: boolean
  mote: boolean
}

export default function SelectionJourney({ journey, onArrive, onDone }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const callbacksRef = useRef({ onArrive, onDone })
  useEffect(() => {
    callbacksRef.current = { onArrive, onDone }
  })
  const journeyKey = journey?.key

  useEffect(() => {
    if (!journey || journeyKey === undefined) return
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const arriveTimer = window.setTimeout(() => callbacksRef.current.onArrive(journey), 40)
      const doneTimer = window.setTimeout(() => callbacksRef.current.onDone(journey.key), 160)
      return () => {
        window.clearTimeout(arriveTimer)
        window.clearTimeout(doneTimer)
      }
    }

    const viewportWidth = window.innerWidth
    const viewportHeight = window.innerHeight
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.round(viewportWidth * dpr)
    canvas.height = Math.round(viewportHeight * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    const start = journey.start
    let mode: 'side' | 'bottom' = window.matchMedia('(min-width: 860px), (orientation: landscape)').matches ? 'side' : 'bottom'
    let target = mode === 'side'
      ? { x: viewportWidth, y: start.y }
      : { x: start.x, y: viewportHeight }
    const drawer = document.querySelector<HTMLElement>('.node-drawer')
    if (drawer) {
      const rect = drawer.getBoundingClientRect()
      if (drawer.classList.contains('side-drawer')) {
        mode = 'side'
        target = { x: rect.left + 3, y: clamp(start.y, rect.top + 42, rect.bottom - 42) }
      } else {
        mode = 'bottom'
        target = { x: clamp(start.x, rect.left + 42, rect.right - 42), y: rect.top + 3 }
      }
    }

    const dx = target.x - start.x
    const dy = target.y - start.y
    const distance = Math.hypot(dx, dy) || 1
    let perpX = -dy / distance
    let perpY = dx / distance
    if (mode === 'side') {
      if (perpY > 0) {
        perpX = -perpX
        perpY = -perpY
      }
    } else {
      const midX = (start.x + target.x) / 2
      if (perpX * (viewportWidth / 2 - midX) < 0) {
        perpX = -perpX
        perpY = -perpY
      }
    }
    const bow = clamp(distance * 0.18, 26, 150)
    const control = {
      x: (start.x + target.x) / 2 + perpX * bow,
      y: (start.y + target.y) / 2 + perpY * bow - (mode === 'side' ? distance * 0.045 : 0),
    }

    const { r, g, b } = hexToRgb(journey.color)
    const colorSprite = makeSoftSprite(
      'rgba(255, 255, 255, 0.85)',
      `rgba(${r}, ${g}, ${b}, 0.5)`,
    )
    const whiteSprite = makeSoftSprite('rgba(255, 255, 255, 0.9)', 'rgba(226, 238, 255, 0.42)')

    const random = mulberry32(journey.key * 7919 + 101)
    const particles: Particle[] = Array.from({ length: PARTICLE_COUNT }, (_, index) => {
      const mote = index % 9 === 0
      return {
        spawn: Math.pow(random(), 1.55) * 340,
        travelScale: mote ? 1.14 : 0.94 + random() * 0.14,
        lateral: (random() + random() + random()) / 1.5 - 1,
        size: (0.8 + Math.pow(random(), 2) * 2.1) * (mote ? 1.9 : 1),
        alphaScale: mote ? 0.5 : 0.72 + random() * 0.28,
        driftSpeed: 0.7 + random() * 0.9,
        phase: random() * Math.PI * 2,
        twinkleSpeed: 0.006 + random() * 0.01,
        white: random() < 0.22,
        mote,
      }
    })

    const pointAt = (e: number) => {
      const inv = 1 - e
      return {
        x: inv * inv * start.x + 2 * inv * e * control.x + e * e * target.x,
        y: inv * inv * start.y + 2 * inv * e * control.y + e * e * target.y,
      }
    }

    let frame = 0
    let arrived = false
    const startedAt = performance.now()
    const tick = (now: number) => {
      const elapsed = now - startedAt
      ctx.clearRect(0, 0, viewportWidth, viewportHeight)
      ctx.globalCompositeOperation = 'lighter'
      for (const particle of particles) {
        const local = (elapsed - particle.spawn) / (TRAVEL_MS * particle.travelScale)
        if (local <= 0 || local >= 1.05) continue
        const progress = clamp(local, 0, 1)
        const eased = easeInOut(progress)
        const point = pointAt(eased)
        const ahead = pointAt(Math.min(1, eased + 0.012))
        const tangentX = ahead.x - point.x
        const tangentY = ahead.y - point.y
        const tangentLength = Math.hypot(tangentX, tangentY) || 1
        const normalX = -tangentY / tangentLength
        const normalY = tangentX / tangentLength
        const spread = Math.sin(Math.PI * Math.min(1, eased * 1.12)) * (1 - eased * 0.52) * 15
        const drift = Math.sin(now * 0.0016 * particle.driftSpeed + particle.phase) * 3.2
        const offset = particle.lateral * spread + drift * (0.4 + eased)
        const x = point.x + normalX * offset
        const y = point.y + normalY * offset
        const fadeIn = clamp(local / 0.12, 0, 1)
        const fadeOut = clamp((1 - local) / 0.13, 0, 1)
        const twinkle = 0.72 + 0.28 * Math.sin(now * particle.twinkleSpeed + particle.phase)
        const alpha = fadeIn * fadeOut * twinkle * particle.alphaScale
        if (alpha <= 0.012) continue
        if (!particle.mote) {
          const tailLength = 5 + eased * 15
          ctx.globalAlpha = alpha * 0.38
          ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 1)`
          ctx.lineWidth = Math.max(0.6, particle.size * 0.5)
          ctx.lineCap = 'round'
          ctx.beginPath()
          ctx.moveTo(x - (tangentX / tangentLength) * tailLength, y - (tangentY / tangentLength) * tailLength)
          ctx.lineTo(x, y)
          ctx.stroke()
        }
        const drawSize = particle.size * (0.72 + eased * 0.5) * 6.4
        ctx.globalAlpha = alpha
        ctx.drawImage(particle.white ? whiteSprite : colorSprite, x - drawSize / 2, y - drawSize / 2, drawSize, drawSize)
      }
      ctx.globalAlpha = 1
      ctx.globalCompositeOperation = 'source-over'
      if (!arrived && elapsed >= TRAVEL_MS) {
        arrived = true
        callbacksRef.current.onArrive(journey)
      }
      if (elapsed < TOTAL_MS) {
        frame = window.requestAnimationFrame(tick)
      } else {
        ctx.clearRect(0, 0, viewportWidth, viewportHeight)
        callbacksRef.current.onDone(journey.key)
      }
    }
    frame = window.requestAnimationFrame(tick)
    return () => {
      window.cancelAnimationFrame(frame)
      ctx.clearRect(0, 0, viewportWidth, viewportHeight)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [journeyKey])

  if (!journey) return null
  return createPortal(
    <canvas ref={canvasRef} className="selection-journey-layer" aria-hidden="true" />,
    document.body,
  )
}
