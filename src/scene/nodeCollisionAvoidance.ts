import * as THREE from 'three'
import { SUMMON_NODE_ID } from '../system/systemNodes'
import type { KnowledgeNode } from '../types/knowledge'

export type Vec3 = {
  x: number
  y: number
  z: number
}

export type CollisionNodeSpec = {
  id: string
  position: Vec3
  radius: number
  scale?: number
  priority?: number
  orderKey?: string
}

export type CollisionPair = {
  idA: string
  idB: string
  distance: number
  minCenterDistance: number
  penetration: number
  exactOverlap: boolean
}

export type CollisionAvoidanceOptions = {
  defaultScale?: number
  safetyMargin?: number
  maxPushIterations?: number
  shellStep?: number
}

export type CollisionAvoidanceResult = {
  positions: Map<string, THREE.Vector3>
  initialCollisions: CollisionPair[]
  remainingCollisions: CollisionPair[]
  movedNodeIds: string[]
  maxDisplacement: number
}

export const NODE_BASE_RADII = {
  summon: 0.52,
  cluster: 0.74,
  content: 0.4,
  default: 0.34,
} as const

/**
 * Per-type radii so the graph reads as a star system, not a candy rack:
 * topic stars are clearly the largest bodies, project / website worlds
 * sit in the middle, resource moons are smaller, and file ice bodies are
 * the smallest things on the graph.
 */
export const NODE_TYPE_RADII: Record<string, number> = {
  topic: 0.6,
  project: 0.47,
  website: 0.45,
  resource: 0.36,
  file: 0.28,
}

/**
 * Maximum physical mesh scale applied to a knowledge node during hover/focus/selection
 * (see KnowledgeGraph3D active scale = 1.62). Halos and decorative orbits are excluded.
 */
export const MAX_NODE_VISUAL_SCALE = 1.62

/**
 * Extra physical surface clearance so neighboring stars can sit close without ever
 * intersecting even when adjacent nodes expand during hover/selection.
 */
export const DEFAULT_SAFETY_MARGIN = 0.28

export const CLUSTER_POSITIONS: Record<string, Readonly<Vec3>> = {
  '核心群集': { x: 0, y: 0, z: 0 },
  '資訊科技': { x: -12, y: 4, z: 0 },
  '教檢': { x: 10, y: 4, z: -3 },
  '教學資源': { x: -5, y: -8, z: 4 },
  '我的作品': { x: 11, y: -6, z: 3 },
}

export const SUMMON_NODE_POSITION: Readonly<Vec3> = { x: 0, y: -6.4, z: 6.5 }

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))
const EXACT_OVERLAP_EPSILON = 1e-6
const EXACT_OVERLAP_EPSILON_SQ = EXACT_OVERLAP_EPSILON * EXACT_OVERLAP_EPSILON
const SEPARATION_EPSILON = 1e-4
const DETECTION_EPSILON = 1e-6
const DEFAULT_MAX_PUSH_ITERATIONS = 32
const DEFAULT_SHELL_STEP = 0.22

export const isClusterNode = (node: Pick<KnowledgeNode, 'tags'>): boolean =>
  node.tags?.includes('cluster') ?? false

export const isContentNode = (
  node: Pick<KnowledgeNode, 'url' | 'contentType' | 'imageUrl' | 'type' | 'tags'>,
): boolean => (
  !!node.url
  || (node.contentType === 'image' && !!node.imageUrl)
  || ['resource', 'website', 'project', 'file'].includes(node.type)
) && !isClusterNode(node)

export const getKnowledgeNodeRadius = (
  node: Pick<KnowledgeNode, 'id' | 'url' | 'contentType' | 'imageUrl' | 'type' | 'tags'>,
): number => {
  if (node.id === SUMMON_NODE_ID) return NODE_BASE_RADII.summon
  const base = isClusterNode(node)
    ? NODE_BASE_RADII.cluster
    : NODE_TYPE_RADII[node.type] ?? (isContentNode(node) ? NODE_BASE_RADII.content : NODE_BASE_RADII.default)
  // Deterministic per-node size jitter (±10%): identical radii on every
  // ball were a big part of the "lollipop stand" read - real star systems
  // never line up this evenly. The summon node keeps its exact radius.
  const jitter = 0.9 + (fnv1a32(`${node.id}:radius`) / 0xffffffff) * 0.2
  return base * jitter
}

export const getEffectiveCollisionRadius = (
  radius: number,
  scale = MAX_NODE_VISUAL_SCALE,
): number => {
  const safeRadius = Number.isFinite(radius) && radius > 0 ? radius : NODE_BASE_RADII.default
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : MAX_NODE_VISUAL_SCALE
  return safeRadius * safeScale
}

export const getMinCenterDistance = (
  radiusA: number,
  scaleA: number,
  radiusB: number,
  scaleB: number,
  safetyMargin = DEFAULT_SAFETY_MARGIN,
): number => {
  const safeMargin = Number.isFinite(safetyMargin) && safetyMargin >= 0 ? safetyMargin : DEFAULT_SAFETY_MARGIN
  return getEffectiveCollisionRadius(radiusA, scaleA) + getEffectiveCollisionRadius(radiusB, scaleB) + safeMargin
}

const sanitizeVec3 = (pos: Readonly<Vec3>): THREE.Vector3 => new THREE.Vector3(
  Number.isFinite(pos.x) ? pos.x : 0,
  Number.isFinite(pos.y) ? pos.y : 0,
  Number.isFinite(pos.z) ? pos.z : 0,
)

const fnv1a32 = (input: string): number => {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/**
 * Deterministic 3D unit vector for separating two nodes with identical coordinates.
 * Guarantees finite, non-zero 3D direction with identical results across page reloads.
 */
export const getDeterministicSeparationDirection = (
  idA: string,
  idB: string,
  attempt = 0,
): THREE.Vector3 => {
  const h1 = fnv1a32(`${idA}\0${idB}\0${attempt}\0theta`)
  const h2 = fnv1a32(`${idB}\0${idA}\0${attempt}\0phi`)
  const u = (h1 + 0.5) / 4294967296
  const v = (h2 + 0.5) / 4294967296
  const theta = u * Math.PI * 2
  const y = v * 1.6 - 0.8
  const radial = Math.sqrt(Math.max(0, 1 - y * y))
  const direction = new THREE.Vector3(radial * Math.cos(theta), y, radial * Math.sin(theta))
  return direction.lengthSq() > 1e-12 ? direction.normalize() : new THREE.Vector3(1, 0, 0)
}

export class SpatialHash3D {
  readonly cellSize: number
  private readonly invCellSize: number
  private readonly cells = new Map<string, number[]>()

  constructor(cellSize: number) {
    this.cellSize = Number.isFinite(cellSize) && cellSize > 0.1 ? cellSize : 2.5
    this.invCellSize = 1 / this.cellSize
  }

  private getKey(cx: number, cy: number, cz: number): string {
    return `${cx},${cy},${cz}`
  }

  insert(index: number, pos: Readonly<Vec3>): void {
    const cx = Math.floor(pos.x * this.invCellSize)
    const cy = Math.floor(pos.y * this.invCellSize)
    const cz = Math.floor(pos.z * this.invCellSize)
    const key = this.getKey(cx, cy, cz)
    const bucket = this.cells.get(key)
    if (bucket) bucket.push(index)
    else this.cells.set(key, [index])
  }

  queryRadius(pos: Readonly<Vec3>, searchRadius: number): number[] {
    const radius = Math.max(0, searchRadius)
    const minX = Math.floor((pos.x - radius) * this.invCellSize)
    const maxX = Math.floor((pos.x + radius) * this.invCellSize)
    const minY = Math.floor((pos.y - radius) * this.invCellSize)
    const maxY = Math.floor((pos.y + radius) * this.invCellSize)
    const minZ = Math.floor((pos.z - radius) * this.invCellSize)
    const maxZ = Math.floor((pos.z + radius) * this.invCellSize)
    const result: number[] = []
    for (let cx = minX; cx <= maxX; cx += 1) {
      for (let cy = minY; cy <= maxY; cy += 1) {
        for (let cz = minZ; cz <= maxZ; cz += 1) {
          const bucket = this.cells.get(this.getKey(cx, cy, cz))
          if (!bucket) continue
          for (let i = 0; i < bucket.length; i += 1) {
            result.push(bucket[i])
          }
        }
      }
    }
    return result
  }
}

type PreparedNode = {
  id: string
  basePos: THREE.Vector3
  radius: number
  scale: number
  effectiveRadius: number
  priority: number
  orderKey: string
}

const compareOrderKey = (a: string, b: string): number => {
  if (a === b) return 0
  const timeA = Date.parse(a)
  const timeB = Date.parse(b)
  if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeA !== timeB) {
    return timeA - timeB
  }
  return a < b ? -1 : 1
}

const comparePreparedNodes = (a: PreparedNode, b: PreparedNode): number => {
  if (a.priority !== b.priority) return a.priority - b.priority
  const orderCmp = compareOrderKey(a.orderKey, b.orderKey)
  if (orderCmp !== 0) return orderCmp
  if (a.id === b.id) return 0
  return a.id < b.id ? -1 : 1
}

const prepareNodes = (
  nodes: readonly CollisionNodeSpec[],
  defaultScale: number,
): PreparedNode[] => nodes.map((node) => {
  const radius = Number.isFinite(node.radius) && node.radius > 0 ? node.radius : NODE_BASE_RADII.default
  const scale = Number.isFinite(node.scale) && (node.scale ?? 0) > 0 ? (node.scale as number) : defaultScale
  return {
    id: node.id,
    basePos: sanitizeVec3(node.position),
    radius,
    scale,
    effectiveRadius: getEffectiveCollisionRadius(radius, scale),
    priority: node.priority ?? 2,
    orderKey: node.orderKey ?? '',
  }
})

/**
 * Scans all nodes in 3D space using a spatial hash grid and reports every colliding pair
 * (exact coordinate overlap or physical sphere intersection within safetyMargin).
 */
export const detectNodeCollisions = (
  nodes: readonly CollisionNodeSpec[],
  options: CollisionAvoidanceOptions = {},
): CollisionPair[] => {
  if (nodes.length < 2) return []
  const defaultScale = options.defaultScale ?? MAX_NODE_VISUAL_SCALE
  const safetyMargin = options.safetyMargin ?? DEFAULT_SAFETY_MARGIN
  const prepared = prepareNodes(nodes, defaultScale)
  let maxEffectiveRadius = 0
  for (let i = 0; i < prepared.length; i += 1) {
    if (prepared[i].effectiveRadius > maxEffectiveRadius) {
      maxEffectiveRadius = prepared[i].effectiveRadius
    }
  }
  const cellSize = Math.max(2.5, maxEffectiveRadius * 2 + safetyMargin)
  const grid = new SpatialHash3D(cellSize)
  const collisions: CollisionPair[] = []

  for (let i = 0; i < prepared.length; i += 1) {
    const current = prepared[i]
    const searchRadius = current.effectiveRadius + maxEffectiveRadius + safetyMargin
    const neighborIndices = grid.queryRadius(current.basePos, searchRadius)
    for (let k = 0; k < neighborIndices.length; k += 1) {
      const other = prepared[neighborIndices[k]]
      const dx = current.basePos.x - other.basePos.x
      const dy = current.basePos.y - other.basePos.y
      const dz = current.basePos.z - other.basePos.z
      const distSq = dx * dx + dy * dy + dz * dz
      const minCenterDistance = current.effectiveRadius + other.effectiveRadius + safetyMargin
      if (distSq < (minCenterDistance - DETECTION_EPSILON) * (minCenterDistance - DETECTION_EPSILON)) {
        const distance = Math.sqrt(distSq)
        collisions.push({
          idA: other.id,
          idB: current.id,
          distance,
          minCenterDistance,
          penetration: minCenterDistance - distance,
          exactOverlap: distSq <= EXACT_OVERLAP_EPSILON_SQ,
        })
      }
    }
    grid.insert(i, current.basePos)
  }

  return collisions
}

type PlacedNode = {
  id: string
  pos: THREE.Vector3
  effectiveRadius: number
}

const findCollidingNeighbors = (
  candidate: Readonly<Vec3>,
  effectiveRadius: number,
  placed: readonly PlacedNode[],
  grid: SpatialHash3D,
  maxPlacedRadius: number,
  safetyMargin: number,
): Array<{ node: PlacedNode; dx: number; dy: number; dz: number; distance: number; minDist: number }> => {
  if (placed.length === 0) return []
  const searchRadius = effectiveRadius + maxPlacedRadius + safetyMargin + SEPARATION_EPSILON
  const indices = grid.queryRadius(candidate, searchRadius)
  const hits: Array<{ node: PlacedNode; dx: number; dy: number; dz: number; distance: number; minDist: number }> = []
  for (let i = 0; i < indices.length; i += 1) {
    const other = placed[indices[i]]
    const dx = candidate.x - other.pos.x
    const dy = candidate.y - other.pos.y
    const dz = candidate.z - other.pos.z
    const distSq = dx * dx + dy * dy + dz * dz
    const minDist = effectiveRadius + other.effectiveRadius + safetyMargin
    if (distSq < minDist * minDist) {
      hits.push({
        node: other,
        dx,
        dy,
        dz,
        distance: Math.sqrt(distSq),
        minDist,
      })
    }
  }
  return hits
}

const hasAnyCollision = (
  candidate: Readonly<Vec3>,
  effectiveRadius: number,
  placed: readonly PlacedNode[],
  grid: SpatialHash3D,
  maxPlacedRadius: number,
  safetyMargin: number,
): boolean => {
  if (placed.length === 0) return false
  const searchRadius = effectiveRadius + maxPlacedRadius + safetyMargin + SEPARATION_EPSILON
  const indices = grid.queryRadius(candidate, searchRadius)
  for (let i = 0; i < indices.length; i += 1) {
    const other = placed[indices[i]]
    const dx = candidate.x - other.pos.x
    const dy = candidate.y - other.pos.y
    const dz = candidate.z - other.pos.z
    const minDist = effectiveRadius + other.effectiveRadius + safetyMargin
    if (dx * dx + dy * dy + dz * dz < minDist * minDist) return true
  }
  return false
}

const findNearestCollisionFreeShellPosition = (
  basePos: THREE.Vector3,
  nodeId: string,
  effectiveRadius: number,
  placed: readonly PlacedNode[],
  grid: SpatialHash3D,
  maxPlacedRadius: number,
  safetyMargin: number,
  shellStep: number,
  preferredDirection: THREE.Vector3,
): THREE.Vector3 => {
  const seed = fnv1a32(`${nodeId}\0shell-rotation`)
  const azimuthOffset = ((seed & 0xffff) / 0xffff) * Math.PI * 2
  const tiltAngle = ((((seed >>> 16) & 0xffff) / 0xffff) - 0.5) * Math.PI
  const cosTilt = Math.cos(tiltAngle)
  const sinTilt = Math.sin(tiltAngle)
  const candidate = new THREE.Vector3()
  const bestOnShell = new THREE.Vector3()

  for (let shell = 1; shell <= 400; shell += 1) {
    const radius = shell * shellStep
    const sampleCount = Math.min(96, 18 + shell * 6)
    let foundOnShell = false
    let bestAlignment = -Infinity

    for (let sample = 0; sample < sampleCount; sample += 1) {
      const t = (sample + 0.5) / sampleCount
      const sy = 1 - 2 * t
      const ring = Math.sqrt(Math.max(0, 1 - sy * sy))
      const phi = azimuthOffset + sample * GOLDEN_ANGLE
      const lx = ring * Math.cos(phi)
      const lz = ring * Math.sin(phi)
      // Deterministic 3D tilt around X-axis so shell samples never align to a grid
      const rx = lx
      const ry = sy * cosTilt - lz * sinTilt
      const rz = sy * sinTilt + lz * cosTilt

      candidate.set(
        basePos.x + rx * radius,
        basePos.y + ry * radius,
        basePos.z + rz * radius,
      )
      if (!hasAnyCollision(candidate, effectiveRadius, placed, grid, maxPlacedRadius, safetyMargin)) {
        const alignment = rx * preferredDirection.x + ry * preferredDirection.y + rz * preferredDirection.z
        if (!foundOnShell || alignment > bestAlignment) {
          foundOnShell = true
          bestAlignment = alignment
          bestOnShell.copy(candidate)
        }
      }
    }

    if (foundOnShell) {
      return bestOnShell
    }
  }

  // Unreachable in practice, but guarantees a finite collision-free fallback outside all placed nodes
  let maxRadiusFromBase = 0
  for (let i = 0; i < placed.length; i += 1) {
    const dist = basePos.distanceTo(placed[i].pos) + placed[i].effectiveRadius
    if (dist > maxRadiusFromBase) maxRadiusFromBase = dist
  }
  const fallbackDir = preferredDirection.lengthSq() > 1e-6
    ? preferredDirection.clone().normalize()
    : getDeterministicSeparationDirection(nodeId, 'fallback', 0)
  return basePos.clone().addScaledVector(fallbackDir, maxRadiusFromBase + effectiveRadius + safetyMargin + 1)
}

/**
 * Resolves all 3D sphere collisions deterministically with minimal displacement.
 * Earlier-priority / older nodes remain stationary while newer or lower-priority
 * colliding nodes are nudged to the nearest valid 3D position.
 */
export const resolveNodeCollisions = (
  nodes: readonly CollisionNodeSpec[],
  options: CollisionAvoidanceOptions = {},
): CollisionAvoidanceResult => {
  const defaultScale = options.defaultScale ?? MAX_NODE_VISUAL_SCALE
  const safetyMargin = options.safetyMargin ?? DEFAULT_SAFETY_MARGIN
  const maxPushIterations = options.maxPushIterations ?? DEFAULT_MAX_PUSH_ITERATIONS
  const shellStep = options.shellStep ?? DEFAULT_SHELL_STEP

  const initialCollisions = detectNodeCollisions(nodes, { defaultScale, safetyMargin })
  const prepared = prepareNodes(nodes, defaultScale).sort(comparePreparedNodes)

  let maxEffectiveRadius = 0
  for (let i = 0; i < prepared.length; i += 1) {
    if (prepared[i].effectiveRadius > maxEffectiveRadius) {
      maxEffectiveRadius = prepared[i].effectiveRadius
    }
  }
  const cellSize = Math.max(2.5, maxEffectiveRadius * 2 + safetyMargin)
  const grid = new SpatialHash3D(cellSize)
  const placed: PlacedNode[] = []
  let maxPlacedRadius = 0

  const positions = new Map<string, THREE.Vector3>()
  const movedNodeIds: string[] = []
  let maxDisplacement = 0

  for (let i = 0; i < prepared.length; i += 1) {
    const node = prepared[i]
    const candidate = node.basePos.clone()
    let preferredDirection = new THREE.Vector3(0, 0, 0)

    let hits = findCollidingNeighbors(candidate, node.effectiveRadius, placed, grid, maxPlacedRadius, safetyMargin)
    if (hits.length > 0) {
      for (let iter = 0; iter < maxPushIterations && hits.length > 0; iter += 1) {
        let pushX = 0
        let pushY = 0
        let pushZ = 0
        let maxOverlap = 0

        for (let h = 0; h < hits.length; h += 1) {
          const hit = hits[h]
          const overlap = hit.minDist - hit.distance + SEPARATION_EPSILON
          if (overlap > maxOverlap) maxOverlap = overlap

          if (hit.distance <= EXACT_OVERLAP_EPSILON) {
            const dir = getDeterministicSeparationDirection(node.id, hit.node.id, iter)
            pushX += dir.x * overlap
            pushY += dir.y * overlap
            pushZ += dir.z * overlap
          } else {
            const invDist = 1 / hit.distance
            pushX += hit.dx * invDist * overlap
            pushY += hit.dy * invDist * overlap
            pushZ += hit.dz * invDist * overlap
          }
        }

        if (hits.length > 1) {
          const pushLen = Math.hypot(pushX, pushY, pushZ)
          if (pushLen < maxOverlap * 0.25) {
            // Opposing pushes nearly cancelled inside a tight pocket: apply deterministic 3D symmetry breaker
            const escape = getDeterministicSeparationDirection(node.id, hits[0].node.id, iter + 17)
            pushX += escape.x * (maxOverlap + 0.14)
            pushY += escape.y * (maxOverlap + 0.14)
            pushZ += escape.z * (maxOverlap + 0.14)
          } else {
            // Dampen multi-collider sum slightly to avoid overshooting past nearby space
            const scale = Math.min(1, (maxOverlap * 1.15) / pushLen)
            pushX *= scale
            pushY *= scale
            pushZ *= scale
          }
        }

        if (iter === 0) {
          preferredDirection.set(pushX, pushY, pushZ)
          if (preferredDirection.lengthSq() > 1e-12) preferredDirection.normalize()
        }

        candidate.x += pushX
        candidate.y += pushY
        candidate.z += pushZ

        hits = findCollidingNeighbors(candidate, node.effectiveRadius, placed, grid, maxPlacedRadius, safetyMargin)
      }

      if (hits.length > 0 || !Number.isFinite(candidate.x + candidate.y + candidate.z)) {
        const fallbackDir = preferredDirection.lengthSq() > 1e-6
          ? preferredDirection
          : getDeterministicSeparationDirection(node.id, hits[0]?.node.id ?? 'origin', 0)
        const resolved = findNearestCollisionFreeShellPosition(
          node.basePos,
          node.id,
          node.effectiveRadius,
          placed,
          grid,
          maxPlacedRadius,
          safetyMargin,
          shellStep,
          fallbackDir,
        )
        candidate.copy(resolved)
      }
    }

    const displacement = candidate.distanceTo(node.basePos)
    if (displacement > EXACT_OVERLAP_EPSILON) {
      movedNodeIds.push(node.id)
      if (displacement > maxDisplacement) maxDisplacement = displacement
    }

    const placedIndex = placed.length
    placed.push({ id: node.id, pos: candidate, effectiveRadius: node.effectiveRadius })
    grid.insert(placedIndex, candidate)
    if (node.effectiveRadius > maxPlacedRadius) maxPlacedRadius = node.effectiveRadius
    positions.set(node.id, candidate)
  }

  const resolvedSpecs: CollisionNodeSpec[] = prepared.map((node) => {
    const pos = positions.get(node.id) ?? node.basePos
    return {
      id: node.id,
      position: { x: pos.x, y: pos.y, z: pos.z },
      radius: node.radius,
      scale: node.scale,
      priority: node.priority,
      orderKey: node.orderKey,
    }
  })

  const remainingCollisions = detectNodeCollisions(resolvedSpecs, { defaultScale, safetyMargin })

  return {
    positions,
    initialCollisions,
    remainingCollisions,
    movedNodeIds,
    maxDisplacement,
  }
}

const compareKnowledgeNodesCanonical = (a: KnowledgeNode, b: KnowledgeNode): number => {
  const orderCmp = compareOrderKey(a.createdAt ?? '', b.createdAt ?? '')
  if (orderCmp !== 0) return orderCmp
  if (a.id === b.id) return 0
  return a.id < b.id ? -1 : 1
}

/**
 * Generates deterministic, count-independent base 3D coordinates for J-Space knowledge nodes
 * around their natural cluster centers, then applies 3D sphere collision avoidance.
 */
export const buildKnowledgeBaseSpecs = (
  nodes: readonly KnowledgeNode[],
  scale = MAX_NODE_VISUAL_SCALE,
): CollisionNodeSpec[] => {
  const clusterNodes: KnowledgeNode[] = []
  const groupedRegular = new Map<string, KnowledgeNode[]>()
  const specs: CollisionNodeSpec[] = []

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]
    if (node.id === SUMMON_NODE_ID) {
      specs.push({
        id: node.id,
        position: { ...SUMMON_NODE_POSITION },
        radius: getKnowledgeNodeRadius(node),
        scale,
        priority: 0,
        orderKey: '0',
      })
      continue
    }
    if (isClusterNode(node)) {
      clusterNodes.push(node)
      continue
    }
    const group = node.category ?? '核心群集'
    const bucket = groupedRegular.get(group)
    if (bucket) bucket.push(node)
    else groupedRegular.set(group, [node])
  }

  clusterNodes.sort(compareKnowledgeNodesCanonical)
  clusterNodes.forEach((node, clusterIndex) => {
    const angle = clusterIndex * 1.35
    specs.push({
      id: node.id,
      position: {
        x: Math.cos(angle) * 5,
        y: Math.sin(angle) * 2.2,
        z: Math.sin(angle) * 5,
      },
      radius: getKnowledgeNodeRadius(node),
      scale,
      priority: 1,
      orderKey: node.createdAt ?? '',
    })
  })

  groupedRegular.forEach((siblings, group) => {
    siblings.sort(compareKnowledgeNodesCanonical)
    const center = CLUSTER_POSITIONS[group] ?? CLUSTER_POSITIONS['核心群集']
    siblings.forEach((node, siblingIndex) => {
      const shell = Math.floor(siblingIndex / 12)
      const angle = siblingIndex * GOLDEN_ANGLE
      const radius = 2.4 + (siblingIndex % 3) * 1.25 + shell * 1.75
      const yAmplitude = 1.6 + shell * 0.45
      specs.push({
        id: node.id,
        position: {
          x: center.x + Math.cos(angle) * radius,
          y: center.y + Math.sin(angle * 1.7) * yAmplitude,
          z: center.z + Math.sin(angle) * radius,
        },
        radius: getKnowledgeNodeRadius(node),
        scale,
        priority: 2,
        orderKey: node.createdAt ?? '',
      })
    })
  })

  return specs
}

export const createKnowledgeLayout = (
  nodes: readonly KnowledgeNode[],
  options: CollisionAvoidanceOptions = {},
): CollisionAvoidanceResult => {
  const defaultScale = options.defaultScale ?? MAX_NODE_VISUAL_SCALE
  const specs = buildKnowledgeBaseSpecs(nodes, defaultScale)
  return resolveNodeCollisions(specs, { ...options, defaultScale })
}
