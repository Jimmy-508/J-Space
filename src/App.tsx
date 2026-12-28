import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { AudioManager } from './audio/AudioManager'
import { clearBackgroundMusic, loadBackgroundMusic, saveBackgroundMusic } from './audio/audioStorage'
import NodeForm from './components/NodeForm'
import RelationForm from './components/RelationForm'
import SelectionJourney, { type SelectionJourneyRequest } from './components/SelectionJourney'
import SummonControls from './components/SummonControls'
import { NODE_TYPE_LABELS } from './constants/nodeTypes'
import { normalizedToCoverViewport } from './gesture/coordinateTransform'
import { getFistGrip } from './gesture/gestureDetector'
import { GestureStateMachine } from './gesture/gestureStateMachine'
import { HandTrackingSession } from './gesture/handTracking'
import { firestoreKnowledgeRepository } from './repository/firestoreKnowledgeRepository'
import { knowledgeRepository } from './repository/knowledgeRepository'
import KnowledgeGraph3D from './scene/KnowledgeGraph3D'
import type { ImageViewerLoadState } from './scene/ImageContentViewer'
import {
  DEFAULT_CUSTOM_NEBULA,
  DEFAULT_NEBULA_PRESET,
  NEBULA_THEMES,
  getActiveNebulaTheme,
  type CustomNebulaTheme,
  type NebulaPresetId,
} from './scene/nebulaThemes'
import NodeHUD from './scene/NodeHUD'
import type { KnowledgeData, KnowledgeLink, KnowledgeNode } from './types/knowledge'
import { SUMMON_NODE, SUMMON_NODE_ID, isSystemNode } from './system/systemNodes'
import { createSummonStars, type SummonStar } from './summon/summonUtils'
import { getSafeExternalUrl, openExternalLink } from './utils/navigation'
import type { GestureStatus, TrackedHand } from './gesture/gestureTypes'
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth'
import { auth } from './firebase'

const emptyGestureStatus = (enabled = false): GestureStatus => ({
  enabled,
  cameraStatus: enabled ? 'requesting' : 'idle',
  handsDetected: 0,
  activeGesture: 'none',
  zoomDelta: 0,
  panDelta: { x: 0, y: 0 },
  rotateDelta: { x: 0, y: 0 },
})

const handConnections = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [0, 9], [9, 10], [10, 11], [11, 12],
  [0, 13], [13, 14], [14, 15], [15, 16],
  [0, 17], [17, 18], [18, 19], [19, 20],
  [5, 9], [9, 13], [13, 17],
]

type ScreenPoint = { x: number; y: number }

const distance2d = (a: ScreenPoint, b: ScreenPoint) => Math.hypot(a.x - b.x, a.y - b.y)

const createStarPoints = (center: ScreenPoint, outerRadius: number, innerRadius: number) =>
  Array.from({ length: 16 }, (_, index) => {
    const angle = -Math.PI / 2 + (index / 16) * Math.PI * 2
    const radius = index % 2 === 0 ? outerRadius : innerRadius
    return `${center.x + Math.cos(angle) * radius},${center.y + Math.sin(angle) * radius}`
  }).join(' ')

type SelectionSource = 'touch' | 'mouse' | 'pointerGesture' | 'search' | 'relation' | undefined
type AppMode = 'universe' | 'transition-to-summon' | 'summon' | 'transition-to-universe'
type TransitionTitle = 'summon' | 'universe' | null
type SummonStage = 'setup' | 'deploying' | 'drawing'
const SELECT_SOUND_URL = `${import.meta.env.BASE_URL}audio/03_select_confirm.wav`
const SUMMON_CHARGE_SOUND_URL = `${import.meta.env.BASE_URL}audio/05_burst_charge.wav`
const SUMMON_SHATTER_SOUND_URL = `${import.meta.env.BASE_URL}audio/04_compound_shatter.wav`
const SETTINGS_KEY = 'j-space-settings'
const ADMIN_UID = 'x5fcAreao0OaxqWp56p1gAf17hf2'
const GESTURE_UI_DWELL_MS = 720
const GESTURE_UI_COOLDOWN_MS = 1000

type AppSettings = {
  musicVolume: number
  sfxVolume: number
  backgroundMusicName?: string
  hasBackgroundMusic?: boolean
  musicVolumeTouched?: boolean
  selectedNebulaPreset: NebulaPresetId | 'custom'
  customNebulaColors: Pick<CustomNebulaTheme, 'primary' | 'secondary' | 'accent'>
  customNebulaBrightness: number
  customNebulaOpacity: number
}

const defaultSettings = (): AppSettings => ({
  musicVolume: 0,
  sfxVolume: 0,
  selectedNebulaPreset: DEFAULT_NEBULA_PRESET,
  customNebulaColors: {
    primary: DEFAULT_CUSTOM_NEBULA.primary,
    secondary: DEFAULT_CUSTOM_NEBULA.secondary,
    accent: DEFAULT_CUSTOM_NEBULA.accent,
  },
  customNebulaBrightness: DEFAULT_CUSTOM_NEBULA.brightness,
  customNebulaOpacity: DEFAULT_CUSTOM_NEBULA.opacity,
})

const isNebulaPreset = (value: unknown): value is NebulaPresetId | 'custom' =>
  value === 'custom' || NEBULA_THEMES.some((theme) => theme.id === value)

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

const getRangePercent = (value: number, min: number, max: number) =>
  `${((value - min) / (max - min)) * 100}%`

const resolvePublicAssetUrl = (url: string) => {
  if (/^(https?:|data:|blob:|\/\/)/i.test(url)) return url
  const base = import.meta.env.BASE_URL || '/'
  const basePath = base.endsWith('/') ? base : `${base}/`
  return `${basePath}${url.replace(/^\/+/, '')}`
}

const getViewportOrientation = () => {
  if (typeof window === 'undefined') return 'portrait'
  return window.innerWidth > window.innerHeight ? 'landscape' : 'portrait'
}

const isTouchOrientationResetDevice = () => {
  if (typeof window === 'undefined') return false
  return window.matchMedia('(hover: none) and (pointer: coarse)').matches
}

const loadSettings = (): AppSettings => {
  const defaults = defaultSettings()
  if (typeof localStorage === 'undefined') return defaults
  try {
    const saved = localStorage.getItem(SETTINGS_KEY)
    if (!saved) return defaults
    const parsed = JSON.parse(saved) as Partial<AppSettings>
    const customColors = parsed.customNebulaColors ?? defaults.customNebulaColors
    const selectedNebulaPreset = isNebulaPreset(parsed.selectedNebulaPreset)
      ? parsed.selectedNebulaPreset
      : DEFAULT_NEBULA_PRESET
    return {
      musicVolume: typeof parsed.musicVolume === 'number' && Number.isFinite(parsed.musicVolume) ? clamp(parsed.musicVolume, 0, 100) : defaults.musicVolume,
      sfxVolume: typeof parsed.sfxVolume === 'number' && Number.isFinite(parsed.sfxVolume) ? clamp(parsed.sfxVolume, 0, 100) : defaults.sfxVolume,
      backgroundMusicName: parsed.backgroundMusicName,
      hasBackgroundMusic: parsed.hasBackgroundMusic ?? !!parsed.backgroundMusicName,
      musicVolumeTouched: parsed.musicVolumeTouched ?? false,
      selectedNebulaPreset,
      customNebulaColors: {
        primary: customColors.primary ?? DEFAULT_CUSTOM_NEBULA.primary,
        secondary: customColors.secondary ?? DEFAULT_CUSTOM_NEBULA.secondary,
        accent: customColors.accent ?? DEFAULT_CUSTOM_NEBULA.accent,
      },
      customNebulaBrightness: clamp(parsed.customNebulaBrightness ?? DEFAULT_CUSTOM_NEBULA.brightness, 0, 1),
      customNebulaOpacity: clamp(parsed.customNebulaOpacity ?? DEFAULT_CUSTOM_NEBULA.opacity, 0, 1),
    }
  } catch {
    return defaults
  }
}

const createKnowledgeNode = (node: Omit<KnowledgeNode, 'id' | 'createdAt' | 'updatedAt'>): KnowledgeNode => {
  const timestamp = new Date().toISOString()
  return {
    ...node,
    id: crypto.randomUUID(),
    createdAt: timestamp,
    updatedAt: timestamp,
  }
}

const updateKnowledgeNode = (
  node: KnowledgeNode,
  patch: Partial<Omit<KnowledgeNode, 'id' | 'createdAt'>>,
): KnowledgeNode => ({
  ...node,
  ...patch,
  updatedAt: new Date().toISOString(),
})

const createKnowledgeLink = (link: Omit<KnowledgeLink, 'id'>): KnowledgeLink => ({
  ...link,
  id: crypto.randomUUID(),
})

const getFirebaseErrorText = (error: unknown, fallback: string) => {
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
    return error.code
  }
  if (error instanceof Error) return error.message
  return fallback
}

// Deterministic per-particle randoms for the absorption plasma field:
// stable across frames (seeded by particle index), so each mote keeps
// its own size / speed / lane / turbulence phase instead of flickering.
const plasmaRand = (index: number, salt: number) => {
  const value = Math.sin(index * 127.1 + salt * 311.7) * 43758.5453
  return value - Math.floor(value)
}

function HandEnergyOverlay({
  hands,
  status,
  videoSize,
  viewportSize,
  uiDwellActive,
  uiDwellProgress,
  summonEnergyTarget,
  summonEnergyActive,
}: {
  hands: TrackedHand[]
  status: GestureStatus
  videoSize: { width: number; height: number }
  viewportSize: { width: number; height: number }
  uiDwellActive: boolean
  uiDwellProgress: number
  summonEnergyTarget?: ScreenPoint
  summonEnergyActive?: boolean
}) {
  const cursorTrailsRef = useRef(new Map<string, ScreenPoint[]>())
  const chargeStartedAtRef = useRef<number | undefined>(undefined)
  const previousSummonHandsRef = useRef<Array<{ id: string; point: ScreenPoint; target: ScreenPoint }>>([])
  const collapseTimerRef = useRef<number | undefined>(undefined)
  const [collapseHands, setCollapseHands] = useState<Array<{ id: string; point: ScreenPoint; target: ScreenPoint; nonce: number }>>([])
  const [summonFlowTime, setSummonFlowTime] = useState(0)
  useEffect(() => {
    if (!summonEnergyActive || !summonEnergyTarget) {
      chargeStartedAtRef.current = undefined
      setSummonFlowTime(0)
      return
    }
    let frame = 0
    const tick = () => {
      const now = performance.now() * 0.001
      chargeStartedAtRef.current ??= now
      setSummonFlowTime(now - chargeStartedAtRef.current)
      frame = window.requestAnimationFrame(tick)
    }
    frame = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(frame)
  }, [summonEnergyActive, summonEnergyTarget])
  useEffect(() => () => {
    if (collapseTimerRef.current !== undefined) window.clearTimeout(collapseTimerRef.current)
  }, [])
  const handsReady = status.enabled && status.cameraStatus === 'ready'
  const activeIds = new Set([...(status.zoomHands ?? []), ...(status.panHands ?? []), status.pointerHand, status.rotationHand].filter(Boolean) as string[])
  const pointerIds = new Set(status.pointerHand ? [status.pointerHand] : [])
  for (const id of cursorTrailsRef.current.keys()) {
    if (!pointerIds.has(id)) cursorTrailsRef.current.delete(id)
  }
  const pointerCursors = status.activeGesture === 'pointer' && status.pointerHand && status.pointerPoint ? [{
    id: status.pointerHand,
    pointerPoint: status.pointerPoint,
  }].map(({ id, pointerPoint }) => {
    const fingertip = normalizedToCoverViewport(pointerPoint, videoSize, viewportSize, true)
    const trail = cursorTrailsRef.current.get(id) ?? []
    const latest = trail[0]
    if (!latest || distance2d(latest, fingertip) > 1.15) {
      trail.unshift(fingertip)
    } else {
      trail[0] = fingertip
      if (trail.length > 1) trail.pop()
    }
    trail.length = Math.min(trail.length, 10)
    cursorTrailsRef.current.set(id, trail)
    return { id, point: fingertip, trail: [...trail] }
  }) : []
  const summonEnergyHands = summonEnergyActive && summonEnergyTarget
    ? hands.filter((hand) => hand.gesture === 'fist' || hand.gesture === 'fistWithIndex').map((hand) => {
      const palm = hand.landmarks[9] ?? hand.landmarks[0]
      return {
        id: hand.id,
        point: normalizedToCoverViewport(palm, videoSize, viewportSize, true),
      }
    })
    : []
  const summonHandSignature = summonEnergyHands.map((hand) => `${hand.id}:${Math.round(hand.point.x)},${Math.round(hand.point.y)}`).join('|')
  useEffect(() => {
    if (!handsReady) {
      cursorTrailsRef.current.clear()
      previousSummonHandsRef.current = []
      setCollapseHands((current) => current.length ? [] : current)
      return
    }
    if (summonEnergyHands.length && summonEnergyTarget) {
      previousSummonHandsRef.current = summonEnergyHands.map((hand) => ({
        ...hand,
        target: summonEnergyTarget,
      }))
      return
    }
    if (!previousSummonHandsRef.current.length) return
    const previousHands = previousSummonHandsRef.current
    previousSummonHandsRef.current = []
    setCollapseHands(previousHands.map((hand) => ({ ...hand, nonce: performance.now() })))
    if (collapseTimerRef.current !== undefined) window.clearTimeout(collapseTimerRef.current)
    collapseTimerRef.current = window.setTimeout(() => {
      setCollapseHands([])
      collapseTimerRef.current = undefined
    }, 420)
  }, [handsReady, summonEnergyActive, summonEnergyTarget, summonHandSignature, summonEnergyHands])
  const hiddenHandIds = new Set([...summonEnergyHands.map((hand) => hand.id), ...collapseHands.map((hand) => hand.id)])
  if (!handsReady) return null

  return createPortal(
      <svg
        className="hand-energy-layer"
        viewBox={`0 0 ${viewportSize.width} ${viewportSize.height}`}
        aria-hidden="true"
      >
      {hands.map((hand) => {
        if (hiddenHandIds.has(hand.id)) return null
        const active = activeIds.has(hand.id)
        const points = hand.landmarks.map((point) => normalizedToCoverViewport(point, videoSize, viewportSize, true))
        return (
          <g key={hand.id} className={`hand-energy ${active ? 'active' : ''} ${hand.gesture}`}>
            {handConnections.map(([from, to]) => points[from] && points[to] ? (
              <line
                key={`${from}-${to}`}
                x1={points[from].x}
                y1={points[from].y}
                x2={points[to].x}
                y2={points[to].y}
              />
            ) : null)}
            {points.map((point, index) => (
              <circle key={index} cx={point.x} cy={point.y} r={active ? 4.4 : 3.1} />
            ))}
          </g>
        )
      })}
      {summonEnergyHands.map((hand, handIndex) => {
        const target = summonEnergyTarget!
        const dx = hand.point.x - target.x
        const dy = hand.point.y - target.y
        const length = Math.hypot(dx, dy)
        const nx = length ? -dy / length : 0
        const ny = length ? dx / length : 0
        const ux = length ? dx / length : 0
        const uy = length ? dy / length : 0
        const bend = (length * 0.16 + 52 + handIndex * 18) * (handIndex % 2 ? -1 : 1)
        const midX = (hand.point.x + target.x) / 2 + nx * bend
        const midY = (hand.point.y + target.y) / 2 + ny * bend
        const power = Math.min(1, summonFlowTime / 2.4)
        const sample = (t: number, lane = 0) => {
          const eased = 1 - Math.pow(1 - t, 2.15)
          const baseX = (1 - eased) * (1 - eased) * target.x + 2 * (1 - eased) * eased * midX + eased * eased * hand.point.x
          const baseY = (1 - eased) * (1 - eased) * target.y + 2 * (1 - eased) * eased * midY + eased * eased * hand.point.y
          const spiral = Math.max(0, (t - 0.58) / 0.42)
          const sourceSpread = Math.max(0, 1 - t / 0.28)
          const lanePhase = lane * 1.83 + summonFlowTime * (6.5 + power * 6)
          const orbit = Math.sin(t * 18 + lanePhase) + Math.sin(t * 37 + lanePhase * 0.42) * 0.34
          const swirl = (sourceSpread * (24 + lane % 5 * 6) + spiral * (58 * (1 - spiral) + 9)) * orbit
          const sink = spiral * spiral * (18 + (lane % 4) * 4)
          return {
            x: baseX + nx * swirl + ux * sink - ux * sourceSpread * (8 + (lane % 4) * 3),
            y: baseY + ny * swirl + uy * sink - uy * sourceSpread * (8 + (lane % 4) * 3),
          }
        }
        // Clean centerline of the flow (same easing + quadratic bezier as
        // sample(), without the lane swirl) carrying the plasma band.
        const bandPoint = (t: number) => {
          const eased = 1 - Math.pow(1 - t, 2.15)
          return {
            x: (1 - eased) * (1 - eased) * target.x + 2 * (1 - eased) * eased * midX + eased * eased * hand.point.x,
            y: (1 - eased) * (1 - eased) * target.y + 2 * (1 - eased) * eased * midY + eased * eased * hand.point.y,
          }
        }
        const bandWidth = (t: number) => (30 * (1 - t) + 4.5) * (0.5 + power * 0.5)
        // Streaks / motes hug the band centerline (blended from their wide
        // swirl sample) so the flow reads as one plasma river, not sparks.
        const hugBand = (point: { x: number; y: number }, t: number, keep: number) => {
          const center = bandPoint(t)
          return { x: center.x + (point.x - center.x) * keep, y: center.y + (point.y - center.y) * keep }
        }
        // Particle scatter around the flow centreline: a seeded lateral
        // lane plus two-frequency turbulence whose envelope bulges
        // mid-stream and dies at both ends, while the lane itself
        // converges toward the horizon - torn stellar matter being
        // funnelled in, not a ribbon sliding along a track.
        const flowScatter = (t: number, seedLane: number, seedPhase: number, widthScale: number) => {
          const center = bandPoint(t)
          const ahead = bandPoint(Math.min(1, t + 0.012))
          let tx = ahead.x - center.x
          let ty = ahead.y - center.y
          const tl = Math.hypot(tx, ty) || 1
          tx /= tl
          ty /= tl
          const halfWidth = bandWidth(t) * widthScale
          const turbEnvelope = Math.pow(Math.sin(Math.PI * Math.min(1, t * 1.12)), 0.8)
          const turb = (
            Math.sin(t * 26 + seedPhase * 12.56 + summonFlowTime * (2.2 + seedLane * 2.6))
            + Math.sin(t * 49 + seedLane * 21 + summonFlowTime * 4.3) * 0.38
          ) * halfWidth * 0.5 * turbEnvelope
          const lateral = (seedLane * 2 - 1) * halfWidth * (1 - t * 0.38) + turb * (1 - t * 0.5)
          return { x: center.x - ty * lateral, y: center.y + tx * lateral }
        }
        // Temperature ramp along the flow: star gold -> amber -> white-hot.
        const flowColor = (t: number) => `rgb(255, ${Math.round(196 + 52 * t)}, ${Math.round(84 + 140 * t * t)})`
        const bandGradientId = `summon-plasma-${hand.id}`
        return (
          <g key={`summon-absorption-${hand.id}`} className="summon-absorption">
            <defs>
              {Array.from({ length: 6 }).map((_, bucket) => {
                const bucketColor = flowColor(bucket / 5)
                return (
                  <radialGradient key={bucket} id={`${bandGradientId}-dot-${bucket}`}>
                    <stop offset="0%" stopColor={bucket >= 4 ? '#fffdf4' : '#fff3d0'} />
                    <stop offset="26%" stopColor={bucketColor} stopOpacity="0.9" />
                    <stop offset="58%" stopColor={bucketColor} stopOpacity="0.32" />
                    <stop offset="100%" stopColor={bucketColor} stopOpacity="0" />
                  </radialGradient>
                )
              })}
              <radialGradient id={`${bandGradientId}-sink`}>
                <stop offset="0%" stopColor="#fffdf6" />
                <stop offset="35%" stopColor="#ffe9b0" />
                <stop offset="100%" stopColor="rgba(255, 214, 120, 0)" />
              </radialGradient>
            </defs>
            {/* Plasma particle field (replaces the smooth band paths):
                the flow is torn stellar matter, not a ribbon. Two
                populations share the centreline - slow fat embers for
                volume, fast dense sparks that heat up and converge on
                the horizon - every particle with its own seeded size,
                speed and turbulence phase, drawn as soft-falloff glow
                dots in temperature buckets along the fall. */}
            {Array.from({ length: 34 }).map((_, index) => {
              const rSpeed = plasmaRand(index, 11)
              const rPhase = plasmaRand(index, 12)
              const rLane = plasmaRand(index, 13)
              const rSize = plasmaRand(index, 14)
              const speed = 0.1 + rSpeed * 0.13 + power * 0.1
              const t = (summonFlowTime * speed + rPhase + handIndex * 0.23) % 1
              const point = flowScatter(t, rLane, rPhase, 0.85 + power * 0.35)
              const coreR = (1.7 + rSize * 3) * (0.7 + 0.6 * t) * (0.8 + power * 0.35)
              const bucket = Math.min(5, Math.floor(t * 6))
              const fadeIn = Math.min(1, t / 0.06)
              const merge = t > 0.92 ? Math.max(0, (1 - t) / 0.08) : 1
              const opacity = fadeIn * merge * Math.min(1, (0.2 + t * 0.34 + power * 0.18) * (0.6 + rSpeed * 0.4))
              return (
                <circle
                  key={`ember-${index}`}
                  className="summon-plasma-particle"
                  cx={point.x}
                  cy={point.y}
                  r={coreR * 3.1}
                  fill={`url(#${bandGradientId}-dot-${bucket})`}
                  opacity={opacity}
                />
              )
            })}
            {Array.from({ length: 150 }).map((_, index) => {
              const rSpeed = plasmaRand(index, 1)
              const rPhase = plasmaRand(index, 2)
              const rLane = plasmaRand(index, 3)
              const rSize = plasmaRand(index, 4)
              const speed = 0.2 + rSpeed * 0.26 + power * 0.16
              const t = (summonFlowTime * speed + rPhase + handIndex * 0.17) % 1
              const point = flowScatter(t, rLane, rPhase, 0.52 + power * 0.3)
              const coreR = (0.7 + Math.pow(rSize, 2) * 2.6) * (0.6 + 0.85 * t) * (0.75 + power * 0.45)
              const bucket = Math.min(5, Math.floor(t * 6))
              const fadeIn = Math.min(1, t / 0.05)
              const merge = t > 0.93 ? Math.max(0, (1 - t) / 0.07) : 1
              const opacity = fadeIn * merge * Math.min(1, (0.34 + t * 0.5 + power * 0.26) * (0.55 + rSpeed * 0.45))
              const glow = (
                <circle
                  key={`spark-${index}`}
                  className="summon-plasma-particle"
                  cx={point.x}
                  cy={point.y}
                  r={coreR * 3.4}
                  fill={`url(#${bandGradientId}-dot-${bucket})`}
                  opacity={opacity}
                />
              )
              if (rSize <= 0.7) return glow
              return [
                glow,
                <circle
                  key={`spark-core-${index}`}
                  className="summon-plasma-particle"
                  cx={point.x}
                  cy={point.y}
                  r={coreR * 0.55}
                  fill="#fff8ea"
                  opacity={opacity * 0.85}
                />,
              ]
            })}
            <g className="summon-source-drain" transform={`translate(${target.x} ${target.y}) rotate(${Math.atan2(dy, dx) * 180 / Math.PI}) scale(${1 + power * 0.5} 1)`}>
              <path className="summon-source-tear tear-a" d={`M ${-18 + power * 4} -10 C 5 ${-28 - power * 8}, ${42 + power * 18} -14, ${72 + power * 22} -2 C ${41 + power * 13} ${14 + power * 5}, 8 ${19 + power * 7}, ${-18 + power * 4} 8 Z`} />
              <path className="summon-source-tear tear-b" d={`M ${18 + power * 8} -21 C ${42 + power * 13} -32, ${74 + power * 20} -24, ${96 + power * 22} -12 C ${67 + power * 14} -3, ${39 + power * 12} -5, ${18 + power * 8} -21 Z`} />
              <path className="summon-source-tear tear-c" d={`M ${10 + power * 7} 15 C ${43 + power * 14} 3, ${76 + power * 21} 12, ${104 + power * 24} 26 C ${64 + power * 16} 36, ${31 + power * 12} 33, ${10 + power * 7} 15 Z`} />
              {Array.from({ length: 26 }).map((_, index) => {
                const angle = index * 0.75 + summonFlowTime * (2.2 + power * 3)
                const radius = 25 + (index % 6) * 7
                return (
                  <circle
                    key={index}
                    className="summon-source-flake"
                    cx={Math.cos(angle) * radius + ux * (18 + power * 18)}
                    cy={Math.sin(angle) * radius * 0.62}
                    r={1.8 + (index % 4) * 0.7}
                  />
                )
              })}
            </g>
            {/* A thin set of velocity streaks threads through the
                particles for directional speed - seasoning now, not the
                body of the flow. */}
            {Array.from({ length: 24 }).map((_, index) => {
              const speed = 0.24 + (index % 11) * 0.037 + power * 0.18
              const t = (summonFlowTime * speed + index * 0.047 + handIndex * 0.13) % 1
              const point = hugBand(sample(t), t, 0.55)
              const next = hugBand(sample(Math.min(1, t + 0.025 + t * 0.082), index), Math.min(1, t + 0.025 + t * 0.082), 0.55)
              const stretch = 0.42 + Math.pow(t, 2.3) * 3.4
              const brightness = 0.28 + t * 0.68 + power * 0.22
              const width = Math.max(0.35, 0.5 + Math.pow(t, 2.1) * 2.3 - (index % 4) * 0.14)
              const merge = t > 0.85 ? Math.max(0, (1 - t) / 0.15) : 1
              return (
                <line
                  key={index}
                  className={`summon-absorb-streak ${index % 5 === 0 ? 'large' : ''}`}
                  x1={point.x - (next.x - point.x) * stretch}
                  y1={point.y - (next.y - point.y) * stretch}
                  x2={next.x}
                  y2={next.y}
                  style={{ stroke: flowColor(t) }}
                  strokeWidth={width}
                  opacity={Math.min(1, brightness) * merge * 0.8}
                />
              )
            })}
            <circle
              className="summon-sink-glow"
              cx={hand.point.x}
              cy={hand.point.y}
              r={16 + power * 14 + Math.sin(summonFlowTime * 26) * 2.5}
              fill={`url(#${bandGradientId}-sink)`}
              opacity={0.55 + power * 0.4}
            />
          </g>
        )
      })}
      {pointerCursors.filter((cursor) => !hiddenHandIds.has(cursor.id)).map((cursor) => (
        <g key={`cursor-${cursor.id}`} className="star-cursor">
          {cursor.trail.slice(1).map((point, index) => (
            <circle
              key={index}
              className="star-cursor-trail"
              cx={point.x}
              cy={point.y}
              r={Math.max(1.4, 7.2 - index * 0.58)}
              opacity={Math.max(0, 0.48 - index * 0.048)}
            />
          ))}
          <circle className="star-cursor-outer-halo" cx={cursor.point.x} cy={cursor.point.y} r="30" />
          <circle className="star-cursor-halo" cx={cursor.point.x} cy={cursor.point.y} r="22" />
          <polygon className="star-cursor-flare" points={createStarPoints(cursor.point, 24, 2.7)} />
          <polygon className="star-cursor-core" points={createStarPoints(cursor.point, 16.5, 5.6)} />
          <circle className="star-cursor-center" cx={cursor.point.x} cy={cursor.point.y} r="4.6" />
          {uiDwellActive ? (
            <circle
              className="star-cursor-dwell"
              cx={cursor.point.x}
              cy={cursor.point.y}
              r="34"
              pathLength="1"
              strokeDasharray={`${uiDwellProgress} 1`}
            />
          ) : null}
          <circle className="star-cursor-sparkle sparkle-a" cx={cursor.point.x + 16} cy={cursor.point.y - 13} r="2" />
          <circle className="star-cursor-sparkle sparkle-b" cx={cursor.point.x - 14} cy={cursor.point.y + 11} r="1.7" />
          <circle className="star-cursor-sparkle sparkle-c" cx={cursor.point.x + 6} cy={cursor.point.y + 18} r="1.35" />
        </g>
      ))}
      </svg>,
    document.body,
  )
}

export default function App() {
  const [data, setData] = useState<KnowledgeData>(() => knowledgeRepository.load())
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings())
  const [selectedId, setSelectedId] = useState<string>()
  const [, setSelectionSource] = useState<SelectionSource>()
  const [hoveredId, setHoveredId] = useState<string>()
  const [focusId, setFocusId] = useState<string>()
  const [viewerNodeId, setViewerNodeId] = useState<string>()
  const [viewerResetKey, setViewerResetKey] = useState(0)
  const [viewerLoadState, setViewerLoadState] = useState<ImageViewerLoadState>('idle')
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<KnowledgeNode | 'new'>()
  const [relationOpen, setRelationOpen] = useState(false)
  const [isAdmin, setIsAdmin] = useState(false)
  const [adminLoginOpen, setAdminLoginOpen] = useState(false)
  const [adminEmail, setAdminEmail] = useState('')
  const [adminPassword, setAdminPassword] = useState('')
  const [adminLoginError, setAdminLoginError] = useState('')
  const [adminLoggingIn, setAdminLoggingIn] = useState(false)
  const [firestoreUploading, setFirestoreUploading] = useState(false)
  const [firestoreUploadMessage, setFirestoreUploadMessage] = useState('')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [blockedExternalUrl, setBlockedExternalUrl] = useState<string>()
  const [customNebulaOpen, setCustomNebulaOpen] = useState(false)
  const [nodeHudExpanded, setNodeHudExpanded] = useState(false)
  const [selectionJourney, setSelectionJourney] = useState<SelectionJourneyRequest>()
  const [drawerGlow, setDrawerGlow] = useState<{ key: number; color: string; symbol: string }>()
  const journeyKeyRef = useRef(0)
  const summonJourneyAnchorRef = useRef<{ color: string; point: { x: number; y: number } } | undefined>(undefined)
  const appModeRef = useRef<AppMode>('universe')
  const [gestureEnabled, setGestureEnabled] = useState(false)
  const [hands, setHands] = useState<TrackedHand[]>([])
  const [gestureStatus, setGestureStatus] = useState<GestureStatus>(() => emptyGestureStatus())
  const [immersive, setImmersive] = useState(false)
  const [controlResetKey, setControlResetKey] = useState(0)
  const [appMode, setAppMode] = useState<AppMode>('universe')
  const [transitionTitle, setTransitionTitle] = useState<TransitionTitle>(null)
  const [pendingSummonTransition, setPendingSummonTransition] = useState(false)
  const [summonStage, setSummonStage] = useState<SummonStage>('setup')
  const [summonMaxNumber, setSummonMaxNumber] = useState(35)
  const [summonMaxNumberInput, setSummonMaxNumberInput] = useState('35')
  const [summonExcludedInput, setSummonExcludedInput] = useState('')
  const [summonStars, setSummonStars] = useState<SummonStar[]>([])
  const [selectedSummonStarId, setSelectedSummonStarId] = useState<string>()
  const [armedSummonStarId, setArmedSummonStarId] = useState<string>()
  const [holdingSummonStarId, setHoldingSummonStarId] = useState<string>()
  const [summonResult, setSummonResult] = useState<number>()
  const [summonResultOverlay, setSummonResultOverlay] = useState<{ value: number; starId: string; nonce: number; blackHoleOrigin?: { x: number; y: number } }>()
  const [summonResultTarget, setSummonResultTarget] = useState<{ x: number; y: number }>()
  const [clearingResolved, setClearingResolved] = useState(false)
  const [videoSize, setVideoSize] = useState({ width: 640, height: 480 })
  const [viewportSize, setViewportSize] = useState(() => ({
    width: typeof window === 'undefined' ? 390 : window.visualViewport?.width ?? window.innerWidth,
    height: typeof window === 'undefined' ? 844 : window.visualViewport?.height ?? window.innerHeight,
  }))
  const [gestureUiDwell, setGestureUiDwell] = useState({ active: false, progress: 0 })
  const musicInputRef = useRef<HTMLInputElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const adminPressTimerRef = useRef<number | undefined>(undefined)
  const trackingRef = useRef<HandTrackingSession | undefined>(undefined)
  const gestureMachineRef = useRef(new GestureStateMachine())
  const idleTimerRef = useRef<number | undefined>(undefined)
  const selectedIdRef = useRef<string | undefined>(undefined)
  const focusIdRef = useRef<string | undefined>(undefined)
  const hoveredIdRef = useRef<string | undefined>(undefined)
  const viewerNodeIdRef = useRef<string | undefined>(undefined)
  const nodeHudExpandedRef = useRef(false)
  const viewportOrientationRef = useRef(getViewportOrientation())
  const orientationResetTimerRef = useRef<number | undefined>(undefined)
  const summonTransitionTimerRef = useRef<number | undefined>(undefined)
  const summonExitTimerRef = useRef<number | undefined>(undefined)
  const summonDeployTimerRef = useRef<number | undefined>(undefined)
  const summonChargeAudioRef = useRef<string | undefined>(undefined)
  // Touch/mouse black hole origin, reported by the scene during a
  // pointer charge and tagged with the star being charged, so a later
  // gesture draw can never inherit a stale burst origin. Gesture
  // (fist) draws never report here.
  const holdingSummonStarIdRef = useRef<string | undefined>(undefined)
  const summonBlackHoleOriginRef = useRef<{ point: { x: number; y: number }; starId?: string } | undefined>(undefined)
  const handleSummonBlackHoleOriginChange = useCallback((point?: { x: number; y: number }) => {
    summonBlackHoleOriginRef.current = point ? { point, starId: holdingSummonStarIdRef.current } : undefined
  }, [])
  const universeUiSnapshotRef = useRef<{
    selectedId?: string
    focusId?: string
    hoveredId?: string
    viewerNodeId?: string
    nodeHudExpanded: boolean
  } | undefined>(undefined)
  const audioManagerRef = useRef<AudioManager | undefined>(undefined)
  const gestureUiDwellRef = useRef<{
    element?: HTMLElement
    since: number
    triggered: boolean
    cooldownUntil: number
  }>({ since: 0, triggered: false, cooldownUntil: 0 })
  const renderedData = useMemo<KnowledgeData>(() => ({
    nodes: data.nodes.some((node) => node.id === SUMMON_NODE_ID) ? data.nodes : [...data.nodes, SUMMON_NODE],
    links: data.links,
  }), [data])
  const selected = renderedData.nodes.find((node) => node.id === selectedId)
  const viewerNodeCandidate = data.nodes.find((node) => node.id === viewerNodeId)
  const viewerNode = viewerNodeCandidate?.contentType === 'image' && viewerNodeCandidate.imageUrl
    ? { ...viewerNodeCandidate, imageUrl: resolvePublicAssetUrl(viewerNodeCandidate.imageUrl) }
    : undefined
  const activeNebulaTheme = useMemo(() => getActiveNebulaTheme({
    selectedPreset: settings.selectedNebulaPreset,
    custom: {
      primary: settings.customNebulaColors.primary,
      secondary: settings.customNebulaColors.secondary,
      accent: settings.customNebulaColors.accent,
      brightness: settings.customNebulaBrightness,
      opacity: settings.customNebulaOpacity,
    },
  }), [
    settings.selectedNebulaPreset,
    settings.customNebulaColors.primary,
    settings.customNebulaColors.secondary,
    settings.customNebulaColors.accent,
    settings.customNebulaBrightness,
    settings.customNebulaOpacity,
  ])
  const results = useMemo(() => query.trim() ? renderedData.nodes.filter((node) =>
    [node.title, node.category, node.description, ...(node.tags ?? [])].join(' ').toLowerCase().includes(query.toLowerCase()),
  ).slice(0, 8) : [], [renderedData.nodes, query])
  const isSummonActive = appMode === 'summon'
  const isTransitioning = appMode === 'transition-to-summon' || appMode === 'transition-to-universe' || pendingSummonTransition
  const gesturePointerScreen = gestureStatus.activeGesture === 'pointer' && gestureStatus.pointerPoint
    ? normalizedToCoverViewport(gestureStatus.pointerPoint, videoSize, viewportSize, true)
    : undefined
  const summonBlackHoleOcclusions = isSummonActive && !!holdingSummonStarId
    ? hands.filter((hand) => hand.gesture === 'fist' || hand.gesture === 'fistWithIndex').map((hand) => {
      const portraitBoost = viewportSize.height > viewportSize.width ? 2.7 : 1
      const scale = Math.max(0.58, Math.min(1.9, Math.min((viewportSize.width * 0.85) / 568, (viewportSize.height * 0.72) / 242))) * portraitBoost * 1.3
      const palm = hand.landmarks[9] ?? hand.landmarks[0]
      return { point: normalizedToCoverViewport(palm, videoSize, viewportSize, true), scale, grip: getFistGrip(hand.landmarks) }
    })
    : []
  const persist = (next: KnowledgeData) => setData(next)
  const cacheFallbackData = useCallback((next: KnowledgeData) => {
    try {
      knowledgeRepository.save(next)
    } catch (error: unknown) {
      console.debug('Local fallback cache failed.', error)
    }
  }, [])
  const saveNodeToFirestore = useCallback(async (node: KnowledgeNode, fallbackData: KnowledgeData) => {
    try {
      await firestoreKnowledgeRepository.saveNode(node)
      cacheFallbackData(fallbackData)
      return true
    } catch (error: unknown) {
      console.error('Firestore save node failed:', error)
      alert(`Firestore 儲存失敗：${getFirebaseErrorText(error, '節點儲存失敗')}`)
      return false
    }
  }, [cacheFallbackData])
  const deleteNodeFromFirestore = useCallback(async (nodeId: string, fallbackData: KnowledgeData) => {
    try {
      await firestoreKnowledgeRepository.deleteNode(nodeId)
      cacheFallbackData(fallbackData)
      return true
    } catch (error: unknown) {
      console.error('Firestore delete node failed:', error)
      alert(`Firestore 儲存失敗：${getFirebaseErrorText(error, '節點刪除失敗')}`)
      return false
    }
  }, [cacheFallbackData])
  const saveConnectionToFirestore = useCallback(async (connection: KnowledgeLink, fallbackData: KnowledgeData) => {
    try {
      await firestoreKnowledgeRepository.saveConnection(connection)
      cacheFallbackData(fallbackData)
      return true
    } catch (error: unknown) {
      console.error('Firestore save connection failed:', error)
      alert(`Firestore 儲存失敗：${getFirebaseErrorText(error, '關聯儲存失敗')}`)
      return false
    }
  }, [cacheFallbackData])
  const deleteConnectionFromFirestore = useCallback(async (connectionId: string, fallbackData: KnowledgeData) => {
    try {
      await firestoreKnowledgeRepository.deleteConnection(connectionId)
      cacheFallbackData(fallbackData)
      return true
    } catch (error: unknown) {
      console.error('Firestore delete connection failed:', error)
      alert(`Firestore 儲存失敗：${getFirebaseErrorText(error, '關聯刪除失敗')}`)
      return false
    }
  }, [cacheFallbackData])
  const clearSelection = useCallback(() => {
    setSelectedId(undefined)
    setFocusId(undefined)
    setHoveredId(undefined)
    setSelectionSource(undefined)
    setViewerNodeId(undefined)
    setViewerLoadState('idle')
  }, [])
  const startSelectionJourney = useCallback((node: KnowledgeNode, color: string, point: { x: number; y: number }) => {
    journeyKeyRef.current += 1
    setDrawerGlow(undefined)
    setSelectionJourney({
      key: journeyKeyRef.current,
      nodeId: node.id,
      color,
      symbol: NODE_TYPE_LABELS[node.type].charAt(0),
      start: point,
    })
  }, [])

  const selectNode = useCallback((node: KnowledgeNode, source: Exclude<SelectionSource, undefined>) => {
    if (isSystemNode(node)) {
      if (appMode !== 'universe' || pendingSummonTransition) {
        return
      }
      if (selectedIdRef.current !== SUMMON_NODE_ID) {
        universeUiSnapshotRef.current = {
          selectedId: selectedIdRef.current,
          focusId: focusIdRef.current,
          hoveredId: hoveredIdRef.current,
          viewerNodeId: viewerNodeIdRef.current,
          nodeHudExpanded: nodeHudExpandedRef.current,
        }
      }
      audioManagerRef.current?.playSelect()
      setSelectedId(node.id)
      setFocusId(node.id)
      setSelectionSource(source)
      setViewerNodeId(undefined)
      setViewerLoadState('idle')
      setEditing(undefined)
      setRelationOpen(false)
      if ((source === 'touch' || source === 'mouse') && selectedIdRef.current !== node.id) {
        return
      }
      if (summonTransitionTimerRef.current !== undefined) {
        window.clearTimeout(summonTransitionTimerRef.current)
      }
      if (summonExitTimerRef.current !== undefined) {
        window.clearTimeout(summonExitTimerRef.current)
        summonExitTimerRef.current = undefined
      }
      const summonAnchor = summonJourneyAnchorRef.current
      if (summonAnchor) {
        startSelectionJourney(node, summonAnchor.color, summonAnchor.point)
      }
      setPendingSummonTransition(true)
      setTransitionTitle('summon')
      setAppMode('transition-to-summon')
      summonTransitionTimerRef.current = window.setTimeout(() => {
        summonTransitionTimerRef.current = undefined
        setSummonStage('setup')
        setAppMode('summon')
        setTransitionTitle(null)
        setPendingSummonTransition(false)
        setControlResetKey((value) => value + 1)
      }, 920)
      return
    }
    if (selectedIdRef.current !== node.id) {
      audioManagerRef.current?.playSelect()
    }
    setSelectedId(node.id)
    setFocusId(node.id)
    setSelectionSource(source)
    setViewerNodeId(node.contentType === 'image' && !!node.imageUrl ? node.id : undefined)
  }, [appMode, pendingSummonTransition, startSelectionJourney])

  const handleSelectionJourney = useCallback((info: { nodeId: string; color: string; point: { x: number; y: number } }) => {
    if (info.nodeId === SUMMON_NODE_ID) {
      summonJourneyAnchorRef.current = { color: info.color, point: info.point }
    }
    if (appMode !== 'universe') return
    const node = renderedData.nodes.find((item) => item.id === info.nodeId)
    if (!node || (isSystemNode(node) && node.id !== SUMMON_NODE_ID)) return
    startSelectionJourney(node, info.color, info.point)
  }, [appMode, renderedData.nodes, startSelectionJourney])

  const handleJourneyArrive = useCallback((journey: SelectionJourneyRequest) => {
    if (appModeRef.current !== 'universe') return
    setDrawerGlow({ key: journey.key, color: journey.color, symbol: journey.symbol })
  }, [])

  const handleJourneyDone = useCallback((key: number) => {
    setSelectionJourney((current) => (current?.key === key ? undefined : current))
  }, [])

  const commitSummonMaxNumber = useCallback(() => {
    const parsed = Number(summonMaxNumberInput)
    const next = Number.isFinite(parsed)
      ? Math.max(1, Math.min(99, Math.round(parsed)))
      : summonMaxNumber
    setSummonMaxNumber(next)
    setSummonMaxNumberInput(String(next))
    return next
  }, [summonMaxNumber, summonMaxNumberInput])

  const startSummon = useCallback(() => {
    if (summonDeployTimerRef.current !== undefined) {
      window.clearTimeout(summonDeployTimerRef.current)
    }
    const maxNumber = commitSummonMaxNumber()
    const stars = createSummonStars(maxNumber, summonExcludedInput)
    setSummonStars(stars)
    setSelectedSummonStarId(undefined)
    setArmedSummonStarId(undefined)
    setHoldingSummonStarId(undefined)
    setSummonResult(undefined)
    setSummonResultOverlay(undefined)
    setSummonResultTarget(undefined)
    setClearingResolved(false)
    summonChargeAudioRef.current = undefined
    setSummonStage('deploying')
    audioManagerRef.current?.playSelect()
    setControlResetKey((value) => value + 1)
    summonDeployTimerRef.current = window.setTimeout(() => {
      summonDeployTimerRef.current = undefined
      setSummonStage('drawing')
    }, 1150)
  }, [commitSummonMaxNumber, summonExcludedInput])

  const resetSummon = useCallback(() => {
    if (summonDeployTimerRef.current !== undefined) {
      window.clearTimeout(summonDeployTimerRef.current)
      summonDeployTimerRef.current = undefined
    }
    setSummonStars(createSummonStars(summonMaxNumber, summonExcludedInput))
    setSelectedSummonStarId(undefined)
    setArmedSummonStarId(undefined)
    setHoldingSummonStarId(undefined)
    setSummonResult(undefined)
    setSummonResultOverlay(undefined)
    setSummonResultTarget(undefined)
    setClearingResolved(false)
    summonChargeAudioRef.current = undefined
    audioManagerRef.current?.playSelect()
    setControlResetKey((value) => value + 1)
  }, [summonExcludedInput, summonMaxNumber])

  const backToSummonMenu = useCallback(() => {
    if (summonDeployTimerRef.current !== undefined) {
      window.clearTimeout(summonDeployTimerRef.current)
      summonDeployTimerRef.current = undefined
    }
    commitSummonMaxNumber()
    setSummonStage('setup')
    setSummonStars([])
    setSelectedSummonStarId(undefined)
    setArmedSummonStarId(undefined)
    setHoldingSummonStarId(undefined)
    setSummonResult(undefined)
    setSummonResultOverlay(undefined)
    setSummonResultTarget(undefined)
    setClearingResolved(false)
    summonChargeAudioRef.current = undefined
    audioManagerRef.current?.playSelect()
  }, [commitSummonMaxNumber])

  const exitSummon = useCallback(() => {
    if (summonTransitionTimerRef.current !== undefined) {
      window.clearTimeout(summonTransitionTimerRef.current)
      summonTransitionTimerRef.current = undefined
    }
    if (summonDeployTimerRef.current !== undefined) {
      window.clearTimeout(summonDeployTimerRef.current)
      summonDeployTimerRef.current = undefined
    }
    if (summonExitTimerRef.current !== undefined) {
      window.clearTimeout(summonExitTimerRef.current)
    }
    setPendingSummonTransition(false)
    setTransitionTitle('universe')
    // Keep the return transition free of the pre-Summon node's focus effect.
    setSelectedId(SUMMON_NODE_ID)
    setFocusId(undefined)
    setHoveredId(undefined)
    setViewerNodeId(undefined)
    setViewerLoadState('idle')
    setSelectionSource(undefined)
    setAppMode('transition-to-universe')
    setSelectedSummonStarId(undefined)
    setArmedSummonStarId(undefined)
    setHoldingSummonStarId(undefined)
    setClearingResolved(false)
    summonChargeAudioRef.current = undefined
    summonExitTimerRef.current = window.setTimeout(() => {
      summonExitTimerRef.current = undefined
      setAppMode('universe')
      setSummonStage('setup')
      setSummonStars([])
      setSummonResult(undefined)
      setSummonResultOverlay(undefined)
      setSummonResultTarget(undefined)
      setTransitionTitle(null)
      setPendingSummonTransition(false)
      universeUiSnapshotRef.current = undefined
    }, 820)
  }, [])

  const selectSummonStar = useCallback((id: string) => {
    if (isTransitioning || summonStage !== 'drawing') return
    const deselecting = selectedSummonStarId === id
    setSelectedSummonStarId(deselecting ? undefined : id)
    setArmedSummonStarId(undefined)
    setHoldingSummonStarId(undefined)
    summonBlackHoleOriginRef.current = undefined
    summonChargeAudioRef.current = undefined
    setSummonStars((current) => current.map((star) => {
      if (star.status === 'resolved' || star.status === 'clearing') return star
      if (star.id === id) return { ...star, status: deselecting ? 'available' : 'selected' }
      return { ...star, status: 'available' }
    }))
    audioManagerRef.current?.playSelect()
  }, [isTransitioning, selectedSummonStarId, summonStage])

  const clearSummonStarSelection = useCallback(() => {
    if (appMode !== 'summon' || isTransitioning || summonStage !== 'drawing') return
    setSelectedSummonStarId(undefined)
    setArmedSummonStarId(undefined)
    setHoldingSummonStarId(undefined)
    summonBlackHoleOriginRef.current = undefined
    summonChargeAudioRef.current = undefined
    setSummonStars((current) => current.map((star) => {
      if (star.status === 'resolved' || star.status === 'clearing') return star
      return star.status === 'available' ? star : { ...star, status: 'available' }
    }))
  }, [appMode, isTransitioning, summonStage])

  const armSummonStar = useCallback((id: string) => {
    if (id !== selectedSummonStarId || armedSummonStarId === id) return
    setArmedSummonStarId(id)
    setHoldingSummonStarId(undefined)
    setSummonStars((current) => current.map((star) => (
      star.id === id && star.status !== 'resolved' && star.status !== 'clearing' ? { ...star, status: 'armed' } : star
    )))
    audioManagerRef.current?.playSelect()
  }, [armedSummonStarId, selectedSummonStarId])

  const holdSummonStar = useCallback((id?: string) => {
    holdingSummonStarIdRef.current = id
    if (id && summonChargeAudioRef.current !== id) {
      summonChargeAudioRef.current = id
      audioManagerRef.current?.playSummonCharge()
    } else if (!id) {
      summonChargeAudioRef.current = undefined
    }
    setHoldingSummonStarId(id)
  }, [])

  const clearResolvedStars = useCallback(() => {
    if (clearingResolved) return
    const now = performance.now()
    setClearingResolved(true)
    setSummonStars((current) => current.map((star) => (
      star.status === 'resolved' ? { ...star, status: 'clearing', clearingAt: now } : star
    )))
    window.setTimeout(() => {
      setSummonStars((current) => current.filter((star) => star.status !== 'clearing'))
      setClearingResolved(false)
    }, 760)
    audioManagerRef.current?.playSelect()
  }, [clearingResolved])

  const triggerSummonStar = useCallback((id: string) => {
    if (id !== armedSummonStarId && id !== selectedSummonStarId) return
    const star = summonStars.find((item) => item.id === id && item.status !== 'resolved' && item.status !== 'clearing')
    if (!star) return
    summonChargeAudioRef.current = undefined
    audioManagerRef.current?.playSummonShatter()
    setSummonResult(star.number)
    setSummonResultOverlay({ value: star.number, starId: id, nonce: performance.now(), blackHoleOrigin: summonBlackHoleOriginRef.current?.starId === id ? summonBlackHoleOriginRef.current.point : undefined })
    setSelectedSummonStarId(undefined)
    setArmedSummonStarId(undefined)
    setHoldingSummonStarId(undefined)
    setSummonStars((current) => current.map((item) => (
      item.id === id ? { ...item, status: 'resolved', resolvedAt: performance.now() } : item
    )))
  }, [armedSummonStarId, selectedSummonStarId, summonStars])
  const clearGestureUiDwell = useCallback(() => {
    gestureUiDwellRef.current.element?.classList.remove('gesture-dwell-hover')
    gestureUiDwellRef.current = { since: 0, triggered: false, cooldownUntil: 0 }
    setGestureUiDwell((current) => current.active || current.progress
      ? { active: false, progress: 0 }
      : current)
  }, [])
  const resetIdle = useCallback(() => {
    setImmersive(false)
    if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current)
    idleTimerRef.current = window.setTimeout(() => setImmersive(true), 10000)
  }, [])
  const registerUserActivity = useCallback(() => {
    resetIdle()
    audioManagerRef.current?.unlock()
  }, [resetIdle])
  const playGestureUiClick = useCallback((target: HTMLElement) => {
    if (target.dataset.gestureClickSound === 'handled') return
    audioManagerRef.current?.playSelect()
  }, [])
  const openLink = useCallback((url: string) => {
    openExternalLink(url, setBlockedExternalUrl)
  }, [])
  const getGestureUiTarget = useCallback((point: ScreenPoint) => {
    const hit = document.elementFromPoint(point.x, point.y)
    const target = hit?.closest<HTMLElement>('[data-gesture-clickable="true"]')
    if (!target) return undefined
    if (target instanceof HTMLButtonElement && target.disabled) return undefined
    if (target.closest('[aria-hidden="true"]')) return undefined
    return target
  }, [])
  const getGestureBlockingRegion = useCallback((point: ScreenPoint) => {
    const hit = document.elementFromPoint(point.x, point.y)
    const region = hit?.closest<HTMLElement>('[data-gesture-block-3d="true"]')
    if (!region) return undefined
    if (region.closest('[aria-hidden="true"]')) return undefined
    return region
  }, [])
  const restoreDefaultSettings = useCallback(() => {
    clearBackgroundMusic().catch((error: unknown) => {
      console.debug('Background music reset failed.', error)
    })
    audioManagerRef.current?.setBackgroundMusic(undefined)
    setSettings({
      ...defaultSettings(),
      hasBackgroundMusic: false,
      musicVolumeTouched: false,
    })
  }, [])

  const closeAdminLogin = useCallback(() => {
    setAdminLoginOpen(false)
    setAdminEmail('')
    setAdminPassword('')
    setAdminLoginError('')
    setAdminLoggingIn(false)
  }, [])

  const handleAdminLogin = useCallback(async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setAdminLoginError('')
    setAdminLoggingIn(true)
    try {
      const credential = await signInWithEmailAndPassword(auth, adminEmail.trim(), adminPassword)
      if (credential.user.uid !== ADMIN_UID) {
        await signOut(auth).catch((error: unknown) => {
          console.debug('Non-admin sign out failed.', error)
        })
        setIsAdmin(false)
        setAdminLoginError('此帳號沒有管理權限')
        return
      }
      setIsAdmin(true)
      closeAdminLogin()
    } catch (error: unknown) {
      console.error('Firebase login error:', error)
      setIsAdmin(false)
      if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
        setAdminLoginError(`Firebase 錯誤：${error.code}`)
      } else if (error instanceof Error) {
        setAdminLoginError(error.message)
      } else {
        setAdminLoginError('帳號或密碼錯誤')
      }
    } finally {
      setAdminLoggingIn(false)
    }
  }, [adminEmail, adminPassword, closeAdminLogin])

  const handleAdminLogout = useCallback(async () => {
    await signOut(auth).catch((error: unknown) => {
      console.debug('Admin sign out failed.', error)
    })
    setIsAdmin(false)
    setEditing(undefined)
    setRelationOpen(false)
    setAdminLoginOpen(false)
    setAdminEmail('')
    setAdminPassword('')
    setAdminLoginError('')
  }, [])

  useEffect(() => {
    appModeRef.current = appMode
  }, [appMode])

  useEffect(() => {
    selectedIdRef.current = selectedId
  }, [selectedId])

  useEffect(() => {
    focusIdRef.current = focusId
  }, [focusId])

  useEffect(() => {
    hoveredIdRef.current = hoveredId
  }, [hoveredId])

  useEffect(() => {
    viewerNodeIdRef.current = viewerNodeId
  }, [viewerNodeId])

  useEffect(() => {
    nodeHudExpandedRef.current = nodeHudExpanded
  }, [nodeHudExpanded])

  useEffect(() => {
    const unsubscribe = firestoreKnowledgeRepository.subscribeAll(
      (cloudData) => {
        setData(cloudData)
        cacheFallbackData(cloudData)
      },
      (error: unknown) => {
        console.error('Firestore realtime sync failed:', error)
      },
    )
    return unsubscribe
  }, [cacheFallbackData])

  useEffect(() => {
    if (isAdmin) return
    setEditing(undefined)
    setRelationOpen(false)
  }, [isAdmin])

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      if (!user) {
        setIsAdmin(false)
        return
      }
      if (user.uid === ADMIN_UID) {
        setIsAdmin(true)
        return
      }
      signOut(auth).catch((error: unknown) => {
        console.debug('Non-admin sign out failed.', error)
      })
      setIsAdmin(false)
    })
    return unsubscribe
  }, [])

  useEffect(() => () => {
    if (adminPressTimerRef.current !== undefined) {
      window.clearTimeout(adminPressTimerRef.current)
    }
    if (summonDeployTimerRef.current !== undefined) {
      window.clearTimeout(summonDeployTimerRef.current)
    }
  }, [])

  useEffect(() => {
    const audioManager = new AudioManager()
    audioManager.init(SELECT_SOUND_URL, {
      summonCharge: SUMMON_CHARGE_SOUND_URL,
      summonShatter: SUMMON_SHATTER_SOUND_URL,
    })
    audioManager.setSfxVolume(settings.sfxVolume / 100)
    audioManager.setMusicVolume(settings.musicVolume / 100)
    audioManagerRef.current = audioManager
    loadBackgroundMusic()
      .then((stored) => {
        if (stored) audioManager.setBackgroundMusic(stored.blob)
      })
      .catch((error: unknown) => {
        console.debug('Background music restore failed.', error)
      })
    return () => {
      audioManager.dispose()
      audioManagerRef.current = undefined
    }
  }, [])

  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
    audioManagerRef.current?.setSfxVolume(settings.sfxVolume / 100)
    audioManagerRef.current?.setMusicVolume(settings.musicVolume / 100)
  }, [settings])

  useEffect(() => {
    if (!gesturePointerScreen || gestureStatus.activeGesture !== 'pointer') {
      clearGestureUiDwell()
      return
    }
    let frame = 0
    const updateDwell = () => {
      const target = getGestureUiTarget(gesturePointerScreen)
      if (!target) {
        clearGestureUiDwell()
        frame = window.requestAnimationFrame(updateDwell)
        return
      }

      const now = performance.now()
      const state = gestureUiDwellRef.current
      if (state.element !== target) {
        state.element?.classList.remove('gesture-dwell-hover')
        target.classList.add('gesture-dwell-hover')
        gestureUiDwellRef.current = {
          element: target,
          since: now,
          triggered: false,
          cooldownUntil: state.cooldownUntil,
        }
        setGestureUiDwell({ active: true, progress: 0 })
        frame = window.requestAnimationFrame(updateDwell)
        return
      }

      if (state.triggered) {
        setGestureUiDwell({ active: true, progress: 1 })
      } else {
        const progress = Math.min(1, (now - state.since) / GESTURE_UI_DWELL_MS)
        setGestureUiDwell({ active: true, progress })
        if (progress >= 1 && now >= state.cooldownUntil) {
          state.triggered = true
          state.cooldownUntil = now + GESTURE_UI_COOLDOWN_MS
          playGestureUiClick(target)
          const gestureNavigate = target.dataset.gestureNavigate
          if (gestureNavigate) {
            const safeUrl = getSafeExternalUrl(gestureNavigate)
            if (safeUrl) window.location.assign(safeUrl)
            return
          }
          const gestureHref = target.dataset.gestureHref
          if (gestureHref) {
            openExternalLink(gestureHref, setBlockedExternalUrl)
            return
          }
          target.click()
        }
      }
      frame = window.requestAnimationFrame(updateDwell)
    }
    frame = window.requestAnimationFrame(updateDwell)
    return () => window.cancelAnimationFrame(frame)
  }, [gesturePointerScreen?.x, gesturePointerScreen?.y, gestureStatus.activeGesture, clearGestureUiDwell, getGestureUiTarget, playGestureUiClick])

  useEffect(() => () => clearGestureUiDwell(), [clearGestureUiDwell])

  useEffect(() => {
    const updateViewport = () => setViewportSize({
      width: window.visualViewport?.width ?? window.innerWidth,
      height: window.visualViewport?.height ?? window.innerHeight,
    })
    updateViewport()
    window.addEventListener('resize', updateViewport)
    window.addEventListener('orientationchange', updateViewport)
    window.visualViewport?.addEventListener('resize', updateViewport)
    return () => {
      window.removeEventListener('resize', updateViewport)
      window.removeEventListener('orientationchange', updateViewport)
      window.visualViewport?.removeEventListener('resize', updateViewport)
    }
  }, [])

  useEffect(() => {
    if (!settingsOpen) setCustomNebulaOpen(false)
  }, [settingsOpen])

  useEffect(() => {
    if (!summonResultOverlay) return
    const timer = window.setTimeout(() => setSummonResultOverlay(undefined), 2850)
    return () => window.clearTimeout(timer)
  }, [summonResultOverlay])

  useEffect(() => {
    if (!isSummonActive || (!holdingSummonStarId && !summonResultOverlay)) return
    resetIdle()
  }, [holdingSummonStarId, isSummonActive, resetIdle, summonResultOverlay])

  useEffect(() => {
    const handleOrientationSignal = () => {
      if (orientationResetTimerRef.current !== undefined) {
        window.clearTimeout(orientationResetTimerRef.current)
      }
      orientationResetTimerRef.current = window.setTimeout(() => {
        orientationResetTimerRef.current = undefined
        const nextOrientation = getViewportOrientation()
        if (nextOrientation === viewportOrientationRef.current) return
        viewportOrientationRef.current = nextOrientation
        if (!isTouchOrientationResetDevice()) return
        setControlResetKey((value) => value + 1)
      }, 260)
    }

    window.addEventListener('orientationchange', handleOrientationSignal)
    window.screen.orientation?.addEventListener('change', handleOrientationSignal)
    return () => {
      window.removeEventListener('orientationchange', handleOrientationSignal)
      window.screen.orientation?.removeEventListener('change', handleOrientationSignal)
      if (orientationResetTimerRef.current !== undefined) {
        window.clearTimeout(orientationResetTimerRef.current)
        orientationResetTimerRef.current = undefined
      }
    }
  }, [])

  useEffect(() => {
    resetIdle()
    const handleKeyDown = () => {
      resetIdle()
      audioManagerRef.current?.unlock()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current)
    }
  }, [resetIdle])

  useEffect(() => {
    if (!gestureEnabled) {
      trackingRef.current?.stop()
      trackingRef.current = undefined
      gestureMachineRef.current.reset()
      setHands([])
      setGestureStatus(emptyGestureStatus(false))
      setHoveredId(undefined)
      setControlResetKey((value) => value + 1)
      clearGestureUiDwell()
      return
    }
    const video = videoRef.current
    if (!video) return
    let cancelled = false
    const session = new HandTrackingSession()
    trackingRef.current = session
    setGestureStatus(emptyGestureStatus(true))
    session.start(video, (nextHands) => {
      if (cancelled) return
      if (video.videoWidth && video.videoHeight) {
        setVideoSize((current) => (
          current.width === video.videoWidth && current.height === video.videoHeight
            ? current
            : { width: video.videoWidth, height: video.videoHeight }
        ))
      }
      setHands(nextHands)
      const nextStatus = gestureMachineRef.current.update(nextHands, performance.now(), true, 'ready', !!viewerNodeIdRef.current)
      if (nextHands.length || nextStatus.activeGesture !== 'none') resetIdle()
      setGestureStatus(nextStatus)
    }).then(() => {
      if (!cancelled) setGestureStatus((current) => ({ ...current, cameraStatus: 'ready' }))
    }).catch((error) => {
      console.error(error)
      if (!cancelled) {
        setGestureStatus({
          ...emptyGestureStatus(true),
          cameraStatus: 'error',
          message: '攝影機或手部追蹤啟動失敗',
        })
      }
    })
    return () => {
      cancelled = true
      session.stop()
    }
  }, [gestureEnabled, resetIdle, clearGestureUiDwell])

  const handleAdminPressStart = () => {
    if (isAdmin) return
    if (adminPressTimerRef.current !== undefined) {
      window.clearTimeout(adminPressTimerRef.current)
    }

    adminPressTimerRef.current = window.setTimeout(() => {
      resetIdle()
      setAdminLoginError('')
      setAdminLoginOpen(true)
      adminPressTimerRef.current = undefined
    }, 7000)
  }

  const handleAdminPressEnd = () => {
    if (adminPressTimerRef.current !== undefined) {
      window.clearTimeout(adminPressTimerRef.current)
      adminPressTimerRef.current = undefined
    }
  }

  const uploadLocalDataToFirestore = async () => {
    if (!isAdmin || firestoreUploading) return
    const confirmed = confirm('這會把目前本機的節點與關聯寫入 Firestore。確定要繼續嗎？')
    if (!confirmed) return

    setFirestoreUploading(true)
    setFirestoreUploadMessage('上傳中...')
    try {
      const localData = knowledgeRepository.load()
      await Promise.all(localData.nodes.map((node) => firestoreKnowledgeRepository.saveNode(node)))
      await Promise.all(localData.links.map((connection) => firestoreKnowledgeRepository.saveConnection(connection)))
      setFirestoreUploadMessage(`已上傳 ${localData.nodes.length} 個節點、${localData.links.length} 個關聯`)
    } catch (error: unknown) {
      console.error('Firestore upload failed:', error)
      if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
        setFirestoreUploadMessage(`Firestore 錯誤：${error.code}`)
      } else if (error instanceof Error) {
        setFirestoreUploadMessage(error.message)
      } else {
        setFirestoreUploadMessage('Firestore 上傳失敗')
      }
    } finally {
      setFirestoreUploading(false)
    }
  }

  return (
    <main
      className={`app-shell ${immersive ? 'immersive' : ''} ${viewerNode ? 'viewer-active' : ''} ${isSummonActive ? 'summon-active' : ''} ${isTransitioning ? 'summon-transitioning' : ''} ${holdingSummonStarId || summonResultOverlay ? 'summon-critical-ui-visible' : ''}`}
      onPointerMoveCapture={resetIdle}
      onPointerDownCapture={registerUserActivity}
      onClickCapture={registerUserActivity}
      onTouchStartCapture={registerUserActivity}
      onTouchMoveCapture={resetIdle}
      onWheelCapture={registerUserActivity}
      onInputCapture={registerUserActivity}
    >
      <KnowledgeGraph3D
        data={renderedData}
        selectedId={selectedId}
        hoveredId={hoveredId}
        focusId={focusId}
        controlResetKey={controlResetKey}
        gestureControl={{
          activeGesture: gestureStatus.activeGesture,
          zoomDelta: gestureStatus.zoomDelta,
          panDelta: gestureStatus.panDelta,
          pointerScreen: gesturePointerScreen,
          rotateDelta: gestureStatus.rotateDelta,
        }}
        gesturePointerBlocked={gestureUiDwell.active}
        isGesturePointerOverUi={getGestureBlockingRegion}
        viewerNode={viewerNode}
        viewerResetKey={viewerResetKey}
        onViewerLoadStateChange={setViewerLoadState}
        onHover={setHoveredId}
        onSelect={selectNode}
        onClearSelection={clearSelection}
        immersive={immersive}
        nebulaTheme={activeNebulaTheme}
        appMode={appMode}
        summonStage={summonStage}
        summonStars={summonStars}
        selectedSummonStarId={selectedSummonStarId}
        armedSummonStarId={armedSummonStarId}
        holdingSummonStarId={holdingSummonStarId}
        summonBlackHoleOcclusions={summonBlackHoleOcclusions}
        resultReturnStarId={summonResultOverlay?.starId ?? holdingSummonStarId ?? armedSummonStarId ?? selectedSummonStarId}
        summonedResult={summonResult}
        hands={hands}
        onSummonStarSelect={selectSummonStar}
        onSummonStarClearSelection={clearSummonStarSelection}
        onSummonStarArm={armSummonStar}
        onSummonStarHoldChange={holdSummonStar}
        onSummonStarTrigger={triggerSummonStar}
        onSummonResultTargetChange={setSummonResultTarget}
        onSummonBlackHoleOriginChange={handleSummonBlackHoleOriginChange}
        onSelectionJourney={handleSelectionJourney}
      />
      <div
        className={`summon-transition-title ${transitionTitle ? 'visible' : ''}`}
        aria-hidden={!transitionTitle}
      >
        {transitionTitle === 'universe' ? 'J-Space' : transitionTitle === 'summon' ? '召喚' : ''}
      </div>
      {isSummonActive && summonResultOverlay ? (
        <div
          key={summonResultOverlay.nonce}
          className={`summon-result-number ${summonResultOverlay.blackHoleOrigin ? 'from-black-hole' : ''}`}
          aria-live="polite"
          style={{
            '--return-dx': `${(summonResultTarget?.x ?? viewportSize.width / 2) - viewportSize.width / 2}px`,
            '--return-dy': `${(summonResultTarget?.y ?? viewportSize.height / 2) - viewportSize.height / 2}px`,
            ...(summonResultOverlay.blackHoleOrigin ? {
              '--origin-dx': `${summonResultOverlay.blackHoleOrigin.x - viewportSize.width / 2}px`,
              '--origin-dy': `${summonResultOverlay.blackHoleOrigin.y - viewportSize.height / 2}px`,
            } : {}),
          } as CSSProperties}
        >{summonResultOverlay.value}</div>
      ) : null}
      {viewerNode && viewerLoadState !== 'ready' ? (
        <div className={`viewer-status ${viewerLoadState === 'error' ? 'error' : ''}`} role="status">
          {viewerLoadState === 'error' ? '圖片無法載入' : '圖片載入中...'}
        </div>
      ) : null}
      {gestureEnabled || gestureStatus.cameraStatus === 'error' ? (
        <video ref={videoRef} className="camera-sensor" muted playsInline aria-hidden="true" />
      ) : null}
      <HandEnergyOverlay
        hands={hands}
        status={gestureStatus}
        videoSize={videoSize}
        viewportSize={viewportSize}
        uiDwellActive={gestureUiDwell.active}
        uiDwellProgress={gestureUiDwell.progress}
        summonEnergyTarget={summonResultTarget}
        summonEnergyActive={isSummonActive && !!holdingSummonStarId && hands.some((hand) => hand.gesture === 'fist' || hand.gesture === 'fistWithIndex')}
      />
      <SelectionJourney
        journey={selectionJourney}
        onArrive={handleJourneyArrive}
        onDone={handleJourneyDone}
      />
      <header className="top-bar">
        <div className="title-panel">
          <strong
            onMouseDown={handleAdminPressStart}
            onMouseUp={handleAdminPressEnd}
            onMouseLeave={handleAdminPressEnd}
            onTouchStart={handleAdminPressStart}
            onTouchEnd={handleAdminPressEnd}
            onTouchCancel={handleAdminPressEnd}
            onContextMenu={(event) => event.preventDefault()}
          >
            J-Space
          </strong>
        </div>
        <section className="search-panel">
          {isSummonActive || isTransitioning ? null : viewerNode ? (
            <div className="viewer-toolbar" data-gesture-block-3d="true" aria-label="圖片檢視工具列">
              <strong>{viewerNode.title}</strong>
              <div>
                <button data-gesture-clickable="true" onClick={() => setViewerResetKey((value) => value + 1)}>重置</button>
                {viewerNode.url ? (
                  <button data-gesture-clickable="true" data-gesture-href={viewerNode.url} onClick={() => openLink(viewerNode.url ?? '')}>原始連結</button>
                ) : null}
                <button
                  data-gesture-clickable="true"
                  onClick={() => {
                    setViewerNodeId(undefined)
                    setViewerLoadState('idle')
                  }}
                >
                  關閉
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="search-box">
                <span className="search-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" focusable="false">
                    <circle cx="10.5" cy="10.5" r="5.7" />
                    <path d="M15.2 15.2L20 20" />
                  </svg>
                </span>
                <input
                  aria-label="搜尋節點"
                  placeholder="探索"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
                {query ? <button className="clear-search" aria-label="清除搜尋" onClick={() => { setQuery(''); setFocusId(undefined); setHoveredId(undefined) }}>×</button> : null}
              </div>
              {results.length ? <div className="search-results">{results.map((node) => (
                <button key={node.id} onClick={() => { selectNode(node, 'search'); setQuery('') }}>{node.title}<small>{node.category}</small></button>
              ))}</div> : null}
            </>
          )}
        </section>
        <div className="camera-controls">
          {gestureEnabled || gestureStatus.cameraStatus === 'error' ? (
            <div className={`gesture-pill ${gestureStatus.activeGesture !== 'none' ? 'active' : ''}`}>
              <span />
              {gestureStatus.cameraStatus === 'requesting' ? '啟動中' :
                gestureStatus.cameraStatus === 'error' ? gestureStatus.message :
                  gestureStatus.activeGesture === 'zoomIn' ? '放大' :
                    gestureStatus.activeGesture === 'zoomOut' ? '縮小' :
                      gestureStatus.activeGesture === 'pan' ? '平移' :
                        gestureStatus.activeGesture === 'pointer' ? '游標' :
                          gestureStatus.activeGesture === 'rotate' ? '旋轉' :
                            hands.length ? '已偵測' : '待偵測'}
            </div>
          ) : null}
          <button
            className={`camera-button ${gestureEnabled ? 'active' : ''} ${gestureStatus.cameraStatus === 'error' ? 'error' : ''}`}
            aria-label={gestureEnabled ? '關閉手勢控制' : '開啟手勢控制'}
            onClick={() => setGestureEnabled((value) => !value)}
          >
            <svg className="camera-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M6.75 7.25h2.1l1.12-1.85h4.06l1.12 1.85h2.1a2.75 2.75 0 0 1 2.75 2.75v6.25A2.75 2.75 0 0 1 17.25 19H6.75A2.75 2.75 0 0 1 4 16.25V10a2.75 2.75 0 0 1 2.75-2.75Z" />
              <circle cx="12" cy="13" r="3.25" />
              <circle cx="17" cy="10.25" r="0.7" />
            </svg>
            <span className="camera-status-dot" aria-hidden="true" />
          </button>
          <button
            className={`settings-button ${settingsOpen ? 'active' : ''}`}
            aria-label={settingsOpen ? '關閉設定' : '開啟設定'}
            onClick={() => setSettingsOpen((value) => !value)}
          >
            <svg className="settings-icon" viewBox="0 0 24 24" preserveAspectRatio="xMidYMid meet" aria-hidden="true" focusable="false">
              <path d="M9.6 3.35h4.8l.55 2.18c.5.2.98.47 1.42.8l2.16-.63 2.4 4.15-1.61 1.55c.04.54.04 1.07 0 1.61l1.61 1.55-2.4 4.15-2.16-.63c-.44.33-.92.6-1.42.8l-.55 2.18H9.6l-.55-2.18a8.8 8.8 0 0 1-1.42-.8l-2.16.63-2.4-4.15 1.61-1.55a8.68 8.68 0 0 1 0-1.61L3.07 9.85l2.4-4.15 2.16.63c.44-.33.92-.6 1.42-.8L9.6 3.35Z" />
              <circle cx="12" cy="12.2" r="3.05" />
            </svg>
          </button>
        </div>
      </header>
      {settingsOpen && !isTransitioning ? (
        <section
          className="settings-panel"
          aria-label="設定面板"
          onPointerDownCapture={(event) => {
            if (!(event.target as HTMLElement).closest('.nebula-settings')) setCustomNebulaOpen(false)
          }}
        >
          <div className="settings-heading">
            <div>
              <strong>設定</strong>
            </div>
            <button className="icon-button" aria-label="關閉設定" onClick={() => setSettingsOpen(false)}>×</button>
          </div>
          <section className="nebula-settings" aria-label="星雲色彩">
            <div className="nebula-settings-heading">
              <strong>星雲色彩</strong>
            </div>
            <div className="nebula-preset-grid">
              {NEBULA_THEMES.map((theme) => (
                <button
                  key={theme.id}
                  className={`nebula-preset ${settings.selectedNebulaPreset === theme.id ? 'active' : ''}`}
                  type="button"
                  style={{
                    '--nebula-a': theme.preview[0],
                    '--nebula-b': theme.preview[1],
                    '--nebula-c': theme.preview[2],
                  } as CSSProperties}
                  onClick={() => {
                    setCustomNebulaOpen(false)
                    setSettings((current) => ({ ...current, selectedNebulaPreset: theme.id }))
                  }}
                >
                  <span aria-hidden="true" />
                  {theme.name}
                </button>
              ))}
            </div>
            <button
              className="custom-nebula-toggle"
              type="button"
              aria-expanded={customNebulaOpen}
              onClick={() => {
                setSettings((current) => ({ ...current, selectedNebulaPreset: 'custom' }))
                setCustomNebulaOpen((value) => !value)
              }}
            >
              自訂 {customNebulaOpen ? '▴' : '▾'}
            </button>
            {customNebulaOpen ? (
              <div className="custom-nebula-panel">
                {([
                  ['primary', '主色'],
                  ['secondary', '副色'],
                  ['accent', '點綴色'],
                ] as const).map(([key, label]) => (
                  <label className="color-control" key={key}>
                    <span>{label}</span>
                    <input
                      type="color"
                      value={settings.customNebulaColors[key]}
                      onChange={(event) => setSettings((current) => ({
                        ...current,
                        selectedNebulaPreset: 'custom',
                        customNebulaColors: {
                          ...current.customNebulaColors,
                          [key]: event.target.value,
                        },
                      }))}
                    />
                  </label>
                ))}
                <label className="range-control compact">
                  <span><strong>亮度</strong><small>{Math.round(settings.customNebulaBrightness * 100)}%</small></span>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    value={Math.round(settings.customNebulaBrightness * 100)}
                    style={{
                      '--value': getRangePercent(Math.round(settings.customNebulaBrightness * 100), 0, 100),
                    } as CSSProperties}
                    onChange={(event) => setSettings((current) => ({
                      ...current,
                      selectedNebulaPreset: 'custom',
                      customNebulaBrightness: Number(event.target.value) / 100,
                    }))}
                  />
                </label>
                <label className="range-control compact">
                  <span><strong>透明度</strong><small>{Math.round(settings.customNebulaOpacity * 100)}%</small></span>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    value={Math.round(settings.customNebulaOpacity * 100)}
                    style={{
                      '--value': getRangePercent(Math.round(settings.customNebulaOpacity * 100), 0, 100),
                    } as CSSProperties}
                    onChange={(event) => setSettings((current) => ({
                      ...current,
                      selectedNebulaPreset: 'custom',
                      customNebulaOpacity: Number(event.target.value) / 100,
                    }))}
                  />
                </label>
              </div>
            ) : null}
          </section>
          <label className="range-control">
            <span><strong>音樂音量</strong><small>{settings.musicVolume}%</small></span>
            <input
              type="range"
              min="0"
              max="100"
              value={settings.musicVolume}
              style={{ '--value': `${settings.musicVolume}%` } as CSSProperties}
              onChange={(event) => setSettings((current) => ({ ...current, musicVolume: Number(event.target.value), musicVolumeTouched: true }))}
            />
          </label>
          <label className="range-control">
            <span><strong>音效音量</strong><small>{settings.sfxVolume}%</small></span>
            <input
              type="range"
              min="0"
              max="100"
              value={settings.sfxVolume}
              style={{ '--value': `${settings.sfxVolume}%` } as CSSProperties}
              onChange={(event) => setSettings((current) => ({ ...current, sfxVolume: Number(event.target.value) }))}
            />
          </label>
          <div className="music-import">
            <div className="music-actions">
              <button onClick={() => musicInputRef.current?.click()}>匯入背景音樂</button>
              <button onClick={restoreDefaultSettings}>恢復預設值</button>
            </div>
            <small>{settings.backgroundMusicName ? `目前：${settings.backgroundMusicName}` : '尚未匯入背景音樂'}</small>
          </div>
        </section>
      ) : null}
      <SummonControls
        active={isSummonActive}
        stage={summonStage}
        maxNumberInput={summonMaxNumberInput}
        excludedInput={summonExcludedInput}
        remaining={summonStars.filter((star) => star.status === 'available' || star.status === 'selected' || star.status === 'armed').length}
        canClearResolved={summonStars.some((star) => star.status === 'resolved' || star.status === 'clearing')}
        clearingResolved={clearingResolved}
        onMaxNumberInputChange={setSummonMaxNumberInput}
        onMaxNumberCommit={commitSummonMaxNumber}
        onExcludedInputChange={setSummonExcludedInput}
        onClearResolved={clearResolvedStars}
        onStart={startSummon}
        onReset={resetSummon}
        onBackToMenu={backToSummonMenu}
        onExit={exitSummon}
      />
      {isAdmin && !isSummonActive && !isTransitioning ? (
        <div className="action-bar-shell">
          <nav className="action-bar" aria-label="主要功能">
            <div className="action-bar-track">
              <button data-gesture-clickable="true" onClick={() => setEditing('new')}>新增節點</button>
              <button data-gesture-clickable="true" onClick={() => selected && setEditing(selected)} disabled={!selected || isSystemNode(selected)}>編輯節點</button>
              <button data-gesture-clickable="true" onClick={() => selected && setRelationOpen(true)} disabled={!selected || isSystemNode(selected)}>新增關聯</button>
              <button data-gesture-clickable="true" onClick={uploadLocalDataToFirestore} disabled={firestoreUploading}>
                {firestoreUploading ? '同步中' : '同步資料'}
              </button>
              <button data-gesture-clickable="true" className="action-logout" onClick={handleAdminLogout}>登出</button>
            </div>
          </nav>
          {firestoreUploadMessage ? <span className="action-bar-status" aria-live="polite">{firestoreUploadMessage}</span> : null}
        </div>
      ) : null}
      {blockedExternalUrl ? (
        <div className="popup-blocked-pill" data-gesture-block-3d="true" role="status">
          <span>新視窗阻擋</span>
          <button
            type="button"
            data-gesture-clickable="true"
            data-gesture-navigate={blockedExternalUrl}
            onClick={() => {
              if (openExternalLink(blockedExternalUrl, setBlockedExternalUrl)) {
                setBlockedExternalUrl(undefined)
              }
            }}
          >
            開啟
          </button>
          <button type="button" data-gesture-clickable="true" onClick={() => setBlockedExternalUrl(undefined)}>關閉</button>
        </div>
      ) : null}
      {viewerNode || isSummonActive || isTransitioning ? null : (
        <NodeHUD
          node={selected}
          data={renderedData}
          isAdmin={isAdmin && !isSystemNode(selected)}
          hasActionBar={isAdmin && !isSystemNode(selected)}
          expanded={nodeHudExpanded}
          onExpandedChange={setNodeHudExpanded}
          glowKey={drawerGlow?.key}
          glowColor={drawerGlow?.color}
          glowSymbol={drawerGlow?.symbol}
          onEdit={setEditing}
          onDelete={async (node) => {
            if (confirm(`確定要刪除「${node.title}」嗎？\n\n與此節點相關的連線也會一併刪除。`)) {
              const next: KnowledgeData = {
                nodes: data.nodes.filter((item) => item.id !== node.id),
                links: data.links.filter((link) => link.source !== node.id && link.target !== node.id),
              }
              persist(next)
              const deleted = await deleteNodeFromFirestore(node.id, next)
              if (deleted) {
                clearSelection()
              } else {
                persist(data)
              }
            }
          }}
          onAddRelation={() => setRelationOpen(true)}
          onSelectRelatedNode={(node) => selectNode(node, 'relation')}
          onOpenExternalLink={openLink}
          onDeleteLink={async (link: KnowledgeLink) => {
            const next = { ...data, links: data.links.filter((item) => item.id !== link.id) }
            persist(next)
            const deleted = await deleteConnectionFromFirestore(link.id, next)
            if (!deleted) persist(data)
          }}
        />
      )}
      <input
        ref={musicInputRef}
        type="file"
        accept="audio/mpeg,audio/mp3,audio/wav,audio/x-wav,audio/mp4,audio/aac,.mp3,.wav,.m4a,.aac"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) {
            saveBackgroundMusic(file)
              .then(() => {
                audioManagerRef.current?.setBackgroundMusic(file)
                setSettings((current) => {
                  const shouldApplyDefaultMusicVolume = !current.musicVolumeTouched && !current.hasBackgroundMusic && current.musicVolume === 0
                  return {
                    ...current,
                    musicVolume: shouldApplyDefaultMusicVolume ? 80 : current.musicVolume,
                    backgroundMusicName: file.name,
                    hasBackgroundMusic: true,
                  }
                })
                audioManagerRef.current?.unlock()
              })
              .catch((error: unknown) => {
                console.debug('Background music import failed.', error)
                alert('背景音樂匯入失敗，請換一個音訊檔案再試。')
              })
          }
          event.currentTarget.value = ''
        }}
      />
      {isAdmin && editing ? (
        <NodeForm
          node={editing === 'new' ? undefined : editing}
          onCancel={() => setEditing(undefined)}
          onSubmit={async (value) => {
            const savedNode = editing === 'new' ? createKnowledgeNode(value) : updateKnowledgeNode(editing, value)
            const next = editing === 'new'
              ? { ...data, nodes: [...data.nodes, savedNode] }
              : { ...data, nodes: data.nodes.map((node) => node.id === editing.id ? savedNode : node) }
            persist(next)
            const saved = await saveNodeToFirestore(savedNode, next)
            if (saved) {
              setEditing(undefined)
            } else {
              persist(data)
            }
          }}
        />
      ) : null}
      {isAdmin && relationOpen && selected && !isSystemNode(selected) ? (
        <RelationForm
          node={selected}
          data={renderedData}
          onCancel={() => setRelationOpen(false)}
          onSubmit={async (target, relation) => {
            if (selected.id === target) {
              setRelationOpen(false)
              return
            }
            const exists = data.links.some((item) =>
              (item.source === selected.id && item.target === target) ||
              (item.source === target && item.target === selected.id),
            )
            if (exists) {
              alert('這兩個節點之間已存在關聯')
              return
            }
            const connection = createKnowledgeLink({ source: selected.id, target, relation: relation?.trim() || undefined })
            const next = { ...data, links: [...data.links, connection] }
            persist(next)
            const saved = await saveConnectionToFirestore(connection, next)
            if (saved) {
              setRelationOpen(false)
            } else {
              setData((current) => ({ ...current, links: current.links.filter((item) => item.id !== connection.id) }))
            }
          }}
        />
      ) : null}
      {adminLoginOpen ? (
        <div className="modal-backdrop admin-login-backdrop" role="presentation">
          <form className="modal admin-login-modal" onSubmit={handleAdminLogin}>
            <h2>管理者登入</h2>
            <label>
              Email
              <input
                type="email"
                autoComplete="username"
                value={adminEmail}
                onChange={(event) => setAdminEmail(event.target.value)}
                required
              />
            </label>
            <label>
              Password
              <input
                type="password"
                autoComplete="current-password"
                value={adminPassword}
                onChange={(event) => setAdminPassword(event.target.value)}
                required
              />
            </label>
            <div className="admin-login-error" aria-live="polite">
              {adminLoginError}
            </div>
            <div className="modal-actions">
              <button type="button" onClick={closeAdminLogin} disabled={adminLoggingIn}>取消</button>
              <button type="submit" disabled={adminLoggingIn}>{adminLoggingIn ? '登入中' : '登入'}</button>
            </div>
          </form>
        </div>
      ) : null}
    </main>
  )
}
