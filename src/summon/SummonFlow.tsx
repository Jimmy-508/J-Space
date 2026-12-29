import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SummonTouchDrain } from '../scene/KnowledgeGraph3D'

// Screen-space point for the absorption flow endpoints (the star
// being drained and the black hole drinking it).
type FlowPoint = { x: number; y: number }

// Deterministic per-particle randoms for the absorption plasma field:
// stable across frames (seeded by particle index), so each mote keeps
// its own size / speed / lane / turbulence phase instead of flickering.
const plasmaRand = (index: number, salt: number) => {
  const value = Math.sin(index * 127.1 + salt * 311.7) * 43758.5453
  return value - Math.floor(value)
}

// The absorption plasma stream: torn stellar matter flowing from a
// star (target) into a black hole (sink) along a bent centreline -
// fat embers for volume, fast sparks that heat up and converge on
// the horizon, velocity streaks, a torn source at the star and a
// sink glow at the hole. Born as the gesture (fist) path's flow;
// the touch path's absorbing beat replays the same stream with
// its drain progress driving flowTime / power.
export function SummonPlasmaFlow({
  target,
  sink,
  flowTime,
  power,
  flowId,
  handIndex,
}: {
  target: FlowPoint
  sink: FlowPoint
  flowTime: number
  power: number
  flowId: string
  handIndex: number
}) {
  const dx = sink.x - target.x
  const dy = sink.y - target.y
  const length = Math.hypot(dx, dy)
  const nx = length ? -dy / length : 0
  const ny = length ? dx / length : 0
  const ux = length ? dx / length : 0
  const uy = length ? dy / length : 0
  const bend = (length * 0.16 + 52 + handIndex * 18) * (handIndex % 2 ? -1 : 1)
  const midX = (sink.x + target.x) / 2 + nx * bend
  const midY = (sink.y + target.y) / 2 + ny * bend
  const sample = (t: number, lane = 0) => {
    const eased = 1 - Math.pow(1 - t, 2.15)
    const baseX = (1 - eased) * (1 - eased) * target.x + 2 * (1 - eased) * eased * midX + eased * eased * sink.x
    const baseY = (1 - eased) * (1 - eased) * target.y + 2 * (1 - eased) * eased * midY + eased * eased * sink.y
    const spiral = Math.max(0, (t - 0.58) / 0.42)
    const sourceSpread = Math.max(0, 1 - t / 0.28)
    const lanePhase = lane * 1.83 + flowTime * (6.5 + power * 6)
    const orbit = Math.sin(t * 18 + lanePhase) + Math.sin(t * 37 + lanePhase * 0.42) * 0.34
    const swirl = (sourceSpread * (24 + lane % 5 * 6) + spiral * (58 * (1 - spiral) + 9)) * orbit
    const sinkPull = spiral * spiral * (18 + (lane % 4) * 4)
    return {
      x: baseX + nx * swirl + ux * sinkPull - ux * sourceSpread * (8 + (lane % 4) * 3),
      y: baseY + ny * swirl + uy * sinkPull - uy * sourceSpread * (8 + (lane % 4) * 3),
    }
  }
  // Clean centerline of the flow (same easing + quadratic bezier as
  // sample(), without the lane swirl) carrying the plasma band.
  const bandPoint = (t: number) => {
    const eased = 1 - Math.pow(1 - t, 2.15)
    return {
      x: (1 - eased) * (1 - eased) * target.x + 2 * (1 - eased) * eased * midX + eased * eased * sink.x,
      y: (1 - eased) * (1 - eased) * target.y + 2 * (1 - eased) * eased * midY + eased * eased * sink.y,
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
      Math.sin(t * 26 + seedPhase * 12.56 + flowTime * (2.2 + seedLane * 2.6))
      + Math.sin(t * 49 + seedLane * 21 + flowTime * 4.3) * 0.38
    ) * halfWidth * 0.5 * turbEnvelope
    const lateral = (seedLane * 2 - 1) * halfWidth * (1 - t * 0.38) + turb * (1 - t * 0.5)
    return { x: center.x - ty * lateral, y: center.y + tx * lateral }
  }
  // Temperature ramp along the flow: star gold -> amber -> white-hot.
  const flowColor = (t: number) => `rgb(255, ${Math.round(196 + 52 * t)}, ${Math.round(84 + 140 * t * t)})`
  const bandGradientId = `summon-plasma-${flowId}`
  return (
    <g key={`summon-absorption-${flowId}`} className="summon-absorption">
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
        const t = (flowTime * speed + rPhase + handIndex * 0.23) % 1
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
        const t = (flowTime * speed + rPhase + handIndex * 0.17) % 1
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
          const angle = index * 0.75 + flowTime * (2.2 + power * 3)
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
        const t = (flowTime * speed + index * 0.047 + handIndex * 0.13) % 1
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
        cx={sink.x}
        cy={sink.y}
        r={16 + power * 14 + Math.sin(flowTime * 26) * 2.5}
        fill={`url(#${bandGradientId}-sink)`}
        opacity={0.55 + power * 0.4}
      />
    </g>
)
}

// Touch/mouse energy-flow overlay: from the moment the pointer goes
// down on a selected star, the scene publishes the live flow state to
// a shared ref every frame; this layer replays the gesture path's
// plasma stream (SummonPlasmaFlow) between the star and the hole -
// through the whole charging beat (power ramping with the grip) and
// seamlessly into the absorbing beat (power continuing to full) - so
// the star's energy is seen leaving the star and funnelling into the
// hole from the press itself, not just once the hole starts draining.
// The scene owns one continuous flow clock across both beats, so the
// stream never restarts at the release seam. Exported for the QA
// harness.
export function TouchDrainFlowOverlay({
  drainRef,
  viewportSize,
}: {
  drainRef: { current: SummonTouchDrain | undefined }
  viewportSize: { width: number; height: number }
}) {
  const [snapshot, setSnapshot] = useState<SummonTouchDrain | undefined>(undefined)
  useEffect(() => {
    let frame = 0
    const tick = () => {
      const value = drainRef.current
      setSnapshot((current) => {
        if (!value) return current === undefined ? current : undefined
        if (current
          && current.drain === value.drain
          && current.power === value.power
          && current.flowTime === value.flowTime
          && current.starPoint.x === value.starPoint.x
          && current.starPoint.y === value.starPoint.y
          && current.holePoint.x === value.holePoint.x
          && current.holePoint.y === value.holePoint.y) return current
        return {
          starPoint: { ...value.starPoint },
          holePoint: { ...value.holePoint },
          drain: value.drain,
          power: value.power,
          flowTime: value.flowTime,
        }
      })
      frame = window.requestAnimationFrame(tick)
    }
    frame = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(frame)
  }, [drainRef])
  if (!snapshot) return null
  return createPortal(
    <svg
      className="touch-drain-layer"
      viewBox={`0 0 ${viewportSize.width} ${viewportSize.height}`}
      aria-hidden="true"
    >
      <SummonPlasmaFlow
        target={snapshot.starPoint}
        sink={snapshot.holePoint}
        flowTime={snapshot.flowTime}
        power={snapshot.power}
        flowId="touch"
        handIndex={0}
      />
    </svg>,
    document.body,
  )
}
