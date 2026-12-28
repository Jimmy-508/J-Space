import type { GestureName, NormalizedPoint } from './gestureTypes'

type Landmark = { x: number; y: number; z?: number }

const distance = (a: Landmark, b: Landmark) => Math.hypot(a.x - b.x, a.y - b.y)

const fingerExtended = (landmarks: Landmark[], tip: number, pip: number, wrist: number) =>
  distance(landmarks[tip], landmarks[wrist]) > distance(landmarks[pip], landmarks[wrist]) * 1.12

export const detectGesture = (landmarks: Landmark[]): GestureName => {
  if (landmarks.length < 21) return 'none'
  const wrist = 0
  const index = fingerExtended(landmarks, 8, 6, wrist)
  const middle = fingerExtended(landmarks, 12, 10, wrist)
  const ring = fingerExtended(landmarks, 16, 14, wrist)
  const pinky = fingerExtended(landmarks, 20, 18, wrist)
  const thumb = distance(landmarks[4], landmarks[17]) > distance(landmarks[2], landmarks[17]) * 1.06
  const foldedCount = [index, middle, ring, pinky].filter((extended) => !extended).length
  if (index && !middle && !ring && !pinky) return 'fistWithIndex'
  if (foldedCount >= 4) return 'fist'
  if ([thumb, index, middle, ring, pinky].filter(Boolean).length >= 4) return 'open'
  return 'none'
}

// Estimates how tightly a fist is clenched, 0 (barely folded) .. 1 (fully balled).
// Uses the middle/ring/pinky fingertips, which stay folded in both `fist` and
// `fistWithIndex`, normalized by the wrist -> middle-MCP palm length so hand
// size and camera distance cancel out. Returns undefined when it cannot be judged.
export const getFistGrip = (landmarks: Landmark[]): number | undefined => {
  if (landmarks.length < 21) return undefined
  const wrist = landmarks[0]
  const palmRef = distance(landmarks[0], landmarks[9])
  if (palmRef < 0.0001) return undefined
  const tips = [12, 16, 20]
  const averageTipRatio = tips.reduce((sum, tip) => sum + distance(landmarks[tip], wrist) / palmRef, 0) / tips.length
  // Open fingers sit near a 1.6-1.9 tip ratio; a tight fist folds them to ~0.95-1.1.
  const grip = (1.62 - averageTipRatio) / (1.62 - 0.98)
  return Math.min(1, Math.max(0, grip))
}

export const getPointerPoint = (landmarks: Landmark[]): NormalizedPoint => ({
  x: landmarks[9]?.x ?? landmarks[0]?.x ?? 0.5,
  y: landmarks[9]?.y ?? landmarks[0]?.y ?? 0.5,
})

export const getPalmCenter = (landmarks: Landmark[]): NormalizedPoint => {
  const ids = [0, 5, 9, 13, 17]
  const total = ids.reduce((sum, id) => ({
    x: sum.x + (landmarks[id]?.x ?? 0.5),
    y: sum.y + (landmarks[id]?.y ?? 0.5),
  }), { x: 0, y: 0 })
  return { x: total.x / ids.length, y: total.y / ids.length }
}

export const getPalmSize = (landmarks: Landmark[]) => {
  if (landmarks.length < 18) return 0.08
  return Math.max(0.035, distance(landmarks[5], landmarks[17]))
}

export const isPalmFacingCamera = (landmarks: Landmark[]) => {
  if (landmarks.length < 18) return false
  const palmWidth = distance(landmarks[5], landmarks[17])
  const palmHeight = distance(landmarks[0], landmarks[9])
  const zSpread = Math.abs((landmarks[9].z ?? 0) - (landmarks[0].z ?? 0))
  return palmWidth > 0.045 && palmHeight > 0.055 && zSpread < 0.12
}

export const getPalmSide = (landmarks: Landmark[]) => {
  if (landmarks.length < 18) return 0
  const dx = landmarks[5].x - landmarks[17].x
  const dy = landmarks[5].y - landmarks[17].y
  return dx / Math.max(0.0001, Math.hypot(dx, dy))
}
