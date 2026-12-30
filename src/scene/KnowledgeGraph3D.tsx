import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import type { KnowledgeData, KnowledgeNode } from '../types/knowledge'
import type { TrackedHand } from '../gesture/gestureTypes'
import { ImageContentViewer3D, type ImageViewerLoadState } from './ImageContentViewer'
import { createBrightStarfield, createGalaxyBand, createStarfield } from './Starfield'
import type { NebulaTheme } from './nebulaThemes'
import { applyStardustToHex, applyThemeToEmissiveHex, applyThemeToPalette, getActiveCelestialTheme, shiftColorHue, stardustDustPool } from './celestialThemes'
import { SUMMON_NODE_ID } from '../system/systemNodes'
import { toVector3, type SummonStar } from '../summon/summonUtils'
import {
  createKnowledgeLayout,
  getKnowledgeNodeRadius,
  isClusterNode,
  isContentNode,
  MAX_NODE_VISUAL_SCALE,
} from './nodeCollisionAvoidance'

type SelectionSource = 'touch' | 'mouse' | 'pointerGesture' | 'search'

// Live state of the pointer-summoned black hole's energy flow,
// written by the scene into a shared ref every frame so App can draw
// the star -> hole energy flow (the gesture path's plasma stream) over
// the canvas. The stream starts the moment the pointer goes down:
// `power` ramps with the charge grip through the charging beat and
// continues seamlessly into the absorbing beat's `drain`, while
// `flowTime` is one continuous stream clock across both beats, so
// the flow never restarts or jumps at the release seam.
export type SummonTouchDrain = {
  starPoint: { x: number; y: number }
  holePoint: { x: number; y: number }
  drain: number
  power: number
  flowTime: number
}

type Props = {
  data: KnowledgeData
  selectedId?: string
  hoveredId?: string
  focusId?: string
  controlResetKey?: number
  gestureControl?: {
    activeGesture: 'none' | 'zoomIn' | 'zoomOut' | 'pan' | 'pointer' | 'rotate'
    zoomDelta: number
    panDelta: { x: number; y: number }
    pointerScreen?: { x: number; y: number }
    rotateDelta: { x: number; y: number }
  }
  gesturePointerBlocked?: boolean
  isGesturePointerOverUi?: (screenPoint: { x: number; y: number }) => HTMLElement | undefined
  viewerNode?: KnowledgeNode
  viewerResetKey?: number
  onViewerLoadStateChange?: (state: ImageViewerLoadState) => void
  onSelect: (node: KnowledgeNode, source: SelectionSource) => void
  onHover: (id?: string) => void
  onClearSelection: () => void
  immersive?: boolean
  nebulaTheme: NebulaTheme
  appMode?: 'universe' | 'summon'
  // Summon transition lifecycle (v1.2.1): appMode is now ONLY the
  // settled scene mode and flips mid-transition under the blur cover;
  // this prop carries the transition itself — set when the ride
  // starts, cleared when it completes — so the scene can run the
  // stardust + blur envelope across the flip.
  summonTransitionDirection?: 'enter' | 'exit'
  summonStage?: 'setup' | 'deploying' | 'drawing'
  summonStars?: SummonStar[]
  selectedSummonStarId?: string
  armedSummonStarId?: string
  holdingSummonStarId?: string
  summonBlackHoleOcclusions?: Array<{ point: { x: number; y: number }; scale: number; grip?: number }>
  resultReturnStarId?: string
  summonedResult?: number
  hands?: TrackedHand[]
  onSummonStarSelect?: (id: string) => void
  onSummonStarClearSelection?: () => void
  onSummonStarArm?: (id: string) => void
  onSummonStarHoldChange?: (id?: string) => void
  onSummonStarTrigger?: (id: string) => void
  onSummonResultTargetChange?: (point?: { x: number; y: number }) => void
  // Touch/mouse black hole: the scene reports the hole's screen point
  // when a pointer charge summons one, so App can burst the result
  // numeral out of the hole. Gesture (fist) holes never report here.
  onSummonBlackHoleOriginChange?: (point?: { x: number; y: number }) => void
  // Touch/mouse drain flow: while the pointer-summoned hole absorbs,
  // the scene writes the live drain state into this shared ref every
  // frame (star screen point, hole point, drain progress). Gesture
  // (fist) holes never write here - their flow is the hand overlay's.
  summonTouchDrainRef?: { current: SummonTouchDrain | undefined }
  onSelectionJourney?: (info: { nodeId: string; color: string; point: { x: number; y: number } }) => void
}

// Value re-grade (this round, same principle as the summon palettes):
// hues are IDENTICAL (215/150/40/265/219 degrees) - only saturation
// and lightness moved, so every body reads as a luminous object
// against the dark universe instead of a dim ball sinking into it.
// Website gold goes richer and slightly deeper (pale straw -> saturn
// gold) so the painter's dark tints land on amber, not mud-brown;
// file ice-blue gains real saturation so it reads translucent ice,
// not grey. The nebula background is NOT lifted - contrast comes
// from the bodies themselves.
const typeColors: Record<string, number> = {
  topic: 0x93c9fd,
  resource: 0x9dedca,
  website: 0xfed84b,
  project: 0xcfa2fd,
  file: 0xd1e0f9,
}

// Solar grade (v1.2.0, Jimmy's ruling): the summon node is a fixed
// built-in system body, and its one fixed colour is now the sun — a
// saturated solar gold core over amber and deep-orange glows, replacing
// the pale straw gold it shipped with.
const summonNodeColors = {
  core: 0xffd23e,
  midGlow: 0xf59a1d,
  outerGlow: 0xcc6a08,
}

// Value re-grade (this round): the previous "jewel" cores still sat
// at HSL lightness 26-34 - deep gem shades whose VALUE ceiling capped
// every downstream lift (three rounds of raising emissive floors
// could not fix a base colour that dark, and the night side sank into
// the background). Hues are untouched; lightness now sits at 41-49 so
// the palettes read as GLOWING gems - bright violet / teal / blue /
// gold - and the day/night contrast in the core shader patch does the
// separation work instead of a flat overall lift.
const summonStarPalettes = [
  { core: 0x4b8dec, glow: 0xbed1f5, halo: 0xe0edff, particle: 0xf9fdff },
  { core: 0x27e8df, glow: 0xa7e8e1, halo: 0xd1f1ec, particle: 0xeefffc },
  { core: 0x7b66e3, glow: 0xc2b8ea, halo: 0xe7e2ff, particle: 0xf7f4ff },
  { core: 0xfdb800, glow: 0xfbcc58, halo: 0xf4dba4, particle: 0xfff4d8 },
  { core: 0xc873dc, glow: 0xdcb2e4, halo: 0xeedcf3, particle: 0xfff5ff },
  { core: 0x84cae0, glow: 0xd2edf5, halo: 0xf7feff, particle: 0xffffff },
]

const getNodeColor = (node?: KnowledgeNode) => {
  if (node?.id === SUMMON_NODE_ID) return summonNodeColors.core
  return typeColors[node?.type ?? 'topic'] ?? typeColors.topic
}

const makeHaloMaterial = (color: number, opacity: number) => new THREE.MeshBasicMaterial({
  color,
  transparent: true,
  opacity,
  blending: THREE.AdditiveBlending,
  depthWrite: false,
})

/**
 * LIGHT-LAYER CONTRACT — halo SHELLS (see docs/layer-contract.md).
 *
 * Isolation experiment (2026-12-28, qa-skin/iso-*): the translucent
 * "plate" that kept washing over labels was the related-node halo — a
 * plain transparent sphere shell at a FIXED radius (0.56 world units),
 * i.e. a filled colour disc ~1.6x the diameter of the small node it
 * wrapped. Any filled transparent shell is a plate waiting to slide
 * behind a label, so sphere shells are now FRESNEL RIM shells built
 * only here: alpha = pow(1 - |dot(N, V)|, 2.4) * uOpacity. Across the
 * whole disc face — which includes the label band — the contribution
 * is ~0 by construction; only a thin limb ring glows. Flat rings keep
 * using makeHaloMaterial above (they are annuli, not filled discs).
 * Shell radius must stay proportional to the body (call sites), never
 * a fixed world size.
 */
const makeHaloShellMaterial = (color: number, opacity: number) => new THREE.ShaderMaterial({
  uniforms: {
    uColor: { value: new THREE.Color(color) },
    uOpacity: { value: opacity },
  },
  vertexShader: `
    varying vec3 vNormalV;
    varying vec3 vViewDir;
    void main() {
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      vNormalV = normalize(normalMatrix * normal);
      vViewDir = normalize(-mv.xyz);
      gl_Position = projectionMatrix * mv;
    }
  `,
  fragmentShader: `
    uniform vec3 uColor;
    uniform float uOpacity;
    varying vec3 vNormalV;
    varying vec3 vViewDir;
    void main() {
      float facing = abs(dot(normalize(vNormalV), normalize(vViewDir)));
      float rim = pow(1.0 - facing, 2.4);
      gl_FragColor = vec4(uColor, rim * uOpacity);
    }
  `,
  transparent: true,
  depthWrite: false,
  depthTest: true,
  blending: THREE.AdditiveBlending,
})

/** Opacity writer that drives both plain materials and contract shells. */
const setLayerOpacity = (material: THREE.Material, value: number) => {
  const shader = material as THREE.ShaderMaterial
  if (shader.uniforms?.uOpacity) shader.uniforms.uOpacity.value = value
  else material.opacity = value
}

// Back-arc-only patch for tilted node rings (gas-giant planet rings,
// summon-node dust / thin rings). THE label-striking circle was a tilted
// ring's FRONT arc: the ring is wider than the body, its plane passes
// through the node centre, and the front arc projects straight across
// the label band - additive blending then burned a bright ellipse
// through the glyphs no matter how high the label's renderOrder sat
// (the line still showed in every gap of the text). This patch discards
// every ring fragment on the camera side of the node's centre plane,
// from any camera angle: the ring can only ever draw BEHIND the centre
// plane, the label always sits in front of it, so the two can never
// overlap again. The surviving back arc stays visible outside the
// body's silhouette and is depth-occluded by the body where it passes
// behind the disc, so the ring still reads as a physical ring.
const makeBackArcOnly = <T extends THREE.Material>(material: T): T => {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        'void main() {',
        'varying vec3 vRingWorldPos;\nvarying vec3 vRingOrigin;\nvoid main() {',
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vRingWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
        vRingOrigin = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;`,
      )
    shader.fragmentShader = shader.fragmentShader.replace(
      'void main() {',
      `varying vec3 vRingWorldPos;
      varying vec3 vRingOrigin;
      void main() {
        vec3 ringOffset = vRingWorldPos - vRingOrigin;
        vec3 ringViewDir = cameraPosition - vRingOrigin;
        if (dot(ringOffset, ringViewDir) > -0.08 * length(ringOffset) * length(ringViewDir)) discard;`,
    )
  }
  material.customProgramCacheKey = () => 'back-arc-ring-v1'
  return material
}

export const blackHoleEffectFlags: {
  enableBlackHoleFade: boolean
  enableBlackHoleCurve: boolean
  enableBlackHoleParticles: boolean
  enableBlackHoleDistortion: boolean
  enableBlackHoleLensing: boolean
  enableBlackHoleShimmer: boolean
} = {
  enableBlackHoleFade: true,
  enableBlackHoleCurve: true,
  enableBlackHoleParticles: true,
  enableBlackHoleDistortion: true,
  enableBlackHoleLensing: true,
  enableBlackHoleShimmer: true,
}

const blackHoleEffectParams = {
  blackHoleInfluenceRadius: 7.8,
  blackHoleFadeStartRadius: 6.7,
  blackHoleFadeEndRadius: 0.85,
  blackHoleCurveStrength: 1.08,
  blackHoleParticleCount: 32,
  blackHoleParticleSpawnRadius: 6.4,
  blackHoleParticleSinkSpeed: 0.12,
  blackHoleParticleOrbitSpeed: 0.24,
  blackHoleParticleSize: 0.115,
  blackHoleParticleOpacity: 0.78,
  // Phase 3 is intentionally local: these tune the optical field, never the black-hole group.
  blackHoleDistortionRadius: 1.56,
  blackHoleDistortionOpacity: 0.28,
  blackHoleLensingOpacity: 0.27,
  blackHoleShimmerStrength: 0.072,
}

// Summon-only black-hole look (Gargantua rebuild). These never feed the node
// black-hole path above; they tune the fist black hole's photon ring, volumetric
// accretion disk, lensed halo, particle inflow and the real lensing pass.
// NOTE: their glow materials use CustomBlending One/One with the alpha
// channel preserved (Zero/One) instead of THREE.AdditiveBlending. On this
// app's alpha:true (premultiplied) canvas, any pass that writes alpha in the
// post-lens passes breaks the premultiplied invariant and the region
// composites as an opaque black quad/ellipse; pure RGB addition with alpha
// left untouched is the same glow math and composites correctly.
const SUMMON_DISK_INNER_RADIUS = 1.08
const SUMMON_DISK_OUTER_RADIUS = 3.05
const SUMMON_DISK_SQUASH = 0.45

const summonBlackHoleParams = {
  photonRingPlaneScale: 1.38,
  photonRingIntensity: 2.6,
  diskIntensity: 1.12,
  diskSpinBase: 0.85,
  diskDopplerStrength: 0.85,
  haloPlaneScale: 1.52,
  haloIntensity: 1.45,
  lensStrength: 0.52,
  particleCount: 560,
  particleCountCoarsePointer: 420,
  gripRampSeconds: 0.8,
  coreShrinkWithGrip: 0.09,
  intensityRiseRate: 4.2,
  intensityFallRate: 2.0,
}

let sharedBlackHoleNoiseTexture: THREE.CanvasTexture | null = null

// Tileable value-noise fbm (wrapped on both axes) used as the accretion disk's
// turbulence source. Generated once, lazily, and shared by every disk material.
const createBlackHoleNoiseTexture = () => {
  if (sharedBlackHoleNoiseTexture) return sharedBlackHoleNoiseTexture
  const size = 256
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const context = canvas.getContext('2d')
  if (!context) return new THREE.CanvasTexture(canvas)
  const image = context.createImageData(size, size)
  const lattice = (ix: number, iy: number, seed: number) => {
    const h = Math.sin(ix * 127.1 + iy * 311.7 + seed * 74.7) * 43758.5453
    return h - Math.floor(h)
  }
  const noise = (x: number, y: number, period: number, seed: number) => {
    const ix = Math.floor(x)
    const iy = Math.floor(y)
    const fx = x - ix
    const fy = y - iy
    const sx = fx * fx * (3 - 2 * fx)
    const sy = fy * fy * (3 - 2 * fy)
    const wrap = (value: number) => ((value % period) + period) % period
    const a = lattice(wrap(ix), wrap(iy), seed)
    const b = lattice(wrap(ix + 1), wrap(iy), seed)
    const c = lattice(wrap(ix), wrap(iy + 1), seed)
    const d = lattice(wrap(ix + 1), wrap(iy + 1), seed)
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy
  }
  const fbm = (u: number, v: number, baseFreq: number, seed: number) => {
    let sum = 0
    let amp = 0.55
    let freq = baseFreq
    for (let octave = 0; octave < 4; octave += 1) {
      sum += noise(u * freq, v * freq, freq, seed) * amp
      amp *= 0.55
      freq *= 2
    }
    return Math.min(1, sum)
  }
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const u = x / size
      const v = y / size
      const offset = (y * size + x) * 4
      image.data[offset] = Math.round(fbm(u, v, 4, 1.7) * 255)
      image.data[offset + 1] = Math.round(fbm(u + 13.1, v + 7.3, 6, 9.2) * 255)
      image.data[offset + 2] = 128
      image.data[offset + 3] = 255
    }
  }
  context.putImageData(image, 0, 0)
  const texture = new THREE.CanvasTexture(canvas)
  texture.wrapS = THREE.RepeatWrapping
  texture.wrapT = THREE.RepeatWrapping
  texture.minFilter = THREE.LinearMipmapLinearFilter
  sharedBlackHoleNoiseTexture = texture
  return texture
}

const summonBlackHoleVertexShader = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

const temperatureRampGlsl = `
  vec3 temperatureRamp(float t) {
    vec3 inner = vec3(1.0, 0.95, 0.86);
    vec3 mid = vec3(1.0, 0.60, 0.22);
    vec3 outer = vec3(0.45, 0.07, 0.02);
    vec3 col = mix(inner, mid, smoothstep(0.02, 0.42, t));
    col = mix(col, outer, smoothstep(0.40, 1.0, t));
    return col;
  }
`

// Razor-thin photon ring hugging the shadow edge, plus a soft wide glow.
// Color is premultiplied energy; alpha stays 1 under additive blending.
const createPhotonRingMaterial = () => new THREE.ShaderMaterial({
  uniforms: {
    uTime: { value: 0 },
    uIntensity: { value: 1 },
    uPlaneScale: { value: summonBlackHoleParams.photonRingPlaneScale },
  },
  vertexShader: summonBlackHoleVertexShader,
  fragmentShader: `
    uniform float uTime;
    uniform float uIntensity;
    uniform float uPlaneScale;
    varying vec2 vUv;
    void main() {
      vec2 p = vUv * 2.0 - 1.0;
      float r = length(p) * uPlaneScale;
      float angle = atan(p.y, p.x);
      float ring = exp(-pow((r - 1.0) / 0.016, 2.0));
      float glow = exp(-pow((r - 1.0) / 0.085, 2.0)) * 0.24;
      float flicker = 0.93 + 0.07 * sin(uTime * 7.3 + angle * 3.0) * sin(uTime * 3.1 - angle * 5.0);
      float energy = (ring * ${summonBlackHoleParams.photonRingIntensity.toFixed(2)} + glow) * uIntensity * flicker;
      vec3 color = vec3(1.0, 0.93, 0.78) * energy;
      gl_FragColor = vec4(color, 1.0);
    }
  `,
  transparent: true,
  depthTest: false,
  depthWrite: false,
  blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneFactor,
  blendSrcAlpha: THREE.ZeroFactor,
  blendDstAlpha: THREE.OneFactor,
})

// Volumetric accretion disk. The mesh itself is pre-squashed into an ellipse, so
// uv maps linearly onto disk-plane coordinates: radius/angle here are true disk
// values. side 0 renders the far half (back scene), side 1 the near half that
// crosses in front of the shadow (foreground scene); the split avoids double
// additive brightness along the seam.
const createAccretionDiskMaterial = (side: 0 | 1) => new THREE.ShaderMaterial({
  uniforms: {
    uTime: { value: 0 },
    uIntensity: { value: 1 },
    uSpinRate: { value: 1 },
    uSide: { value: side },
    uNoise: { value: createBlackHoleNoiseTexture() },
  },
  vertexShader: summonBlackHoleVertexShader,
  fragmentShader: `
    uniform float uTime;
    uniform float uIntensity;
    uniform float uSpinRate;
    uniform float uSide;
    uniform sampler2D uNoise;
    varying vec2 vUv;
    ${temperatureRampGlsl}
    void main() {
      vec2 p = (vUv * 2.0 - 1.0) * ${SUMMON_DISK_OUTER_RADIUS.toFixed(2)};
      float r = length(p);
      float ang = atan(p.y, p.x);
      if (r < ${SUMMON_DISK_INNER_RADIUS.toFixed(2)} * 0.90 || r > ${SUMMON_DISK_OUTER_RADIUS.toFixed(2)}) discard;
      float nearSide = step(0.0, -sin(ang));
      if (uSide < 0.5) {
        if (nearSide > 0.5 && r > 1.02) discard;
      } else if (nearSide < 0.5) {
        discard;
      }
      float t = clamp((r - ${SUMMON_DISK_INNER_RADIUS.toFixed(2)}) / ${(SUMMON_DISK_OUTER_RADIUS - SUMMON_DISK_INNER_RADIUS).toFixed(2)}, 0.0, 1.0);
      float omega = uSpinRate * ${summonBlackHoleParams.diskSpinBase.toFixed(2)} * pow(${SUMMON_DISK_INNER_RADIUS.toFixed(2)} / r, 1.5);
      float rotAng = ang + uTime * omega;
      float streak1 = texture2D(uNoise, vec2(fract(rotAng * 1.273 + r * 0.045), r * 0.16)).r;
      float streak2 = texture2D(uNoise, vec2(fract(rotAng * 2.546 - r * 0.03), r * 0.34 + 0.41)).g;
      float turb = 0.30 + 0.95 * (streak1 * 0.62 + streak2 * 0.38) * (streak1 * 0.62 + streak2 * 0.38) + 0.25 * streak2;
      float approach = -cos(ang);
      float doppler = 1.0 + ${summonBlackHoleParams.diskDopplerStrength.toFixed(2)} * approach * (1.0 - t * 0.45);
      vec3 col = temperatureRamp(t);
      col *= mix(vec3(1.0), vec3(0.90, 0.97, 1.22), clamp(approach * 0.5 + 0.5, 0.0, 1.0) * 0.35);
      col *= mix(1.0, 0.72, clamp(-approach * 0.5 + 0.5, 0.0, 1.0) * 0.4);
      float outerFade = 1.0 - smoothstep(${SUMMON_DISK_OUTER_RADIUS.toFixed(2)} * 0.34, ${SUMMON_DISK_OUTER_RADIUS.toFixed(2)} * 0.88, r);
      outerFade *= outerFade;
      float radial = smoothstep(${SUMMON_DISK_INNER_RADIUS.toFixed(2)} * 0.94, ${SUMMON_DISK_INNER_RADIUS.toFixed(2)} * 1.10, r)
        * outerFade;
      float heat = mix(2.3, 0.85, smoothstep(0.0, 0.30, t));
      vec3 energy = col * heat * turb * doppler * radial * uIntensity * ${summonBlackHoleParams.diskIntensity.toFixed(2)};
      gl_FragColor = vec4(energy, 1.0);
    }
  `,
  transparent: true,
  depthTest: false,
  depthWrite: false,
  blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneFactor,
  blendSrcAlpha: THREE.ZeroFactor,
  blendDstAlpha: THREE.OneFactor,
  side: THREE.DoubleSide,
})

// The far side of the disk, bent by gravity over and under the shadow: two
// glowing arcs hugging the photon ring, the top one stronger (Gargantua's
// signature silhouette). Circular, not squashed - it wraps the spherical shadow.
const createLensingHaloMaterial = () => new THREE.ShaderMaterial({
  uniforms: {
    uTime: { value: 0 },
    uIntensity: { value: 1 },
    uPlaneScale: { value: summonBlackHoleParams.haloPlaneScale },
    uNoise: { value: createBlackHoleNoiseTexture() },
  },
  vertexShader: summonBlackHoleVertexShader,
  fragmentShader: `
    uniform float uTime;
    uniform float uIntensity;
    uniform float uPlaneScale;
    uniform sampler2D uNoise;
    varying vec2 vUv;
    void main() {
      vec2 p = (vUv * 2.0 - 1.0) * uPlaneScale;
      float r = length(p);
      float ang = atan(p.y, p.x);
      float band = exp(-pow((r - 1.17) / 0.115, 2.0));
      if (band < 0.003) discard;
      float arcs = pow(abs(sin(ang)), 5.0);
      float asym = sin(ang) > 0.0 ? 1.0 : 0.55;
      float swirl = texture2D(uNoise, vec2(fract(ang * 0.318 - uTime * 0.010), r * 0.40)).r;
      float energy = band * arcs * asym * (0.55 + 0.65 * swirl) * uIntensity * ${summonBlackHoleParams.haloIntensity.toFixed(2)};
      vec3 col = mix(vec3(1.0, 0.52, 0.18), vec3(1.0, 0.88, 0.66), exp(-pow((r - 1.13) / 0.07, 2.0)));
      gl_FragColor = vec4(col * energy, 1.0);
    }
  `,
  transparent: true,
  depthTest: false,
  depthWrite: false,
  blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneFactor,
  blendSrcAlpha: THREE.ZeroFactor,
  blendDstAlpha: THREE.OneFactor,
})

// GPU-driven stardust inflow: every particle spirals from the disk's outer
// region down to the photon ring, accelerating as it falls (Keplerian angular
// speed grows like r^-1.5), then dissolves at the horizon.
const createSummonBlackHoleParticles = (count: number) => {
  const seeds = new Float32Array(count * 4)
  const positions = new Float32Array(count * 3)
  for (let index = 0; index < count; index += 1) {
    seeds[index * 4] = (index * 0.61803398875) % 1
    seeds[index * 4 + 1] = (index * 0.38196601125 + 0.137) % 1
    seeds[index * 4 + 2] = (index * 0.75487766624 + 0.419) % 1
    seeds[index * 4 + 3] = (index * 0.56984029099 + 0.731) % 1
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4))
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uFlowRate: { value: 1 },
      uIntensity: { value: 1 },
      uProjFactor: { value: 600 },
      uGroupScale: { value: 1 },
    },
    vertexShader: `
      attribute vec4 aSeed;
      uniform float uTime;
      uniform float uFlowRate;
      uniform float uIntensity;
      uniform float uProjFactor;
      uniform float uGroupScale;
      varying vec3 vColor;
      varying float vAlpha;
      ${temperatureRampGlsl}
      void main() {
        float cycle = mix(9.0, 17.0, aSeed.y) / max(0.05, uFlowRate);
        float prog = fract(uTime / cycle + aSeed.x * 7.31);
        float ease = pow(prog, 1.5);
        float rSpawn = mix(1.9, 3.2, aSeed.y);
        float r = rSpawn * pow(1.05 / rSpawn, ease);
        float ang = aSeed.x * 6.28318
          + uTime * (0.20 + aSeed.z * 0.16) * pow(1.35 / max(r, 1.05), 1.5)
          + prog * 3.0;
        float thick = (aSeed.z - 0.5) * 0.22 * (r / rSpawn);
        vec3 pos = vec3(
          cos(ang) * r,
          sin(ang) * r * ${SUMMON_DISK_SQUASH.toFixed(2)} + thick,
          (aSeed.w - 0.5) * 0.10 * (1.0 - prog * 0.7)
        );
        vec4 mv = modelViewMatrix * vec4(pos, 1.0);
        float t = clamp((r - 1.05) / 2.15, 0.0, 1.0);
        vColor = temperatureRamp(t);
        float fadeIn = smoothstep(0.0, 0.10, prog);
        float fadeOut = 1.0 - smoothstep(0.84, 1.0, prog);
        vAlpha = fadeIn * fadeOut * (0.35 + 0.65 * uIntensity);
        float size = mix(0.020, 0.052, aSeed.w) * (0.75 + 0.45 * (1.0 - t));
        gl_PointSize = size * uGroupScale * uProjFactor / max(0.1, -mv.z);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        vec2 d = gl_PointCoord * 2.0 - 1.0;
        float m = smoothstep(1.0, 0.15, dot(d, d));
        if (m * vAlpha < 0.004) discard;
        gl_FragColor = vec4(vColor * (m * vAlpha * 1.6), 1.0);
      }
    `,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
  })
  const particles = new THREE.Points(geometry, material)
  particles.frustumCulled = false
  particles.renderOrder = 12
  particles.userData = { role: 'summonBlackHoleParticles' }
  return particles
}

const isBlackHoleNode = (node: KnowledgeNode) => {
  if (node.id === SUMMON_NODE_ID) return false
  const metadata = [node.title, node.category, ...(node.tags ?? [])]
    .filter((value): value is string => !!value)
    .map((value) => value.toLowerCase())
  return metadata.some((value) => (
    value.includes('黑洞')
    || value.includes('black-hole')
    || value.includes('blackhole')
    || value.includes('singularity')
  ))
}

const getBlackHoleFade = (position: THREE.Vector3, center: THREE.Vector3) => {
  const distance = position.distanceTo(center)
  if (distance >= blackHoleEffectParams.blackHoleFadeStartRadius) return 1
  if (distance <= blackHoleEffectParams.blackHoleFadeEndRadius) return 0.06
  return THREE.MathUtils.smoothstep(
    distance,
    blackHoleEffectParams.blackHoleFadeEndRadius,
    blackHoleEffectParams.blackHoleFadeStartRadius,
  ) * 0.94 + 0.06
}

const createBlackHoleLinkCurve = (start: THREE.Vector3, end: THREE.Vector3, center?: THREE.Vector3) => {
  if (!center || !blackHoleEffectFlags.enableBlackHoleCurve) {
    return new THREE.CatmullRomCurve3([start, end])
  }
  const segment = new THREE.Line3(start, end)
  const closest = segment.closestPointToPoint(center, true, new THREE.Vector3())
  const distance = closest.distanceTo(center)
  const influence = THREE.MathUtils.clamp(
    (blackHoleEffectParams.blackHoleInfluenceRadius - distance) / blackHoleEffectParams.blackHoleInfluenceRadius,
    0,
    1,
  )
  if (influence <= 0) return new THREE.CatmullRomCurve3([start, end])

  const pull = center.clone().sub(closest)
  if (pull.lengthSq() < 0.0001) {
    pull.crossVectors(end.clone().sub(start), new THREE.Vector3(0, 1, 0))
    if (pull.lengthSq() < 0.0001) pull.set(1, 0, 0)
  }
  pull.normalize().multiplyScalar(blackHoleEffectParams.blackHoleCurveStrength * influence)
  return new THREE.QuadraticBezierCurve3(
    start,
    start.clone().lerp(end, 0.5).add(pull),
    end,
  )
}

const DWELL_SELECT_MS = 600
const DWELL_DESELECT_MS = 780
const DWELL_COOLDOWN_MS = 950
const DEFAULT_CAMERA_POSITION = new THREE.Vector3(0, 2, 34)
const DEFAULT_CAMERA_TARGET = new THREE.Vector3(0, 0, 0)
const DOUBLE_TAP_MS = 320
const DOUBLE_TAP_DISTANCE = 28
const VIEW_RESET_DURATION_MS = 520
const FOCUS_TRANSITION_DURATION_MS = 360
const SUMMON_FOCUS_TRANSITION_DURATION_MS = 460
const SUMMON_CHARGE_VISUAL_MS = 900
const SUMMON_SELECTED_FOCUS_MIN_DISTANCE = 4.6
const SUMMON_SELECTED_FOCUS_DISTANCE_EPSILON = 0.03
const UNIVERSE_FOCUSED_MIN_DISTANCE = 5.4
const UNIVERSE_FOCUSED_DISTANCE_EPSILON = 0.03

type CameraTransition = {
  startedAt: number
  duration: number
  fromPosition: THREE.Vector3
  toPosition: THREE.Vector3
  fromTarget: THREE.Vector3
  toTarget: THREE.Vector3
  fromRotation: THREE.Euler
  resetRotation: boolean
  blurMax?: number
  scaleMax?: number
}

const applyFocusMotionBlur = (mount: HTMLElement | null, progress: number, maxBlur = 0, maxScale = 1) => {
  if (!mount) return
  const motion = Math.sin(THREE.MathUtils.clamp(progress, 0, 1) * Math.PI)
  mount.style.setProperty('--scene-focus-blur', `${(motion * maxBlur).toFixed(2)}px`)
  mount.style.setProperty('--scene-focus-scale', (1 + (maxScale - 1) * motion).toFixed(4))
  mount.classList.toggle('is-focus-transitioning', motion > 0.001)
}

const clearFocusMotionBlur = (mount: HTMLElement | null) => {
  if (!mount) return
  mount.style.setProperty('--scene-focus-blur', '0px')
  mount.style.setProperty('--scene-focus-scale', '1')
  mount.classList.remove('is-focus-transitioning')
}

const applyContinuousFocusMotionBlur = (mount: HTMLElement | null, blur: number) => {
  if (!mount) return
  const clampedBlur = THREE.MathUtils.clamp(blur, 0, 4.8)
  mount.style.setProperty('--scene-focus-blur', `${clampedBlur.toFixed(2)}px`)
  mount.style.setProperty('--scene-focus-scale', '1')
  mount.classList.toggle('is-focus-transitioning', clampedBlur > 0.01)
}

type InitialView = {
  position: THREE.Vector3
  target: THREE.Vector3
  rotation: THREE.Euler
}

type BackgroundResetAnimation = {
  starfieldRotationY: number[]
  nebulaPositions: THREE.Vector3[]
  nebulaMaterialRotations: number[]
  atmospherePositions: THREE.Vector3[]
  atmosphereMaterialRotations: number[]
  flareMaterialRotations: number[]
  flareScales: THREE.Vector3[]
}

type UniverseSnapshot = {
  cameraPosition: THREE.Vector3
  cameraTarget: THREE.Vector3
  groupRotation: THREE.Euler
  starfieldRotationY: number[]
  nebulaPositions: THREE.Vector3[]
  nebulaMaterialRotations: number[]
  atmospherePositions: THREE.Vector3[]
  atmosphereMaterialRotations: number[]
  flareMaterialRotations: number[]
  flareScales: THREE.Vector3[]
}

const getTouchMetrics = (touches: React.TouchList) => {
  const a = touches.item(0)
  const b = touches.item(1)
  if (!a || !b) return { distance: 0, midpoint: new THREE.Vector2() }
  const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
  const midpoint = new THREE.Vector2((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2)
  return { distance, midpoint }
}

const panCameraView = (camera: THREE.PerspectiveCamera, target: THREE.Vector3, dx: number, dy: number, panScale: number) => {
  const right = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 0)
  const up = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 1)
  const offset = new THREE.Vector3()
    .addScaledVector(right, -dx * panScale)
    .addScaledVector(up, dy * panScale)
  target.add(offset)
  camera.position.add(offset)
}

const createSoftDiscTexture = () => {
  const canvas = document.createElement('canvas')
  canvas.width = 128
  canvas.height = 128
  const ctx = canvas.getContext('2d')
  if (!ctx) return new THREE.CanvasTexture(canvas)
  const gradient = ctx.createRadialGradient(64, 64, 4, 64, 64, 64)
  gradient.addColorStop(0, 'rgba(255,255,255,0.86)')
  gradient.addColorStop(0.22, 'rgba(190,218,255,0.38)')
  gradient.addColorStop(1, 'rgba(190,218,255,0)')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, 128, 128)
  return new THREE.CanvasTexture(canvas)
}

const createSelectedCoronaTexture = () => {
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 256
  const ctx = canvas.getContext('2d')
  if (!ctx) return new THREE.CanvasTexture(canvas)
  const image = ctx.createImageData(canvas.width, canvas.height)
  for (let y = 0; y < canvas.height; y += 1) {
    for (let x = 0; x < canvas.width; x += 1) {
      const nx = (x / (canvas.width - 1)) * 2 - 1
      const ny = (y / (canvas.height - 1)) * 2 - 1
      const angle = Math.atan2(ny, nx)
      const distance = Math.sqrt(nx * nx + ny * ny)
      const contour = 0.83 + Math.sin(angle * 5.0 + Math.sin(angle * 2.0) * 0.8) * 0.08 + Math.sin(angle * 9.0 - 0.7) * 0.035
      const coronaDistance = distance / contour
      const outerFalloff = THREE.MathUtils.clamp(1 - coronaDistance, 0, 1)
      const innerFalloff = THREE.MathUtils.clamp((coronaDistance - 0.25) / 0.34, 0, 1)
      const grain = 0.72 + Math.sin(nx * 13.2 + ny * 6.1) * 0.11 + Math.sin(nx * 4.1 - ny * 10.4) * 0.09
      const alpha = Math.round(Math.pow(outerFalloff, 0.72) * innerFalloff * grain * 155)
      const offset = (y * canvas.width + x) * 4
      image.data[offset] = 210
      image.data[offset + 1] = 228
      image.data[offset + 2] = 255
      image.data[offset + 3] = alpha
    }
  }
  ctx.putImageData(image, 0, 0)
  const texture = new THREE.CanvasTexture(canvas)
  texture.minFilter = THREE.LinearFilter
  texture.magFilter = THREE.LinearFilter
  return texture
}

const createSelectedStarburstTexture = () => {
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 256
  const ctx = canvas.getContext('2d')
  if (!ctx) return new THREE.CanvasTexture(canvas)
  ctx.translate(128, 128)
  const petalAngles = [-0.12, 0.83, 1.62, 2.48, 3.33, 4.18, 5.14]
  petalAngles.forEach((angle, index) => {
    const length = 68 + [6, -3, 10, 0, 8, -5, 4][index]
    const width = 22 + [3, 0, 4, -2, 3, 1, -1][index]
    ctx.save()
    ctx.rotate(angle)
    ctx.scale(length, width)
    const gradient = ctx.createRadialGradient(0, 0, 0.08, 0, 0, 1)
    gradient.addColorStop(0, 'rgba(255,255,255,0.16)')
    gradient.addColorStop(0.32, 'rgba(218,236,255,0.11)')
    gradient.addColorStop(0.72, 'rgba(196,221,255,0.035)')
    gradient.addColorStop(1, 'rgba(196,221,255,0)')
    ctx.fillStyle = gradient
    ctx.beginPath()
    ctx.ellipse(0, 0, 1, 0.34, 0, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
  })
  const texture = new THREE.CanvasTexture(canvas)
  texture.minFilter = THREE.LinearFilter
  texture.magFilter = THREE.LinearFilter
  return texture
}

const createNodeLabelTexture = (title: string) => {
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 128
  const ctx = canvas.getContext('2d')
  if (!ctx) return new THREE.CanvasTexture(canvas)
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.font = '700 34px "Noto Sans TC", "Microsoft JhengHei", sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineWidth = 5
  ctx.strokeStyle = 'rgba(3, 8, 19, 0.78)'
  ctx.fillStyle = 'rgba(242, 248, 255, 1)'
  // A faint soft shadow cushions the glyphs against the body's own
  // brightness: the body sheen / emissive lives in the opaque pass
  // behind the label, so no renderOrder can separate them - the
  // contrast has to come from the label itself. Kept deliberately
  // light (a haze, not a black box outline).
  ctx.shadowColor = 'rgba(2, 6, 16, 0.55)'
  ctx.shadowBlur = 6
  const maxWidth = 214
  let text = title
  while (ctx.measureText(text).width > maxWidth && text.length > 2) {
    text = `${text.slice(0, -2)}…`
  }
  ctx.strokeText(text, 128, 64)
  ctx.fillText(text, 128, 64)
  const texture = new THREE.CanvasTexture(canvas)
  texture.minFilter = THREE.LinearFilter
  return texture
}

// Summon result numerals get their own painter: they reuse the node
// label's canvas and stroke/shadow recipe, but the digits are fitted to
// the canvas like a title is. The shared label painter sets a 34px font
// for every string, so a 1-2 digit number filled barely a sixth of the
// sprite and read far smaller than a node title at the same sprite
// scale - the resting number now spans the canvas the way a title does.
const createSummonNumeralTexture = (text: string) => {
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 128
  const ctx = canvas.getContext('2d')
  if (!ctx) return new THREE.CanvasTexture(canvas)
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  let fontSize = 106
  ctx.font = `800 ${fontSize}px "Noto Sans TC", "Microsoft JhengHei", sans-serif`
  while (ctx.measureText(text).width > 152 && fontSize > 42) {
    fontSize -= 4
    ctx.font = `800 ${fontSize}px "Noto Sans TC", "Microsoft JhengHei", sans-serif`
  }
  ctx.lineWidth = 6
  ctx.strokeStyle = 'rgba(3, 8, 19, 0.78)'
  ctx.fillStyle = 'rgba(242, 248, 255, 1)'
  ctx.shadowColor = 'rgba(2, 6, 16, 0.55)'
  ctx.shadowBlur = 6
  ctx.strokeText(text, 128, 66)
  ctx.fillText(text, 128, 66)
  const texture = new THREE.CanvasTexture(canvas)
  texture.minFilter = THREE.LinearFilter
  return texture
}

const createStarFlareTexture = () => {
  const canvas = document.createElement('canvas')
  canvas.width = 160
  canvas.height = 160
  const ctx = canvas.getContext('2d')
  if (!ctx) return new THREE.CanvasTexture(canvas)
  const gradient = ctx.createRadialGradient(80, 80, 2, 80, 80, 70)
  gradient.addColorStop(0, 'rgba(255,255,255,0.95)')
  gradient.addColorStop(0.16, 'rgba(205,226,255,0.42)')
  gradient.addColorStop(1, 'rgba(205,226,255,0)')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, 160, 160)
  const line = ctx.createLinearGradient(0, 80, 160, 80)
  line.addColorStop(0, 'rgba(210,230,255,0)')
  line.addColorStop(0.5, 'rgba(235,246,255,0.42)')
  line.addColorStop(1, 'rgba(210,230,255,0)')
  ctx.fillStyle = line
  ctx.fillRect(8, 78.5, 144, 3)
  const vertical = ctx.createLinearGradient(80, 0, 80, 160)
  vertical.addColorStop(0, 'rgba(210,230,255,0)')
  vertical.addColorStop(0.5, 'rgba(235,246,255,0.3)')
  vertical.addColorStop(1, 'rgba(210,230,255,0)')
  ctx.fillStyle = vertical
  ctx.fillRect(78.5, 18, 3, 124)
  return new THREE.CanvasTexture(canvas)
}

// Derive a roughness map from a finished bump canvas: raised relief
// (bright in the bump map) reads rougher, carved / smooth areas read
// smoother. This is what breaks the uniform "printed plastic" response -
// the specular highlight now follows the terrain instead of sitting on
// the whole disc at one roughness. One extra canvas pass per surface at
// build time; no extra render pass at runtime.
const deriveRoughnessMap = (bumpCanvas: HTMLCanvasElement, base: number, amp: number) => {
  const width = bumpCanvas.width
  const height = bumpCanvas.height
  const roughCanvas = document.createElement('canvas')
  roughCanvas.width = width
  roughCanvas.height = height
  const roughCtx = roughCanvas.getContext('2d')
  const bumpCtx = bumpCanvas.getContext('2d')
  if (!roughCtx || !bumpCtx) return new THREE.CanvasTexture(roughCanvas)
  roughCtx.drawImage(bumpCanvas, 0, 0)
  const image = roughCtx.getImageData(0, 0, width, height)
  const data = image.data
  for (let index = 0; index < data.length; index += 4) {
    const luma = data[index]
    const value = Math.max(36, Math.min(255, Math.round(base + ((luma - 128) / 128) * amp)))
    data[index] = value
    data[index + 1] = value
    data[index + 2] = value
    data[index + 3] = 255
  }
  roughCtx.putImageData(image, 0, 0)
  const texture = new THREE.CanvasTexture(roughCanvas)
  texture.minFilter = THREE.LinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.wrapS = THREE.RepeatWrapping
  return texture
}

// Seeded celestial surface painter shared by the summon planets and the
// main-graph node bodies. Every body gets a color map + matching bump map
// from the same seeded pass. Kinds: 'planet' (rocky world with continents,
// crater fields, cloud wisps, polar caps), 'moon' (same rocky family, no
// clouds / caps - an airless cratered satellite), 'gas' (banded giant),
// 'ice' (pale crystalline world with crack networks), 'star' (granular
// glowing stellar surface).
// SKIN pass note: the brightness re-grade lifted every palette value
// into a narrow bright band, and the terrain features - drawn as soft
// blobs at 0.05-0.3 alpha over that bright base - lost their albedo
// contrast; worlds read as smooth billiard balls with only bump
// shading left. Feature alphas and dark-tint depths below are set so
// the COLOR map itself carries clear light/dark terrain again (the
// palette's lightness / saturation are unchanged - contrast lives in
// the features, not in a darker base).
type CelestialPalette = { core: number; glow: number; halo: number; particle: number }
type CelestialKind = 'planet' | 'moon' | 'gas' | 'ice' | 'star' | 'void'

const createCelestialSurface = (kind: CelestialKind, palette: CelestialPalette, seed: number, width = 512, height = 256, coarse = false, variantSeed: number | null = null) => {
  const S = width / 512
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const bumpCanvas = document.createElement('canvas')
  bumpCanvas.width = width
  bumpCanvas.height = height
  const ctx = canvas.getContext('2d')
  const bumpCtx = bumpCanvas.getContext('2d')
  if (!ctx || !bumpCtx) {
    const fallback = new THREE.CanvasTexture(canvas)
    return { map: fallback, bumpMap: fallback, roughnessMap: fallback }
  }
  let rngState = Math.floor(seed * 1e9) >>> 0
  const rand = () => {
    rngState = (rngState + 0x6d2b79f5) >>> 0
    let t = rngState
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  // Structural individuality rolls on an INDEPENDENT stream, so enabling
  // them never perturbs the main rand() sequence: callers that pass no
  // variant seed (the summon-star coarse path) keep byte-identical output.
  // Main-graph nodes pass their seed and get large-scale differences -
  // feature density, crater size class, band count, a possible great
  // storm spot, glowing moon cracks - instead of the same statistical
  // texture with shuffled positions.
  let variantState = variantSeed === null ? 0 : (Math.floor(variantSeed * 7.31e8) ^ 0x85ebca6b) >>> 0
  const vrand = () => {
    variantState = (variantState + 0x6d2b79f5) >>> 0
    let t = variantState
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const hasVariant = variantSeed !== null
  const vDensity = hasVariant ? 0.7 + vrand() * 0.6 : 1
  const vClusterScale = hasVariant ? 0.6 + vrand() * 0.8 : 1
  const vCraterScale = hasVariant ? (vrand() < 0.3 ? 1.55 : 0.85 + vrand() * 0.4) : 1
  const vCraterCount = vCraterScale > 1.3 ? 0.55 : 1
  const vCloudScale = hasVariant ? 0.6 + vrand() * 0.9 : 1
  const vBandScale = hasVariant ? 0.65 + vrand() * 0.7 : 1
  const vGreatSpot = hasVariant && vrand() < 0.5
  const vCrackScale = hasVariant ? 0.6 + vrand() * 0.9 : 1
  const vGranuleScale = hasVariant ? 0.8 + vrand() * 0.7 : 1
  const vFaculaeScale = hasVariant ? 0.7 + vrand() * 0.8 : 1
  const vMoonGlowCracks = hasVariant && vrand() < 0.35
  const core = new THREE.Color(palette.core)
  const glow = new THREE.Color(palette.glow)
  const halo = new THREE.Color(palette.halo)
  const toRgba = (color: THREE.Color, alpha: number) => `rgba(${Math.round(color.r * 255)}, ${Math.round(color.g * 255)}, ${Math.round(color.b * 255)}, ${alpha})`
  const blob = (target: CanvasRenderingContext2D, x: number, y: number, radius: number, style: string) => {
    const gradient = target.createRadialGradient(x, y, 0, x, y, radius)
    gradient.addColorStop(0, style)
    gradient.addColorStop(1, 'rgba(0, 0, 0, 0)')
    target.fillStyle = gradient
    target.fillRect(x - radius, y - radius, radius * 2, radius * 2)
  }
  const bodyGradient = (topStop: number, midStop: number, bottomStop: number) => {
    // Redesign: the albedo base stays in a bright band (0.62-1.05 of
    // the palette core). The old band (0.16-0.62) pre-darkened every
    // body before lighting even applied, which - stacked on the halved
    // palette core and the distance fog - is why worlds read as dark
    // mud at gameplay distance. Volume now comes from the scene lights
    // and the bump map, not from a baked-in dark gradient.
    const body = ctx.createLinearGradient(0, 0, 0, height)
    body.addColorStop(0, toRgba(core.clone().multiplyScalar(topStop), 1))
    body.addColorStop(0.2, toRgba(core.clone().multiplyScalar(0.9), 1))
    body.addColorStop(0.49, toRgba(core.clone().lerp(glow, midStop), 1))
    body.addColorStop(0.78, toRgba(core.clone().multiplyScalar(0.8), 1))
    body.addColorStop(1, toRgba(core.clone().multiplyScalar(bottomStop), 1))
    ctx.fillStyle = body
    ctx.fillRect(0, 0, width, height)
    bumpCtx.fillStyle = 'rgb(128, 128, 128)'
    bumpCtx.fillRect(0, 0, width, height)
  }

  if (kind === 'planet' || kind === 'moon') {
    bodyGradient(1.0, 0.4, 0.7)
    // Family-level individuality for rocky worlds: the variant rolls
    // alone only shuffled feature positions inside one statistical
    // recipe. Each planet now rolls a dominant character (continent
    // world / crater wilds / cloud-shrouded / balanced) and each moon
    // its own (dense crater field / great basins / glowing fissures /
    // smooth plains), applied as count multipliers below. No variant
    // seed (the summon-star coarse path) keeps every multiplier at 1 -
    // byte-identical output, as before.
    const rockyFamily = hasVariant ? Math.floor(vrand() * 4) : -1
    const PLANET_FAMILIES = [
      { mottle: 1.3, cluster: 1.7, basin: 0.6, crater: 0.55, cloud: 0.8, cloudAlpha: 1 },
      { mottle: 1, cluster: 0.45, basin: 1.5, crater: 1.7, cloud: 0.7, cloudAlpha: 1 },
      { mottle: 1.1, cluster: 0.8, basin: 0.8, crater: 0.7, cloud: 2, cloudAlpha: 1.35 },
      { mottle: 1, cluster: 1, basin: 1, crater: 1, cloud: 1, cloudAlpha: 1 },
    ]
    const MOON_FAMILIES = [
      { mottle: 1, cluster: 1, basin: 0.8, crater: 1.6, cloud: 1, cloudAlpha: 1 },
      { mottle: 1, cluster: 1, basin: 1.6, crater: 0.7, cloud: 1, cloudAlpha: 1 },
      { mottle: 1.15, cluster: 1, basin: 1, crater: 1, cloud: 1, cloudAlpha: 1 },
      { mottle: 1.35, cluster: 0.7, basin: 0.5, crater: 0.35, cloud: 1, cloudAlpha: 1 },
    ]
    const famMul = rockyFamily < 0
      ? { mottle: 1, cluster: 1, basin: 1, crater: 1, cloud: 1, cloudAlpha: 1 }
      : (kind === 'planet' ? PLANET_FAMILIES[rockyFamily] : MOON_FAMILIES[rockyFamily])
    const famBasinScale = kind === 'moon' && rockyFamily === 1 ? 1.3 : 1
    // Coarse variant (summon stars): features are painted fewer, larger and
    // stronger so they survive minification at gameplay distance, where a
    // star is only ~50-110 px across. The default path (main-graph nodes)
    // keeps the original fine detail and identical rand() consumption.
    // Continents / terrain masses: soft mottling in both maps.
    for (let index = 0; index < (coarse ? 16 : Math.round(34 * vDensity * famMul.mottle)); index += 1) {
      const x = rand() * width
      const y = height * 0.14 + rand() * height * 0.72
      const radius = (16 + rand() * 74) * S * (coarse ? 1.8 : 1)
      const lighten = rand() > 0.44
      const tint = lighten ? glow.clone().lerp(halo, 0.35) : core.clone().multiplyScalar(0.42)
      blob(ctx, x, y, radius, toRgba(tint, coarse ? 0.2 + rand() * 0.22 : 0.17 + rand() * 0.19))
      const shade = lighten ? 178 + Math.floor(rand() * 56) : 46 + Math.floor(rand() * 40)
      blob(bumpCtx, x, y, radius, `rgba(${shade}, ${shade}, ${shade}, ${coarse ? 0.3 + rand() * 0.28 : 0.22 + rand() * 0.24})`)
      if (x < radius) {
        blob(ctx, x + width, y, radius, toRgba(tint, coarse ? 0.14 : 0.08))
        blob(bumpCtx, x + width, y, radius, `rgba(${shade}, ${shade}, ${shade}, ${coarse ? 0.3 : 0.2})`)
      }
      if (x > width - radius) {
        blob(ctx, x - width, y, radius, toRgba(tint, coarse ? 0.14 : 0.08))
        blob(bumpCtx, x - width, y, radius, `rgba(${shade}, ${shade}, ${shade}, ${coarse ? 0.3 : 0.2})`)
      }
    }
    // Landmass clusters: overlapping blobs form defined continents.
    for (let cluster = 0; cluster < Math.round(7 * vClusterScale * famMul.cluster); cluster += 1) {
      const cx = rand() * width
      const cy = height * 0.16 + rand() * height * 0.68
      const lighten = rand() > 0.4
      const tint = lighten ? glow.clone().lerp(halo, 0.3) : core.clone().multiplyScalar(0.4)
      const shade = lighten ? 196 : 34
      const blobs = 6 + Math.floor(rand() * 5)
      for (let index = 0; index < blobs; index += 1) {
        const x = cx + (rand() - 0.5) * 150 * S * (coarse ? 1.25 : 1)
        const y = cy + (rand() - 0.5) * 64 * S * (coarse ? 1.2 : 1)
        const radius = (14 + rand() * 32) * S * (coarse ? 1.7 : 1)
        blob(ctx, x, y, radius, toRgba(tint, coarse ? 0.26 + rand() * 0.19 : 0.24 + rand() * 0.18))
        blob(bumpCtx, x, y, radius, `rgba(${shade}, ${shade}, ${shade}, ${coarse ? 0.38 + rand() * 0.24 : 0.3 + rand() * 0.22})`)
      }
    }
    // Large crater basins. VOLUMETRIC albedo only: a soft radial bowl
    // (shadowed floor, a whisper of bright rim wash, ejecta haze) with
    // NO stroked outlines anywhere - the old full-circle stroke + arc
    // stroke on the color map are exactly the "wireframe circle
    // watermark" that stayed visible at every distance no matter how
    // good the bump bowl underneath was. Directional light/shadow
    // across the bowl is the bump map's job (below).
    for (let index = 0; index < (coarse ? 12 : Math.round(15 * vCraterCount * famMul.basin)); index += 1) {
      const x = rand() * width
      const y = height * 0.1 + rand() * height * 0.8
      const radius = (9 + rand() * 17) * S * (coarse ? 1.9 : vCraterScale * famBasinScale)
      const floorAlpha = coarse ? 0.3 + rand() * 0.14 : 0.36 + rand() * 0.14
      const bowlShade = ctx.createRadialGradient(x, y, radius * 0.08, x, y, radius * 1.22)
      bowlShade.addColorStop(0, `rgba(0, 0, 0, ${floorAlpha})`)
      bowlShade.addColorStop(0.62, `rgba(0, 0, 0, ${floorAlpha * 0.72})`)
      bowlShade.addColorStop(0.86, toRgba(halo, coarse ? 0.13 : 0.09))
      bowlShade.addColorStop(1, 'rgba(0, 0, 0, 0)')
      ctx.fillStyle = bowlShade
      ctx.fillRect(x - radius * 1.25, y - radius * 1.25, radius * 2.5, radius * 2.5)
      blob(ctx, x, y, radius * 1.65, toRgba(halo, 0.045 + rand() * 0.04))
      const bowl = bumpCtx.createRadialGradient(x, y, 0, x, y, radius)
      bowl.addColorStop(0, 'rgba(10, 10, 10, 0.8)')
      bowl.addColorStop(0.72, 'rgba(70, 70, 70, 0.4)')
      bowl.addColorStop(0.9, 'rgba(250, 250, 250, 0.75)')
      bowl.addColorStop(1, 'rgba(0, 0, 0, 0)')
      bumpCtx.fillStyle = bowl
      bumpCtx.fillRect(x - radius, y - radius, radius * 2, radius * 2)
    }
    // Crater field.
    for (let index = 0; index < (coarse ? 70 : Math.round(150 * vDensity * famMul.crater)); index += 1) {
      const x = rand() * width
      const y = height * 0.08 + rand() * height * 0.84
      const radius = coarse ? (2.6 + rand() * rand() * 11) * S : (1.4 + rand() * rand() * 6.2) * S
      // Soft bowl shading only - the old bright arc stroke on every
      // small crater tiled the surface with tiny wireframe rings.
      const pitAlpha = coarse ? 0.2 + rand() * 0.15 : 0.26 + rand() * 0.16
      const pit = ctx.createRadialGradient(x, y, radius * 0.1, x, y, radius * 1.15)
      pit.addColorStop(0, `rgba(0, 0, 0, ${pitAlpha})`)
      pit.addColorStop(0.8, `rgba(0, 0, 0, ${pitAlpha * 0.45})`)
      pit.addColorStop(1, 'rgba(0, 0, 0, 0)')
      ctx.fillStyle = pit
      ctx.fillRect(x - radius * 1.2, y - radius * 1.2, radius * 2.4, radius * 2.4)
      const bowl = bumpCtx.createRadialGradient(x, y, 0, x, y, radius)
      bowl.addColorStop(0, 'rgba(16, 16, 16, 0.7)')
      bowl.addColorStop(0.78, 'rgba(96, 96, 96, 0.3)')
      bowl.addColorStop(0.92, 'rgba(245, 245, 245, 0.62)')
      bowl.addColorStop(1, 'rgba(0, 0, 0, 0)')
      bumpCtx.fillStyle = bowl
      bumpCtx.fillRect(x - radius, y - radius, radius * 2, radius * 2)
    }
    // Rocky micro-grain.
    for (let index = 0; index < (coarse ? 700 : 2600); index += 1) {
      const x = rand() * width
      const y = rand() * height
      const radius = coarse ? (0.8 + rand() * 1.8) * S : (0.5 + rand() * 1.3) * S
      const light = rand() > 0.5
      ctx.beginPath()
      ctx.arc(x, y, radius, 0, Math.PI * 2)
      ctx.fillStyle = light ? toRgba(halo, 0.05 + rand() * 0.06) : `rgba(0, 0, 0, ${0.05 + rand() * 0.07})`
      ctx.fill()
      const shade = light ? 205 : 52
      bumpCtx.beginPath()
      bumpCtx.arc(x, y, radius, 0, Math.PI * 2)
      bumpCtx.fillStyle = `rgba(${shade}, ${shade}, ${shade}, ${0.25 + rand() * 0.3})`
      bumpCtx.fill()
    }
    if (kind === 'planet') {
      // Cloud wisps: thin stretched veils, almost no relief.
      ctx.globalCompositeOperation = 'screen'
      for (let index = 0; index < (coarse ? 11 : Math.round(15 * vCloudScale * famMul.cloud)); index += 1) {
        const x = rand() * width
        const y = height * 0.12 + rand() * height * 0.76
        const length = (40 + rand() * 130) * S * (coarse ? 1.25 : 1)
        const gradient = ctx.createRadialGradient(x, y, 0, x, y, length)
        gradient.addColorStop(0, toRgba(halo, (coarse ? 0.09 + rand() * 0.08 : 0.07 + rand() * 0.07) * famMul.cloudAlpha))
        gradient.addColorStop(1, 'rgba(0, 0, 0, 0)')
        ctx.save()
        ctx.translate(x, y)
        ctx.scale(1, 0.16 + rand() * 0.1)
        ctx.translate(-x, -y)
        ctx.fillStyle = gradient
        ctx.fillRect(x - length, y - length, length * 2, length * 2)
        ctx.restore()
      }
      ctx.globalCompositeOperation = 'source-over'
      // Polar caps: pale, slightly raised.
      const capNorth = ctx.createLinearGradient(0, 0, 0, height * 0.16)
      capNorth.addColorStop(0, toRgba(halo, 0.34))
      capNorth.addColorStop(1, 'rgba(0, 0, 0, 0)')
      ctx.fillStyle = capNorth
      ctx.fillRect(0, 0, width, height * 0.16)
      const capSouth = ctx.createLinearGradient(0, height, 0, height * 0.86)
      capSouth.addColorStop(0, toRgba(halo, 0.3))
      capSouth.addColorStop(1, 'rgba(0, 0, 0, 0)')
      ctx.fillStyle = capSouth
      ctx.fillRect(0, height * 0.84, width, height * 0.16)
      const capBump = bumpCtx.createLinearGradient(0, 0, 0, height * 0.16)
      capBump.addColorStop(0, 'rgba(210, 210, 210, 0.4)')
      capBump.addColorStop(1, 'rgba(0, 0, 0, 0)')
      bumpCtx.fillStyle = capBump
      bumpCtx.fillRect(0, 0, width, height * 0.16)
    }
    if (kind === 'moon' && (vMoonGlowCracks || rockyFamily === 2)) {
      // A minority of moons carry faint glowing fissures (the same map
      // drives the emissive channel, so the cracks shimmer softly).
      for (let index = 0; index < 6; index += 1) {
        let x = rand() * width
        let y = height * 0.15 + rand() * height * 0.7
        let angle = rand() * Math.PI * 2
        ctx.beginPath()
        ctx.moveTo(x, y)
        const segments = 4 + Math.floor(rand() * 4)
        for (let step = 0; step < segments; step += 1) {
          angle += (rand() - 0.5) * 1.1
          const len = (10 + rand() * 20) * S
          x += Math.cos(angle) * len
          y += Math.sin(angle) * len * 0.62
          ctx.lineTo(x, y)
        }
        ctx.strokeStyle = toRgba(halo, 0.16 + rand() * 0.12)
        ctx.lineWidth = 1.2 * S
        ctx.stroke()
      }
    }
  } else if (kind === 'gas') {
    // Website worlds: FIVE pattern families, assigned per node from the
    // variant stream - mottled cloud masses, soft unequal bands, an
    // off-centre vortex storm, broken speckle fields, and horizontal
    // flow streaks. The old single recipe (uniform horizontal bands on
    // every amber giant) made a dozen website nodes read as one wall
    // of identical wood-grain lollipops; the seeded variant rolls only
    // shuffled band counts inside that one language, which is invisible
    // at gameplay distance. Now any two website nodes in the same frame
    // differ in pattern family AND in a per-node hue drift inside the
    // amber family (gold / copper / ochre / olive-gold).
    const gCore = core.clone()
    const gGlow = glow.clone()
    const gHalo = halo.clone()
    if (hasVariant) {
      const hueDrift = (vrand() - 0.5) * 0.075
      const satDrift = (vrand() - 0.5) * 0.1
      const lightDrift = (vrand() - 0.5) * 0.05
      gCore.offsetHSL(hueDrift, satDrift, lightDrift)
      gGlow.offsetHSL(hueDrift * 0.7, satDrift, lightDrift)
      gHalo.offsetHSL(hueDrift * 0.5, satDrift * 0.6, lightDrift)
    }
    const gasBase = () => {
      const body = ctx.createLinearGradient(0, 0, 0, height)
      body.addColorStop(0, toRgba(gCore.clone().multiplyScalar(1.02), 1))
      body.addColorStop(0.2, toRgba(gCore.clone().multiplyScalar(0.9), 1))
      body.addColorStop(0.49, toRgba(gCore.clone().lerp(gGlow, 0.45), 1))
      body.addColorStop(0.78, toRgba(gCore.clone().multiplyScalar(0.8), 1))
      body.addColorStop(1, toRgba(gCore.clone().multiplyScalar(0.72), 1))
      ctx.fillStyle = body
      ctx.fillRect(0, 0, width, height)
      bumpCtx.fillStyle = 'rgb(128, 128, 128)'
      bumpCtx.fillRect(0, 0, width, height)
    }
    gasBase()
    const gasFamily = hasVariant ? Math.floor(vrand() * 5) : 0
    // Squashed soft blob (cloud puff / streak), with horizontal wrap.
    const softBlob = (x: number, y: number, radius: number, tint: THREE.Color, alpha: number, squash: number) => {
      ctx.save()
      ctx.translate(x, y)
      ctx.scale(1, squash)
      ctx.translate(-x, -y)
      blob(ctx, x, y, radius, toRgba(tint, alpha))
      ctx.restore()
      if (x < radius) {
        ctx.save()
        ctx.translate(x + width, y)
        ctx.scale(1, squash)
        ctx.translate(-(x + width), -y)
        blob(ctx, x + width, y, radius, toRgba(tint, alpha * 0.8))
        ctx.restore()
      }
      if (x > width - radius) {
        ctx.save()
        ctx.translate(x - width, y)
        ctx.scale(1, squash)
        ctx.translate(-(x - width), -y)
        blob(ctx, x - width, y, radius, toRgba(tint, alpha * 0.8))
        ctx.restore()
      }
    }
    const stormOval = (x: number, y: number, radius: number, tint: THREE.Color, alpha: number) => {
      softBlob(x, y, radius, tint, alpha, 0.42)
      blob(bumpCtx, x, y, radius * 0.5, `rgba(210, 210, 210, ${0.08 + rand() * 0.08})`)
    }
    if (gasFamily === 0) {
      // Mottled cloud masses: big soft puffs in three tints, no
      // banding anywhere - the anti-wood-grain family.
      const tints = [gGlow, gHalo, gCore.clone().multiplyScalar(0.78), gGlow.clone().lerp(gHalo, 0.5)]
      const puffs = 24 + Math.floor(rand() * 10)
      for (let index = 0; index < puffs; index += 1) {
        const x = rand() * width
        const y = rand() * height
        const radius = (26 + rand() * 72) * S
        const tint = tints[index % tints.length]
        softBlob(x, y, radius, tint, 0.17 + rand() * 0.19, 0.5 + rand() * 0.35)
        const shade = 148 + Math.floor(rand() * 44)
        blob(bumpCtx, x, y, radius * 0.8, `rgba(${shade}, ${shade}, ${shade}, ${0.1 + rand() * 0.1})`)
      }
      for (let index = 0; index < 38; index += 1) {
        const x = rand() * width
        const y = rand() * height
        const radius = (8 + rand() * 22) * S
        softBlob(x, y, radius, tints[Math.floor(rand() * tints.length)], 0.13 + rand() * 0.13, 0.55 + rand() * 0.3)
      }
      const ovals = Math.floor(rand() * 3)
      for (let index = 0; index < ovals; index += 1) {
        stormOval(rand() * width, height * 0.2 + rand() * height * 0.6, (14 + rand() * 24) * S, index % 2 === 0 ? gHalo : gCore, 0.18 + rand() * 0.12)
      }
    } else if (gasFamily === 1) {
      // Soft bands, but per-node in every dimension the old recipe held
      // constant: few-wide or many-narrow, UNEQUAL band heights, a
      // per-band diagonal slope, and a per-node contrast level.
      const wide = rand() < 0.55
      const targetCount = wide ? 5 + Math.floor(rand() * 3) : 11 + Math.floor(rand() * 5)
      const contrast = 0.22 + rand() * 0.22
      const tints = [gHalo, gGlow, gCore.clone().multiplyScalar(0.78)]
      let y = 0
      let band = 0
      while (y < height && band < targetCount + 4) {
        const bandHeight = (height / targetCount) * (0.5 + rand() * 1.15)
        const phase = rand() * Math.PI * 2
        const amp = (1 + rand() * 3.2) * S
        const slope = (rand() - 0.5) * 0.1
        const tint = tints[band % tints.length]
        const alpha = contrast * (0.65 + rand() * 0.6)
        ctx.fillStyle = toRgba(tint, alpha)
        const shade = band % 2 === 0 ? 164 : 100
        bumpCtx.fillStyle = `rgba(${shade}, ${shade}, ${shade}, 0.13)`
        for (let x = 0; x < width; x += 32 * S) {
          const wobble = Math.sin((x / width) * Math.PI * 4 + phase) * amp + slope * x
          ctx.fillRect(x, y + wobble, 32 * S + 1, bandHeight + 1)
          bumpCtx.fillRect(x, y + wobble, 32 * S + 1, bandHeight + 1)
        }
        y += bandHeight
        band += 1
      }
      const ovals = 1 + Math.floor(rand() * 3)
      for (let index = 0; index < ovals; index += 1) {
        stormOval(rand() * width, height * 0.2 + rand() * height * 0.6, (13 + rand() * 24) * S, index % 2 === 0 ? gHalo : gCore, 0.11 + rand() * 0.1)
      }
    } else if (gasFamily === 2) {
      // Vortex storm: a faint mottled field and ONE dominant spiral
      // storm placed off-centre (a centred spiral is the candy swirl
      // being abolished), arms unwinding outward and fading.
      for (let index = 0; index < 9; index += 1) {
        softBlob(rand() * width, rand() * height, (34 + rand() * 60) * S, index % 2 === 0 ? gGlow : gHalo, 0.09 + rand() * 0.07, 0.6)
      }
      const drawVortex = (vx: number, vy: number, vRadius: number, strength: number) => {
        const armTints = [gHalo, gGlow.clone().lerp(gHalo, 0.4), gGlow]
        for (let arm = 0; arm < 3; arm += 1) {
          const armPhase = (arm / 3) * Math.PI * 2 + rand() * 0.6
          const steps = 24
          for (let step = 0; step < steps; step += 1) {
            const t = step / steps
            const angle = armPhase + t * 4.1
            const dist = (4 + t * vRadius)
            const x = vx + Math.cos(angle) * dist
            const y = vy + Math.sin(angle) * dist * 0.55
            const radius = (4 + t * 17 + rand() * 5) * S * (vRadius / (66 * S))
            softBlob(x, y, radius, armTints[arm % armTints.length], strength * (0.3 * (1 - t * 0.55) + 0.04), 0.62)
            blob(bumpCtx, x, y, radius, `rgba(168, 168, 168, ${0.08 + rand() * 0.07})`)
          }
        }
        blob(ctx, vx, vy, vRadius * 0.34, toRgba(gHalo, strength * 0.46))
        blob(ctx, vx, vy, vRadius * 0.17, toRgba(gGlow, strength * 0.34))
        blob(bumpCtx, vx, vy, vRadius * 0.3, `rgba(205, 205, 205, ${0.1 + rand() * 0.08})`)
      }
      drawVortex(width * (0.22 + rand() * 0.56), height * (0.3 + rand() * 0.4), (48 + rand() * 36) * S, 1)
      if (rand() < 0.35) {
        drawVortex(rand() * width, height * (0.2 + rand() * 0.6), (22 + rand() * 16) * S, 0.7)
      }
    } else if (gasFamily === 3) {
      // Broken speckle field: hundreds of small shards and short
      // dashes over a barely-there band wash - a granular, fractured
      // skin with no long horizontal structure at all.
      for (let band = 0; band < 3; band += 1) {
        ctx.fillStyle = toRgba(band % 2 === 0 ? gGlow : gHalo, 0.09)
        ctx.fillRect(0, (height / 3) * band, width, height / 3)
      }
      const tints = [gHalo, gGlow, gCore.clone().multiplyScalar(0.76)]
      for (let index = 0; index < 240; index += 1) {
        const x = rand() * width
        const y = rand() * height
        const tint = tints[Math.floor(rand() * tints.length)]
        const alpha = 0.14 + rand() * 0.16
        if (rand() < 0.45) {
          // Short dash shard.
          ctx.save()
          ctx.translate(x, y)
          ctx.rotate((rand() - 0.5) * 0.5)
          ctx.fillStyle = toRgba(tint, alpha)
          ctx.fillRect(-(4 + rand() * 9) * S, -0.9 * S, (8 + rand() * 18) * S, 1.8 * S)
          ctx.restore()
        } else {
          const radius = (1.6 + rand() * rand() * 7) * S
          blob(ctx, x, y, radius, toRgba(tint, alpha))
        }
        if (index % 3 === 0) {
          const shade = 96 + Math.floor(rand() * 90)
          blob(bumpCtx, x, y, (2 + rand() * 5) * S, `rgba(${shade}, ${shade}, ${shade}, 0.16)`)
        }
      }
      for (let index = 0; index < 14; index += 1) {
        softBlob(rand() * width, rand() * height, (10 + rand() * 15) * S, tints[index % tints.length], 0.11 + rand() * 0.09, 0.5)
      }
    } else {
      // Flow streaks: long thin currents drifting horizontally at
      // scattered latitudes, layered over two whisper bands - motion
      // lines, not stacked planks.
      for (let band = 0; band < 2; band += 1) {
        ctx.fillStyle = toRgba(band % 2 === 0 ? gGlow : gHalo, 0.09)
        ctx.fillRect(0, height * (0.18 + band * 0.42), width, height * 0.3)
      }
      const streaks = 30 + Math.floor(rand() * 12)
      for (let index = 0; index < streaks; index += 1) {
        const x = rand() * width
        const y = rand() * height
        const length = (90 + rand() * 180) * S
        const tint = index % 2 === 0 ? gHalo : gGlow
        const alpha = 0.12 + rand() * 0.14
        softBlob(x, y, length * 0.5, tint, alpha, 0.05 + rand() * 0.05)
        softBlob(x + length * 0.32, y + (rand() - 0.5) * 7 * S, length * 0.3, tint, alpha * 0.7, 0.05 + rand() * 0.04)
        blob(bumpCtx, x, y, length * 0.4, `rgba(150, 150, 150, 0.05)`)
      }
      const ovals = Math.floor(rand() * 2)
      for (let index = 0; index < ovals; index += 1) {
        stormOval(rand() * width, height * 0.25 + rand() * height * 0.5, (12 + rand() * 18) * S, gHalo, 0.1 + rand() * 0.08)
      }
    }
    // Fine shimmer shared by all five families.
    for (let index = 0; index < 320; index += 1) {
      const x = rand() * width
      const y = rand() * height
      ctx.fillStyle = rand() > 0.5 ? toRgba(gHalo, 0.065) : 'rgba(0, 0, 0, 0.065)'
      ctx.fillRect(x, y, (5 + rand() * 18) * S, 1.1 * S)
    }
  } else if (kind === 'ice') {
    // Pale crystalline base, mostly halo/white with a cool core tint.
    const iceBase = ctx.createLinearGradient(0, 0, 0, height)
    iceBase.addColorStop(0, toRgba(halo.clone().lerp(new THREE.Color(0xffffff), 0.4), 1))
    iceBase.addColorStop(0.5, toRgba(glow.clone().lerp(halo, 0.55), 1))
    iceBase.addColorStop(1, toRgba(core.clone().lerp(halo, 0.3), 1))
    ctx.fillStyle = iceBase
    ctx.fillRect(0, 0, width, height)
    bumpCtx.fillStyle = 'rgb(150, 150, 150)'
    bumpCtx.fillRect(0, 0, width, height)
    // Ice families: dense crack web / broad plates with few thick
    // cracks / mottled frost with a light crack dusting.
    const iceFamily = hasVariant ? Math.floor(vrand() * 3) : -1
    const iceCrackMul = iceFamily === 0 ? 1.7 : iceFamily === 1 ? 0.45 : iceFamily === 2 ? 0.8 : 1
    const iceCrackWidth = iceFamily === 1 ? 1.7 : 1
    const iceBlobCount = iceFamily === 1 ? 24 : iceFamily === 2 ? 36 : 20
    const iceBlobScale = iceFamily === 1 ? 1.4 : 1
    for (let index = 0; index < iceBlobCount; index += 1) {
      const x = rand() * width
      const y = rand() * height
      const radius = (20 + rand() * 60) * S * iceBlobScale
      blob(ctx, x, y, radius, toRgba(rand() > 0.5 ? halo : core, 0.1 + rand() * 0.1))
      blob(bumpCtx, x, y, radius, `rgba(178, 178, 178, ${0.12 + rand() * 0.14})`)
    }
    // Crack network: branching random walks, bright ice line over a soft
    // shadow; the bump map carves them in.
    for (let index = 0; index < Math.round(46 * vCrackScale * iceCrackMul); index += 1) {
      let x = rand() * width
      let y = rand() * height
      let angle = rand() * Math.PI * 2
      const segments = 4 + Math.floor(rand() * 6)
      const drawWalk = (target: CanvasRenderingContext2D, style: string, lineWidth: number, offset: number) => {
        let px = x + offset
        let py = y + offset
        let pa = angle
        target.beginPath()
        target.moveTo(px, py)
        let walkState = Math.floor(rand() * 1e9)
        const walkRand = () => {
          walkState = (Math.imul(walkState ^ (walkState >>> 13), 0x5bd1e995) + 0x6d2b79f5) >>> 0
          return (walkState >>> 8) / 16777216
        }
        for (let step = 0; step < segments; step += 1) {
          pa += (walkRand() - 0.5) * 1.15
          const len = (9 + walkRand() * 22) * S
          px += Math.cos(pa) * len
          py += Math.sin(pa) * len * 0.62
          target.lineTo(px, py)
        }
        target.strokeStyle = style
        target.lineWidth = lineWidth
        target.stroke()
      }
      drawWalk(ctx, toRgba(core, 0.42), 2.4 * S * iceCrackWidth, 0.8 * S)
      drawWalk(ctx, 'rgba(255, 255, 255, 0.62)', 1.3 * S * iceCrackWidth, 0)
      drawWalk(bumpCtx, 'rgba(40, 40, 40, 0.55)', 2 * S * iceCrackWidth, 0)
    }
    // Sparkle specks.
    for (let index = 0; index < 700; index += 1) {
      const x = rand() * width
      const y = rand() * height
      ctx.fillStyle = `rgba(255, 255, 255, ${0.1 + rand() * 0.22})`
      ctx.fillRect(x, y, 1.3 * S, 1.3 * S)
    }
  } else if (kind === 'void') {
    // 未知新星: a deep nebula vortex, not a flat disc. Near-black indigo
    // body, three soft spiral arms in the type-accent tint and violet,
    // sparse star specks sunk in the dark, and gentle bump swirls so
    // the key light rakes a slow relief across it - mysterious and
    // quiet, but unmistakably a VOLUME, not a sticker.
    const voidBase = ctx.createLinearGradient(0, 0, 0, height)
    voidBase.addColorStop(0, toRgba(core.clone().lerp(glow, 0.3), 1))
    voidBase.addColorStop(0.5, toRgba(core, 1))
    voidBase.addColorStop(1, toRgba(core.clone().multiplyScalar(0.55), 1))
    ctx.fillStyle = voidBase
    ctx.fillRect(0, 0, width, height)
    bumpCtx.fillStyle = 'rgb(128, 128, 128)'
    bumpCtx.fillRect(0, 0, width, height)
    const violet = new THREE.Color(0x7a5cff)
    const armTints = [halo, glow.clone().lerp(violet, 0.45), violet.clone().lerp(halo, 0.3)]
    for (let centerIndex = 0; centerIndex < 2; centerIndex += 1) {
      const cx = width * (0.28 + centerIndex * 0.44) + (rand() - 0.5) * 40 * S
      const cy = height * (0.34 + centerIndex * 0.3) + (rand() - 0.5) * 24 * S
      blob(ctx, cx, cy, (90 + rand() * 60) * S, toRgba(glow, 0.23))
      blob(bumpCtx, cx, cy, (80 + rand() * 50) * S, 'rgba(158, 158, 158, 0.16)')
      for (let arm = 0; arm < 3; arm += 1) {
        const armPhase = (arm / 3) * Math.PI * 2 + rand() * 0.5
        const tint = armTints[arm % armTints.length]
        const steps = 26
        for (let step = 0; step < steps; step += 1) {
          const t = step / steps
          const angle = armPhase + t * 3.9
          const dist = (6 + t * 118) * S
          const x = cx + Math.cos(angle) * dist
          const y = cy + Math.sin(angle) * dist * 0.52
          const radius = (5 + t * 21 + rand() * 6) * S
          blob(ctx, x, y, radius, toRgba(tint, 0.13 + (1 - t) * 0.18 + rand() * 0.05))
          blob(bumpCtx, x, y, radius, `rgba(${150 + Math.floor(rand() * 22)}, ${150 + Math.floor(rand() * 22)}, ${150 + Math.floor(rand() * 22)}, ${0.1 + rand() * 0.1})`)
        }
      }
    }
    for (let index = 0; index < 320; index += 1) {
      const x = rand() * width
      const y = rand() * height
      ctx.fillStyle = `rgba(235, 240, 255, ${0.04 + rand() * 0.13})`
      ctx.fillRect(x, y, 1.2 * S, 1.2 * S)
    }
  } else {
    // 'star': bright granular surface that also drives the emissive map.
    const starBase = ctx.createLinearGradient(0, 0, 0, height)
    starBase.addColorStop(0, toRgba(glow.clone().lerp(halo, 0.25), 1))
    starBase.addColorStop(0.5, toRgba(glow.clone().lerp(new THREE.Color(0xffffff), 0.18), 1))
    starBase.addColorStop(1, toRgba(core.clone().lerp(glow, 0.4), 1))
    ctx.fillStyle = starBase
    ctx.fillRect(0, 0, width, height)
    bumpCtx.fillStyle = 'rgb(128, 128, 128)'
    bumpCtx.fillRect(0, 0, width, height)
    // Star families: fine-grained / coarse-grained / faculae-and-lane
    // stars - granule SIZE CLASS is the dominant read at distance, so
    // it is rolled in classes, not as a continuous nudge.
    const starFamily = hasVariant ? Math.floor(vrand() * 3) : -1
    const starGranuleMul = starFamily === 0 ? 0.62 : starFamily === 1 ? 1.55 : 1
    const starGranuleCount = starFamily === 0 ? 6000 : starFamily === 1 ? 4200 : 5200
    const starFaculaeMul = starFamily === 0 ? 0.7 : starFamily === 1 ? 1.1 : starFamily === 2 ? 1.9 : 1
    for (let index = 0; index < Math.round(13 * vFaculaeScale * starFaculaeMul); index += 1) {
      const x = rand() * width
      const y = rand() * height
      const radius = (26 + rand() * 70) * S
      blob(ctx, x, y, radius, toRgba(halo, 0.16 + rand() * 0.16))
    }
    if (starFamily === 2) {
      // Dark convection lanes between the bright faculae patches.
      for (let index = 0; index < 7; index += 1) {
        const x = rand() * width
        const y = rand() * height
        const radius = (20 + rand() * 42) * S
        blob(ctx, x, y, radius, toRgba(core, 0.2 + rand() * 0.1))
        blob(bumpCtx, x, y, radius, `rgba(70, 70, 70, ${0.14 + rand() * 0.1})`)
      }
    }
    for (let index = 0; index < starGranuleCount; index += 1) {
      const x = rand() * width
      const y = rand() * height
      const radius = (0.6 + rand() * 2.1) * S * vGranuleScale * starGranuleMul
      const bright = rand() > 0.42
      ctx.beginPath()
      ctx.arc(x, y, radius, 0, Math.PI * 2)
      ctx.fillStyle = bright ? `rgba(255, 255, 255, ${0.14 + rand() * 0.26})` : toRgba(core, 0.13 + rand() * 0.19)
      ctx.fill()
      const shade = bright ? 215 : 70
      bumpCtx.beginPath()
      bumpCtx.arc(x, y, radius, 0, Math.PI * 2)
      bumpCtx.fillStyle = `rgba(${shade}, ${shade}, ${shade}, ${0.2 + rand() * 0.25})`
      bumpCtx.fill()
    }
  }

  const map = new THREE.CanvasTexture(canvas)
  // Mipmapped minification (same choice the summon-star path already
  // makes): without mip levels the 512x256 terrain samples as aliased
  // noise at gameplay distance and the eye averages it into a smooth
  // billiard ball; with them, continents / basins / bands average into
  // readable tonal regions - the surface "skin" survives the distance.
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.magFilter = THREE.LinearFilter
  map.colorSpace = THREE.SRGBColorSpace
  map.wrapS = THREE.RepeatWrapping
  const bumpMap = new THREE.CanvasTexture(bumpCanvas)
  bumpMap.minFilter = THREE.LinearMipmapLinearFilter
  bumpMap.magFilter = THREE.LinearFilter
  bumpMap.wrapS = THREE.RepeatWrapping
  // Per-kind roughness character (the material's scalar roughness stays
  // as the overall multiplier): ice keeps genuinely smooth plates with
  // rough carved cracks, rock stays near-matte with smoother basin
  // floors, gas bands shimmer between satin and matte.
  const roughnessProfile = kind === 'void'
    ? { base: 205, amp: 42 }
    : kind === 'ice'
    ? { base: 148, amp: 74 }
    : kind === 'gas'
      ? { base: 206, amp: 50 }
      : kind === 'moon'
        ? { base: 243, amp: 38 }
        : kind === 'star'
          ? { base: 226, amp: 36 }
          : { base: 233, amp: 58 }
  const roughnessMap = deriveRoughnessMap(bumpCanvas, roughnessProfile.base, roughnessProfile.amp)
  return { map, bumpMap, roughnessMap }
}

const createSummonCelestialTexture = (palette: CelestialPalette, seed: number) => {
  const surface = createCelestialSurface('planet', palette, seed, 1024, 512, true)
  // Mipmaps average the large terrain features into readable tones at
  // gameplay distance instead of letting them dissolve into sampling noise.
  surface.map.minFilter = THREE.LinearMipmapLinearFilter
  surface.bumpMap.minFilter = THREE.LinearMipmapLinearFilter
  return surface
}

// The home-graph summon node is a one-of-one star: it gets its own surface
// painter (dense gold convection granulation, bright faculae patches, dark
// lanes, a few near-white active knots) that no other node shares. Built
// once and cached for the app's lifetime - there is only ever one of it.
let summonNodeSurfaceCache: { map: THREE.Texture; bumpMap: THREE.Texture; roughnessMap: THREE.Texture } | null = null
const getSummonNodeSurface = () => {
  if (summonNodeSurfaceCache) return summonNodeSurfaceCache
  const width = 1024
  const height = 512
  const S = width / 512
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const bumpCanvas = document.createElement('canvas')
  bumpCanvas.width = width
  bumpCanvas.height = height
  const ctx = canvas.getContext('2d')
  const bumpCtx = bumpCanvas.getContext('2d')
  if (!ctx || !bumpCtx) {
    const fallback = new THREE.CanvasTexture(canvas)
    summonNodeSurfaceCache = { map: fallback, bumpMap: fallback, roughnessMap: fallback }
    return summonNodeSurfaceCache
  }
  let rngState = 0x9e3779b9
  const rand = () => {
    rngState = (rngState + 0x6d2b79f5) >>> 0
    let t = rngState
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const core = new THREE.Color(0xc9962e)
  const glow = new THREE.Color(0xf2c96d)
  const halo = new THREE.Color(0xffe9a8)
  const toRgba = (color: THREE.Color, alpha: number) => `rgba(${Math.round(color.r * 255)}, ${Math.round(color.g * 255)}, ${Math.round(color.b * 255)}, ${alpha})`
  const blob = (target: CanvasRenderingContext2D, x: number, y: number, radius: number, style: string) => {
    const gradient = target.createRadialGradient(x, y, 0, x, y, radius)
    gradient.addColorStop(0, style)
    gradient.addColorStop(1, 'rgba(0, 0, 0, 0)')
    target.fillStyle = gradient
    target.fillRect(x - radius, y - radius, radius * 2, radius * 2)
  }
  const base = ctx.createLinearGradient(0, 0, 0, height)
  base.addColorStop(0, toRgba(glow.clone().lerp(halo, 0.3), 1))
  base.addColorStop(0.5, toRgba(glow.clone().lerp(new THREE.Color(0xffffff), 0.22), 1))
  base.addColorStop(1, toRgba(core.clone().lerp(glow, 0.45), 1))
  ctx.fillStyle = base
  ctx.fillRect(0, 0, width, height)
  bumpCtx.fillStyle = 'rgb(128, 128, 128)'
  bumpCtx.fillRect(0, 0, width, height)
  // Large bright faculae patches.
  for (let index = 0; index < 16; index += 1) {
    const x = rand() * width
    const y = rand() * height
    const radius = (40 + rand() * 70) * S
    blob(ctx, x, y, radius, toRgba(halo, 0.1 + rand() * 0.1))
    if (x < radius) blob(ctx, x + width, y, radius, toRgba(halo, 0.08))
    if (x > width - radius) blob(ctx, x - width, y, radius, toRgba(halo, 0.08))
  }
  // Dark elongated lanes between convection cells.
  for (let index = 0; index < 12; index += 1) {
    const x = rand() * width
    const y = rand() * height
    const radius = (30 + rand() * 55) * S
    ctx.save()
    ctx.translate(x, y)
    ctx.scale(1, 0.32)
    ctx.translate(-x, -y)
    blob(ctx, x, y, radius, toRgba(core.clone().multiplyScalar(0.55), 0.15 + rand() * 0.09))
    ctx.restore()
  }
  // Dense convection granulation - the "rich" in this star's skin.
  for (let index = 0; index < 9000; index += 1) {
    const x = rand() * width
    const y = rand() * height
    const radius = (0.6 + rand() * 2.4) * S
    const bright = rand() > 0.4
    ctx.beginPath()
    ctx.arc(x, y, radius, 0, Math.PI * 2)
    ctx.fillStyle = bright ? `rgba(255, 246, 214, ${0.1 + rand() * 0.26})` : toRgba(core.clone().multiplyScalar(0.6), 0.12 + rand() * 0.2)
    ctx.fill()
    const shade = bright ? 218 : 66
    bumpCtx.beginPath()
    bumpCtx.arc(x, y, radius, 0, Math.PI * 2)
    bumpCtx.fillStyle = `rgba(${shade}, ${shade}, ${shade}, ${0.2 + rand() * 0.28})`
    bumpCtx.fill()
  }
  // Near-white active knots - small, sparse, unmistakable.
  for (let index = 0; index < 5; index += 1) {
    const x = rand() * width
    const y = height * 0.2 + rand() * height * 0.6
    const radius = (6 + rand() * 7) * S
    blob(ctx, x, y, radius, 'rgba(255, 252, 238, 0.5)')
    blob(bumpCtx, x, y, radius, 'rgba(235, 235, 235, 0.5)')
  }
  const map = new THREE.CanvasTexture(canvas)
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.magFilter = THREE.LinearFilter
  map.colorSpace = THREE.SRGBColorSpace
  map.wrapS = THREE.RepeatWrapping
  const bumpMap = new THREE.CanvasTexture(bumpCanvas)
  bumpMap.minFilter = THREE.LinearMipmapLinearFilter
  bumpMap.magFilter = THREE.LinearFilter
  bumpMap.wrapS = THREE.RepeatWrapping
  const roughnessMap = deriveRoughnessMap(bumpCanvas, 230, 34)
  summonNodeSurfaceCache = { map, bumpMap, roughnessMap }
  return summonNodeSurfaceCache
}

const seedFromString = (value: string) => {
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 16777619)
  }
  return ((hash >>> 0) % 100000) / 100000
}

// Node body palettes derive from the node's type color so the type hue
// stays the body's dominant color (getNodeColor semantics untouched).
const deriveNodeCelestialPalette = (typeColor: number, desaturate = 0): CelestialPalette => {
  const base = new THREE.Color(typeColor)
  const lift = (color: THREE.Color, amount: number) => color.clone().lerp(new THREE.Color(0xffffff), amount)
  const soften = (color: THREE.Color) => {
    if (desaturate <= 0) return color
    const gray = new THREE.Color(color.r * 0.45 + color.g * 0.4 + color.b * 0.35)
    gray.setRGB(
      color.r * 0.299 + color.g * 0.587 + color.b * 0.114,
      color.r * 0.299 + color.g * 0.587 + color.b * 0.114,
      color.r * 0.299 + color.g * 0.587 + color.b * 0.114,
    )
    return color.clone().lerp(gray, desaturate)
  }
  return {
    // Value re-grade: the core now keeps 95% of the (already lifted)
    // type colour plus a step toward white, and the glow lifts 8%
    // toward white as well - the painter's own gradient and terrain
    // tints supply the shading range, so the albedo entering them has
    // to start bright or every multiplication lands in the murk.
    core: soften(base.clone().multiplyScalar(0.95).lerp(new THREE.Color(0xffffff), 0.06)).getHex(),
    glow: soften(lift(base, 0.08)).getHex(),
    halo: soften(lift(base, 0.5)).getHex(),
    particle: soften(lift(base, 0.68)).getHex(),
  }
}

// 未知新星 (undiscovered-star) palette: a deep indigo void for every
// such node, with the node's own type color surviving only as the
// nebula-swirl accent (halo/particle), so the mystery body still
// whispers which family it belongs to.
const deriveVoidPalette = (node: KnowledgeNode): CelestialPalette => {
  const typeColor = new THREE.Color(typeColors[node.type] ?? typeColors.topic)
  return {
    core: 0x131c48,
    glow: 0x2e4396,
    halo: typeColor.clone().lerp(new THREE.Color(0xffffff), 0.35).getHex(),
    particle: typeColor.clone().lerp(new THREE.Color(0xffffff), 0.62).getHex(),
  }
}

const isVoidNode = (node: KnowledgeNode) => node.title.startsWith('未知新星')

// Per-node tint individuality: a small seeded HSL nudge applied to the
// whole palette, so same-type nodes sit in the same color family yet no
// two are exactly the same hue/lightness. Rolls come from dedicated
// seed suffixes, independent of the surface seed stream.
const jitterNodePalette = (palette: CelestialPalette, nodeId: string): CelestialPalette => {
  const hue = (seedFromString(`${nodeId}:tint-h`) - 0.5) * 0.055
  const sat = (seedFromString(`${nodeId}:tint-s`) - 0.5) * 0.09
  const light = (seedFromString(`${nodeId}:tint-l`) - 0.5) * 0.075
  const apply = (hex: number) => {
    const color = new THREE.Color(hex)
    color.offsetHSL(hue, sat, light)
    return color.getHex()
  }
  return { core: apply(palette.core), glow: apply(palette.glow), halo: apply(palette.halo), particle: apply(palette.particle) }
}

const nodeCelestialKind = (type: KnowledgeNode['type']): CelestialKind => {
  if (type === 'topic') return 'star'
  if (type === 'project') return 'planet'
  if (type === 'resource') return 'moon'
  if (type === 'website') return 'gas'
  return 'ice'
}

// Concentric thin-ring texture for ringed gas giants (drawn in the ring
// geometry's planar UV space).
const createGasGiantRingTexture = () => {
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 256
  const ctx = canvas.getContext('2d')
  if (!ctx) return new THREE.CanvasTexture(canvas)
  ctx.clearRect(0, 0, 256, 256)
  for (let radius = 74; radius < 127; radius += 1) {
    const t = (radius - 74) / 53
    const band = Math.sin(t * Math.PI * 9.5) * 0.5 + 0.5
    const alpha = 0.05 + band * 0.3 * Math.sin(t * Math.PI)
    ctx.beginPath()
    ctx.arc(128, 128, radius, 0, Math.PI * 2)
    ctx.strokeStyle = `rgba(255, 255, 255, ${alpha.toFixed(3)})`
    ctx.lineWidth = 1
    ctx.stroke()
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.minFilter = THREE.LinearFilter
  return texture
}

// Speckled dust annulus for the summon node's orbit ring: hundreds of tiny
// motes (plus a few larger pebbles) in the ring band, no continuous fill -
// it should read as orbiting dust, not a solid disc.
const createSummonDustRingTexture = () => {
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 256
  const ctx = canvas.getContext('2d')
  if (!ctx) return new THREE.CanvasTexture(canvas)
  ctx.clearRect(0, 0, 256, 256)
  let rngState = 0x51ab3f77
  const rand = () => {
    rngState = (rngState + 0x6d2b79f5) >>> 0
    let t = rngState
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  // Faint continuous band so the ring survives at full-graph distance.
  for (let radius = 95; radius < 126; radius += 1) {
    const t = (radius - 95) / 31
    ctx.beginPath()
    ctx.arc(128, 128, radius, 0, Math.PI * 2)
    ctx.strokeStyle = `rgba(255, 255, 255, ${(0.028 + Math.sin(t * Math.PI) * 0.05).toFixed(3)})`
    ctx.lineWidth = 1
    ctx.stroke()
  }
  for (let index = 0; index < 1150; index += 1) {
    const angle = rand() * Math.PI * 2
    const radius = 96 + rand() * 29
    const x = 128 + Math.cos(angle) * radius
    const y = 128 + Math.sin(angle) * radius
    const size = index % 41 === 0 ? 1.6 + rand() * 1.1 : 0.4 + rand() * 1.1
    ctx.beginPath()
    ctx.arc(x, y, size, 0, Math.PI * 2)
    ctx.fillStyle = `rgba(255, 255, 255, ${0.16 + rand() * 0.6})`
    ctx.fill()
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.minFilter = THREE.LinearMipmapLinearFilter
  return texture
}

// Thin atmosphere shell for a summon planet: a fresnel limb glow in the
// palette's halo color, brightest at the silhouette edge, gone at the disc
// centre. Uses the same alpha-preserving additive blending as the summon
// black-hole glow materials (see the note at summonBlackHoleParams).
// Stardust halo layer (Meta/Dots-style luminous dust): every celestial
// body carries a small cloud of soft round dust motes in its own colour
// - clumped, varied in size and brightness, drifting slowly in the
// vertex shader. GPU-only: positions are static attributes, ALL motion
// (swirl, breathing, twinkle) is computed from the time uniform, so the
// CPU cost per frame is one uniform push per material. NO cross / plus
// sparkles and no uniform sugar-sprinkle: particles cluster around a
// few seeded clump centres with individual sizes, speeds and phases.
//
// Performance budget: three density tiers cap the TOTAL mote count
// (high 1.0 / mid 0.55 / low 0.22 of each body's rolled count, applied
// in-shader via a per-particle rank attribute - zero rebuilds). The
// governor in the render loop starts at MID, steps up only when frame
// time has sustained headroom, and steps down the moment it degrades;
// it adjusts ONLY this density - body brightness, colour and texture
// quality are never traded for performance.
//
// Stardust theme (?theme=stardust): callers pass the J-Pet weighted
// colour pool and the sprite becomes the angel-stardust mote - a
// white-hot core fading through the body colour (.9 @ .22, .28 @ .55)
// to transparent, exactly the gradient of J-Pet's stardustSprite.
const DUST_TIER_DENSITY = [0.22, 0.55, 1]
const createBodyDust = (
  radius: number,
  colorHex: number,
  seedKey: string,
  registerMaterial: (material: THREE.ShaderMaterial) => void,
  registerGeometry: (geometry: THREE.BufferGeometry) => void,
  // Stardust theme only: the J-Pet weighted colour pool. When given,
  // each mote draws its colour from the pool instead of tinting the
  // single base colour, and the sprite switches to the white-hot-core
  // gradient (uStardust). Undefined for every other theme, whose mote
  // colours and falloff stay exactly as shipped.
  poolHexes?: number[],
) => {
  let state = (Math.floor(seedFromString(seedKey) * 1e9) ^ 0x27d4eb2f) >>> 0
  const rand = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const count = Math.max(8, Math.min(30, Math.round(radius * 34)))
  const clumps: THREE.Vector3[] = []
  const clumpCount = 3 + Math.floor(rand() * 3)
  for (let index = 0; index < clumpCount; index += 1) {
    const theta = rand() * Math.PI * 2
    const z = rand() * 2 - 1
    const xy = Math.sqrt(1 - z * z)
    const dist = radius * (1.3 + rand() * 0.65)
    clumps.push(new THREE.Vector3(Math.cos(theta) * xy * dist, z * dist * 0.82, Math.sin(theta) * xy * dist))
  }
  const positions = new Float32Array(count * 3)
  const colors = new Float32Array(count * 3)
  const sizes = new Float32Array(count)
  const phases = new Float32Array(count)
  const speeds = new Float32Array(count)
  const ranks = new Float32Array(count)
  const axes = new Float32Array(count * 3)
  const baseColor = new THREE.Color(colorHex)
  const white = new THREE.Color(0xffffff)
  for (let index = 0; index < count; index += 1) {
    const clump = clumps[Math.floor(rand() * clumps.length)]
    const spread = radius * (0.16 + rand() * 0.22)
    const gauss = () => (rand() + rand() + rand() - 1.5) / 1.5
    positions[index * 3] = clump.x + gauss() * spread
    positions[index * 3 + 1] = clump.y + gauss() * spread * 0.82
    positions[index * 3 + 2] = clump.z + gauss() * spread
    // Stardust pool path: colour comes from the weighted J-Pet pool
    // (accent / light / white / warm gold), with only a whisper of
    // per-mote white variation on top.
    const tint = poolHexes
      ? new THREE.Color(poolHexes[Math.floor(rand() * poolHexes.length)]).lerp(white, rand() * 0.12)
      : baseColor.clone().lerp(white, rand() * 0.35)
    colors[index * 3] = tint.r
    colors[index * 3 + 1] = tint.g
    colors[index * 3 + 2] = tint.b
    sizes[index] = 0.1 + rand() * rand() * 0.3
    phases[index] = rand() * Math.PI * 2
    speeds[index] = (0.05 + rand() * 0.17) * (rand() > 0.5 ? 1 : -1)
    ranks[index] = rand()
    const theta = rand() * Math.PI * 2
    const z = rand() * 2 - 1
    const xy = Math.sqrt(1 - z * z)
    axes[index * 3] = Math.cos(theta) * xy
    axes[index * 3 + 1] = z
    axes[index * 3 + 2] = Math.sin(theta) * xy
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3))
  geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1))
  geometry.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1))
  geometry.setAttribute('aSpeed', new THREE.BufferAttribute(speeds, 1))
  geometry.setAttribute('aRank', new THREE.BufferAttribute(ranks, 1))
  geometry.setAttribute('aAxis', new THREE.BufferAttribute(axes, 3))
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uDensity: { value: DUST_TIER_DENSITY[1] },
      uOpacity: { value: 0.55 },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
      uStardust: { value: poolHexes ? 1 : 0 },
    },
    vertexShader: `
      attribute vec3 aColor;
      attribute vec3 aAxis;
      attribute float aSize;
      attribute float aPhase;
      attribute float aSpeed;
      attribute float aRank;
      uniform float uTime;
      uniform float uDensity;
      uniform float uPixelRatio;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        vColor = aColor;
        float angle = aSpeed * uTime + aPhase * 0.35;
        float c = cos(angle);
        float s = sin(angle);
        vec3 p = position * c + cross(aAxis, position) * s + aAxis * dot(aAxis, position) * (1.0 - c);
        p *= 1.0 + 0.05 * sin(uTime * 0.35 + aPhase * 3.1);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vAlpha = 0.62 + 0.38 * sin(uTime * (0.5 + abs(aSpeed) * 2.2) + aPhase * 5.0);
        float on = step(aRank, uDensity);
        gl_PointSize = on * aSize * uPixelRatio * (150.0 / max(0.1, -mv.z));
        gl_Position = projectionMatrix * mv;
        if (on < 0.5) gl_Position = vec4(0.0, 0.0, -10.0, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uOpacity;
      uniform float uStardust;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        float d = length(gl_PointCoord - 0.5) * 2.0;
        float a;
        vec3 col = vColor;
        if (uStardust > 0.5) {
          // J-Pet stardustSprite stops, verbatim: white-hot core
          // (white, alpha 1) -> body colour at alpha .9 by d=.22 ->
          // .28 by d=.55 -> transparent at d=1. The dazzle is the
          // white core plus the bright halo, not a saturated disc.
          a = d < 0.22 ? mix(1.0, 0.9, d / 0.22)
            : d < 0.55 ? mix(0.9, 0.28, (d - 0.22) / 0.33)
            : mix(0.28, 0.0, clamp((d - 0.55) / 0.45, 0.0, 1.0));
          col = mix(vec3(1.0), vColor, smoothstep(0.02, 0.24, d));
        } else {
          a = pow(smoothstep(1.0, 0.0, d), 1.8);
        }
        gl_FragColor = vec4(col, a * vAlpha * uOpacity);
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
  })
  registerMaterial(material)
  registerGeometry(geometry)
  const points = new THREE.Points(geometry, material)
  points.frustumCulled = false
  points.renderOrder = 6
  return points
}

const createSummonAtmosphereMaterial = (color: THREE.Color, strength: number) => new THREE.ShaderMaterial({
  uniforms: {
    uColor: { value: color },
    uStrength: { value: strength },
  },
  vertexShader: `
    varying vec3 vNormalV;
    varying vec3 vViewDir;
    void main() {
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      vNormalV = normalize(normalMatrix * normal);
      vViewDir = normalize(-mv.xyz);
      gl_Position = projectionMatrix * mv;
    }
  `,
  fragmentShader: `
    uniform vec3 uColor;
    uniform float uStrength;
    varying vec3 vNormalV;
    varying vec3 vViewDir;
    void main() {
      // Redesign discipline: the shell is a THIN LIMB LINE only. The
      // rim power went 3.1 -> 4.4 so the glow band hugs the silhouette
      // instead of washing a third of the disc, and every call site's
      // strength is capped well under the body's own brightness - the
      // shell may never again out-shine the body it wraps (that was
      // the whole "glass bubble" read: bright rim, absent body).
      float rim = pow(1.0 - abs(dot(normalize(vNormalV), normalize(vViewDir))), 4.4);
      // Layer contract (docs/layer-contract.md): the label band is a
      // hard zero for every light layer. The rim term already sends
      // the face contribution to ~0; this dip makes the centre of the
      // disc EXACTLY zero so the guarantee is structural, not a
      // side effect of the rim exponent a reskin might retune.
      float labelBandDip = 1.0 - smoothstep(0.80, 0.97, abs(dot(normalize(vNormalV), normalize(vViewDir))));
      gl_FragColor = vec4(uColor * rim * labelBandDip * uStrength, 1.0);
    }
  `,
  transparent: true,
  depthWrite: false,
  blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneFactor,
  blendSrcAlpha: THREE.ZeroFactor,
  blendDstAlpha: THREE.OneFactor,
})

const createSummonCelestialGeometry = (radius: number) => new THREE.SphereGeometry(radius, 64, 48)

const screenHitScratchWorld = new THREE.Vector3()
const screenHitScratchProjected = new THREE.Vector3()

const getScreenHit = (
  screenPoint: { x: number; y: number },
  meshes: Map<string, THREE.Mesh>,
  camera: THREE.PerspectiveCamera,
  renderer: THREE.WebGLRenderer,
) => {
  const best = { id: undefined as string | undefined, node: undefined as KnowledgeNode | undefined, distance: Infinity, world: new THREE.Vector3(), screenRadius: 0 }
  const viewportWidth = renderer.domElement.clientWidth
  const viewportHeight = renderer.domElement.clientHeight
  const projectionScale = renderer.domElement.height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)))
  meshes.forEach((mesh, id) => {
    mesh.getWorldPosition(screenHitScratchWorld)
    const projected = screenHitScratchProjected.copy(screenHitScratchWorld).project(camera)
    if (projected.z < -1 || projected.z > 1) return
    const sx = (projected.x * 0.5 + 0.5) * viewportWidth
    const sy = (-projected.y * 0.5 + 0.5) * viewportHeight
    const node = mesh.userData.node as KnowledgeNode
    const radius = getKnowledgeNodeRadius(node)
    const screenRadius = (radius / Math.max(1, camera.position.distanceTo(screenHitScratchWorld))) * projectionScale
    const hitRadius = Math.max(24, screenRadius + 18)
    const distance = Math.hypot(screenPoint.x - sx, screenPoint.y - sy)
    if (distance <= hitRadius && distance < best.distance) {
      best.id = id
      best.node = node
      best.distance = distance
      best.world.copy(screenHitScratchWorld)
      best.screenRadius = screenRadius
    }
  })
  return best.node ? best : undefined
}

const getScreenSummonHit = (
  screenPoint: { x: number; y: number },
  meshes: Map<string, THREE.Mesh>,
  camera: THREE.PerspectiveCamera,
  renderer: THREE.WebGLRenderer,
) => {
  const viewportWidth = renderer.domElement.clientWidth
  const viewportHeight = renderer.domElement.clientHeight
  const projectionScale = renderer.domElement.height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)))
  let best: { id: string; distance: number } | undefined
  meshes.forEach((mesh, id) => {
    if (!mesh.visible) return
    mesh.getWorldPosition(screenHitScratchWorld)
    const projected = screenHitScratchProjected.copy(screenHitScratchWorld).project(camera)
    if (projected.z < -1 || projected.z > 1) return
    const sx = (projected.x * 0.5 + 0.5) * viewportWidth
    const sy = (-projected.y * 0.5 + 0.5) * viewportHeight
    const screenRadius = (0.52 / Math.max(1, camera.position.distanceTo(screenHitScratchWorld))) * projectionScale
    const hitRadius = Math.max(28, screenRadius + 22)
    const distance = Math.hypot(screenPoint.x - sx, screenPoint.y - sy)
    if (distance <= hitRadius && (!best || distance < best.distance)) best = { id, distance }
  })
  return best?.id
}

const createSelectBurst = (position: THREE.Vector3, color: number, texture: THREE.Texture) => {
  const group = new THREE.Group()
  group.position.copy(position)
  group.userData.createdAt = performance.now() * 0.001
  ;[0, 1].forEach((index) => {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.72 + index * 0.22, 0.86 + index * 0.22, 72),
      makeHaloMaterial(color, 0.34 - index * 0.08),
    )
    ring.userData = { baseScale: 1 + index * 0.24, speed: 1.1 + index * 0.35 }
    group.add(ring)
  })
  const flare = new THREE.Sprite(new THREE.SpriteMaterial({
    map: texture,
    color,
    opacity: 0.46,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  }))
  flare.scale.setScalar(2.35)
  flare.userData = { flare: true }
  group.add(flare)
  return group
}

const createDeselectBurst = (position: THREE.Vector3, color: number, texture: THREE.Texture) => {
  const group = createSelectBurst(position, color, texture)
  group.userData.reverse = true
  group.children.forEach((child, index) => {
    child.userData.baseScale = child instanceof THREE.Sprite ? 2.5 : 1.75 + index * 0.22
  })
  return group
}

const randomCometDelay = () => 8 + Math.random() * 17

const createComet = (texture: THREE.Texture) => {
  const group = new THREE.Group()
  const fromLeft = Math.random() > 0.5
  const startX = fromLeft ? -58 - Math.random() * 22 : 58 + Math.random() * 22
  const startY = 26 + Math.random() * 24
  const startZ = -42 - Math.random() * 60
  const direction = new THREE.Vector3(fromLeft ? 1 : -1, -0.42 - Math.random() * 0.3, 0.08 + Math.random() * 0.12).normalize()
  const speed = 12 + Math.random() * 8
  const tailLength = 10 + Math.random() * 6
  const points = Array.from({ length: 14 }, (_, index) => direction.clone().multiplyScalar(-tailLength * (index / 13)))
  const geometry = new THREE.BufferGeometry().setFromPoints(points)
  const colors = new Float32Array(points.length * 3)
  for (let i = 0; i < points.length; i += 1) {
    const strength = 1 - i / points.length
    colors[i * 3] = 0.58 * strength
    colors[i * 3 + 1] = 0.78 * strength
    colors[i * 3 + 2] = 1.18 * strength
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  const tail = new THREE.Line(geometry, new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.54,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  }))
  const core = new THREE.Sprite(new THREE.SpriteMaterial({
    map: texture,
    color: 0xf1f8ff,
    opacity: 0.86,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  }))
  core.scale.setScalar(1.3 + Math.random() * 0.6)
  group.add(tail)
  group.add(core)
  group.position.set(startX, startY, startZ)
  group.userData = {
    createdAt: performance.now() * 0.001,
    life: 2.5 + Math.random() * 0.9,
    direction,
    speed,
  }
  return group
}

// ---------------------------------------------------------------------------
// Summon transition stardust (replaces the warp, v1.2.0).
//
// Ported from J-Pet's "last touch" angel-stardust farewell (stardustBurst,
// j-pet v90): ~530 glowing motes spiral out along three galactic arms —
// inner motes orbit faster than outer ones, the arms trail behind, the
// bright core motes burst first — then the whole cloud breaks free with
// its tangential inertia and streams outward trailing light. Two
// deliberate departures from the J-Pet original: (1) its upward "return
// to the sky" current is NOT ported — J-Space already floats in the
// star sea, so the bloom is a radial spiral around the summon star
// with a slight disc tilt and no privileged direction; (2) every pose
// is a closed-form function of the timeline τ, so the return trip
// plays the identical timeline backwards (convergence) through the
// same evaluator, and the per-frame loop allocates nothing.
//
// v1.2.1 (Jimmy's ruling after watching v1.2.0 live): the 4.6s slow
// spiral read as sluggish — the timeline is re-authored as a firework:
// near-simultaneous ignition, peak velocity at the start, arms flung
// open in ~0.3s, long trails, gone in ~1.15s. And the scene switch no
// longer waits for the particles to finish: App flips the mode at
// SUMMON_TRANSITION_SWITCH_MS, mid-burst, while the frame loop drives
// the house motion-blur envelope (applyFocusMotionBlur, the same
// mechanism as the focus flights) to its peak over the switch point —
// the cut happens inside the blur + dust cloud and is never seen.
//
// v1.2.2 (Jimmy, after watching v1.2.1): two refinements — the cloud
// opens wider (spread multipliers on spiral growth + burst speed,
// timing untouched), and the dust no longer renders inside the main
// canvas: it lives on a separate overlay canvas composited above the
// blurred scene, so the blur cover softens only the scene it is
// hiding and the motes + trails stay sharp for the whole ride.
// ---------------------------------------------------------------------------
export const SUMMON_TRANSITION_MS = 1150
export const SUMMON_TRANSITION_SWITCH_MS = 600
const STARDUST_TOTAL_S = SUMMON_TRANSITION_MS / 1000
const STARDUST_MAIN_COUNT = 460
const STARDUST_CORE_COUNT = 72
const STARDUST_COUNT = STARDUST_MAIN_COUNT + STARDUST_CORE_COUNT
// J-Pet's disc radius in stage pixels; burst speeds and mote sizes in
// the params below are authored against it and rescaled by the real
// disc radius at runtime.
const STARDUST_REF_DISC_PX = 130
// Spread widening (v1.2.2, Jimmy: the firework should open wider and
// grander): spiral growth and burst speeds scale up together — the
// cloud's max radius goes 4.94 → 6.76 disc units (+37%), the ring at
// the 600ms switch point 2.62 → 3.54 — while every timing value
// (delays, spiral durations, lifetimes, the 1150/600ms structure)
// stays exactly as authored for v1.2.1. The return trip reads the
// same poses backwards, so the convergence start opens by the same
// amount with no extra code.
const STARDUST_SPREAD_GROW_MUL = 1.3
const STARDUST_SPREAD_BURST_MUL = 1.4

// mulberry32: the burst layout is identical on every run (and identical
// for the mirrored return), like every other seeded system in this file.
const createStardustRng = (seed: number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type StardustParams = {
  delay: Float32Array
  spiralDur: Float32Array
  life: Float32Array
  ang0: Float32Array
  rad0: Float32Array
  omega: Float32Array
  grow: Float32Array
  burst: Float32Array
  sizeSeed: Float32Array
  phase: Float32Array
  colorSlot: Uint8Array
}

const buildStardustParams = (): StardustParams => {
  const rand = createStardustRng(0x5eed4601)
  const params: StardustParams = {
    delay: new Float32Array(STARDUST_COUNT),
    spiralDur: new Float32Array(STARDUST_COUNT),
    life: new Float32Array(STARDUST_COUNT),
    ang0: new Float32Array(STARDUST_COUNT),
    rad0: new Float32Array(STARDUST_COUNT),
    omega: new Float32Array(STARDUST_COUNT),
    grow: new Float32Array(STARDUST_COUNT),
    burst: new Float32Array(STARDUST_COUNT),
    sizeSeed: new Float32Array(STARDUST_COUNT),
    phase: new Float32Array(STARDUST_COUNT),
    colorSlot: new Uint8Array(STARDUST_COUNT),
  }
  const sizeFor = (big: boolean) => {
    if (big) return 2.6 + rand() * 3.4
    const tier = rand()
    return tier < 0.68 ? 0.7 + rand() * 1.1 : tier < 0.94 ? 1.9 + rand() * 1.7 : 3.8 + rand() * 3
  }
  for (let index = 0; index < STARDUST_COUNT; index += 1) {
    const core = index >= STARDUST_MAIN_COUNT
    // J-Pet: ~72% of motes ride the three arms (angle dragged back by
    // radius = trailing spiral arms), the rest fill the body uniformly.
    const rad0 = core ? 0.05 + rand() * 0.27 : Math.sqrt(rand())
    const arm = Math.floor(rand() * 3)
    const ang0 = rand() < 0.72
      ? arm * ((Math.PI * 2) / 3) - rad0 * 2.25 + (rand() * 2 - 1) * (0.1 + rad0 * 0.16)
      : rand() * Math.PI * 2
    // Firework authoring (v1.2.1): ignition is near-simultaneous (the
    // core lights first, main motes within ~0.09s), the spiral phase
    // is a quick ~0.2-0.4s twist at raised omega/grow so the three
    // arms still read as they fling open, and burst speeds run ~2.4x
    // the old spiral's so the cloud covers its distance in the short
    // free-flight window and the trails stretch.
    const spiralDur = core ? 0.2 + rand() * 0.08 : 0.26 + rand() * 0.14
    const delay = core ? rand() * 0.03 : rad0 * 0.05 + rand() * 0.04
    const burstMin = core ? 430 : 180 + rad0 * 170
    const burstMax = core ? 700 : 320 + rad0 * 220
    params.rad0[index] = rad0
    params.ang0[index] = ang0
    params.omega[index] = (3.1 + rand() * 1.1) * (1.18 - rad0 * 0.38)
    params.grow[index] = (0.52 + rand() * 0.42 + rad0 * 0.09) * STARDUST_SPREAD_GROW_MUL
    params.spiralDur[index] = spiralDur
    params.delay[index] = delay
    params.burst[index] = ((burstMin + rand() * (burstMax - burstMin)) / STARDUST_REF_DISC_PX) * STARDUST_SPREAD_BURST_MUL
    // Life is clamped so the very last mote has faded by the timeline
    // end (the transition completes at exactly STARDUST_TOTAL_S).
    params.life[index] = Math.min(
      spiralDur + 0.6 + rand() * 0.26,
      STARDUST_TOTAL_S - delay - 0.05,
    )
    params.sizeSeed[index] = sizeFor(core)
    params.phase[index] = rand() * Math.PI * 2
    params.colorSlot[index] = Math.floor(rand() * 7)
  }
  return params
}

const stardustSpiralScratch = { x: 0, y: 0, ang: 0 }
// Spiral-phase pose (disc units) at local time lt: the closed-form twin
// of J-Pet's integrator — radius follows ∫grow·(0.32 + 1.65·sk²) exactly,
// angle integrates ω/(0.55 + rad) against the running average radius.
const stardustSpiralPose = (params: StardustParams, index: number, lt: number) => {
  const dur = params.spiralDur[index]
  const grow = params.grow[index]
  const lt3 = lt * lt * lt
  const invDur2 = 1 / (dur * dur)
  const rad = params.rad0[index] + grow * (0.32 * lt + 0.55 * lt3 * invDur2)
  const radAvg = params.rad0[index] + grow * (0.16 * lt + 0.1375 * lt3 * invDur2)
  const ang = params.ang0[index] + (params.omega[index] * lt) / (0.55 + radAvg)
  stardustSpiralScratch.x = Math.cos(ang) * rad
  stardustSpiralScratch.y = Math.sin(ang) * rad
  stardustSpiralScratch.ang = ang
  return stardustSpiralScratch
}

const stardustPoseScratch = { x: 0, y: 0, alpha: 0, sizeMul: 1 }
// Full-timeline pose at timeline time τ (seconds). `elapsed` is the
// real (unmirrored) effect elapsed, used only for the twinkle phase.
const stardustPose = (params: StardustParams, index: number, tau: number, elapsed: number) => {
  const out = stardustPoseScratch
  const lt = tau - params.delay[index]
  const life = params.life[index]
  if (lt <= 0 || lt >= life) {
    out.x = 0
    out.y = 0
    out.alpha = 0
    out.sizeMul = 1
    return out
  }
  const dur = params.spiralDur[index]
  let x: number
  let y: number
  if (lt < dur) {
    const pose = stardustSpiralPose(params, index, lt)
    x = pose.x
    y = pose.y
  } else {
    // Burst: keep 52% of the spiral's tangential velocity (finite
    // difference of the closed form) and add the radial burst. J-Pet's
    // extra upward kick is deliberately absent (see header note).
    const end = stardustSpiralPose(params, index, dur)
    const bx = end.x
    const by = end.y
    const bang = end.ang
    const prev = stardustSpiralPose(params, index, Math.max(0, dur - 0.03))
    const vx = ((bx - prev.x) / 0.03) * 0.52 + Math.cos(bang) * params.burst[index]
    const vy = ((by - prev.y) / 0.03) * 0.52 + Math.sin(bang) * params.burst[index]
    const s = lt - dur
    x = bx + (vx * (1 - Math.exp(-0.3 * s))) / 0.3
    y = by + (vy * (1 - Math.exp(-0.1 * s))) / 0.1
  }
  const k = lt / life
  const fadeIn = Math.min(1, lt / 0.05)
  const fadeOut = k < 0.62 ? 1 : 1 - (k - 0.62) / 0.38
  out.x = x
  out.y = y
  out.alpha = fadeIn * fadeOut * (0.72 + 0.28 * Math.sin(elapsed * 7 + params.phase[index] * 3))
  out.sizeMul = 1 - k * 0.3
  return out
}

// J-Pet's mote sprite: white-hot core melting into the mote colour and
// out to transparency. The hue rides the vertex colour; the fragment
// shader re-whitens the core so a single white ramp serves every mote.
const createStardustSpriteTexture = () => {
  const canvas = document.createElement('canvas')
  canvas.width = 64
  canvas.height = 64
  const ctx = canvas.getContext('2d')
  if (!ctx) return new THREE.CanvasTexture(canvas)
  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32)
  gradient.addColorStop(0, 'rgba(255,255,255,1)')
  gradient.addColorStop(0.22, 'rgba(255,255,255,0.9)')
  gradient.addColorStop(0.55, 'rgba(255,255,255,0.28)')
  gradient.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, 64, 64)
  return new THREE.CanvasTexture(canvas)
}

type StardustSystem = {
  group: THREE.Group
  points: THREE.Points
  trails: THREE.LineSegments
  bloom: THREE.Sprite
  texture: THREE.Texture
  params: StardustParams
  positions: Float32Array
  colors: Float32Array
  alphas: Float32Array
  sizeMuls: Float32Array
  trailPositions: Float32Array
  trailColors: Float32Array
}

const createStardustTransition = (): StardustSystem => {
  const texture = createStardustSpriteTexture()
  const params = buildStardustParams()
  const positions = new Float32Array(STARDUST_COUNT * 3)
  const colors = new Float32Array(STARDUST_COUNT * 3)
  const alphas = new Float32Array(STARDUST_COUNT)
  const sizeMuls = new Float32Array(STARDUST_COUNT).fill(1)
  const sizes = new Float32Array(STARDUST_COUNT)
  for (let index = 0; index < STARDUST_COUNT; index += 1) sizes[index] = params.sizeSeed[index]

  const pointsGeometry = new THREE.BufferGeometry()
  pointsGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  pointsGeometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3))
  pointsGeometry.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1))
  pointsGeometry.setAttribute('aSizeMul', new THREE.BufferAttribute(sizeMuls, 1))
  pointsGeometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1))
  const pointsMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: texture },
      uProjFactor: { value: 600 },
      uSizeFactor: { value: 1 },
    },
    vertexShader: `
      attribute vec3 aColor;
      attribute float aAlpha;
      attribute float aSizeMul;
      attribute float aSize;
      uniform float uProjFactor;
      uniform float uSizeFactor;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        vColor = aColor;
        vAlpha = aAlpha;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = aSize * aSizeMul * uSizeFactor / max(0.1, -mv.z);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        vec4 tex = texture2D(uMap, gl_PointCoord);
        float d = length(gl_PointCoord - 0.5) * 2.0;
        vec3 col = mix(vec3(1.0), vColor, smoothstep(0.1, 0.55, d));
        float a = tex.a * vAlpha;
        if (a < 0.004) discard;
        gl_FragColor = vec4(col, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
  })
  const points = new THREE.Points(pointsGeometry, pointsMaterial)
  points.frustumCulled = false
  points.renderOrder = 24

  const trailPositions = new Float32Array(STARDUST_COUNT * 2 * 3)
  const trailColors = new Float32Array(STARDUST_COUNT * 2 * 3)
  const trailsGeometry = new THREE.BufferGeometry()
  trailsGeometry.setAttribute('position', new THREE.BufferAttribute(trailPositions, 3))
  trailsGeometry.setAttribute('color', new THREE.BufferAttribute(trailColors, 3))
  const trails = new THREE.LineSegments(trailsGeometry, new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 1,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  }))
  trails.frustumCulled = false
  trails.renderOrder = 23

  const bloom = new THREE.Sprite(new THREE.SpriteMaterial({
    map: texture,
    color: 0xffe9a8,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  }))
  bloom.renderOrder = 22

  const group = new THREE.Group()
  group.add(bloom)
  group.add(trails)
  group.add(points)
  group.visible = false
  return {
    group, points, trails, bloom, texture, params,
    positions, colors, alphas, sizeMuls, trailPositions, trailColors,
  }
}

// Slight galactic inclination for the dust disc, applied in camera
// space so the bloom always reads as a tilted spiral galaxy.
const STARDUST_TILT_QUAT = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.45, 0, 0.18))
const stardustCenterScratch = new THREE.Vector3()
const stardustScaleScratch = new THREE.Vector3()
// Anchor camera for the transition halves that play while appMode is
// 'summon' (v1.2.3): rebuilt per frame from the universe snapshot, so
// the dust is framed exactly as the restored universe will frame it.
const stardustAnchorCamera = new THREE.PerspectiveCamera()
const stardustLookAtScratch = new THREE.Matrix4()
const STARDUST_UP = new THREE.Vector3(0, 1, 0)
const resultTargetWorldScratch = new THREE.Vector3()
const resultTargetProjectedScratch = new THREE.Vector3()
const lensBufferSizeScratch = new THREE.Vector2()

const disposeComet = (comet: THREE.Object3D) => {
  comet.traverse((child) => {
    if (child instanceof THREE.Line) {
      child.geometry.dispose()
      child.material.dispose()
    }
    if (child instanceof THREE.Sprite) {
      child.material.dispose()
    }
  })
}

const disposeObject = (object: THREE.Object3D) => {
  object.traverse((child) => {
    if (child instanceof THREE.Mesh || child instanceof THREE.Line) {
      child.geometry.dispose()
      const material = child.material
      if (Array.isArray(material)) material.forEach((item) => item.dispose())
      else material.dispose()
    }
    if (child instanceof THREE.Sprite) child.material.dispose()
  })
}

const getRelatedIds = (data: KnowledgeData, selectedId?: string) => {
  const related = new Set<string>()
  if (!selectedId) return related
  related.add(selectedId)
  data.links.forEach((link) => {
    if (link.source === selectedId) related.add(link.target)
    if (link.target === selectedId) related.add(link.source)
  })
  return related
}

export default function KnowledgeGraph3D({
  data,
  selectedId,
  hoveredId,
  focusId,
  controlResetKey = 0,
  gestureControl,
  gesturePointerBlocked = false,
  isGesturePointerOverUi,
  viewerNode,
  viewerResetKey = 0,
  onViewerLoadStateChange,
  onSelect,
  onHover,
  onClearSelection,
  immersive = false,
  nebulaTheme,
  appMode = 'universe',
  summonTransitionDirection,
  summonStage = 'setup',
  summonStars = [],
  selectedSummonStarId,
  armedSummonStarId,
  holdingSummonStarId,
  summonBlackHoleOcclusions = [],
  resultReturnStarId,
  summonedResult,
  hands = [],
  onSummonStarSelect,
  onSummonStarClearSelection,
  onSummonStarArm,
  onSummonStarHoldChange,
  onSummonStarTrigger,
  onSummonResultTargetChange,
  onSummonBlackHoleOriginChange,
  summonTouchDrainRef,
  onSelectionJourney,
}: Props) {
  const mountRef = useRef<HTMLDivElement>(null)
  const sceneRef = useRef<THREE.Scene | null>(null)
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null)
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null)
  const imageViewerRef = useRef<ImageContentViewer3D | null>(null)
  const nodeMeshesRef = useRef<Map<string, THREE.Mesh>>(new Map())
  // Cached array view of nodeMeshesRef for raycast hit tests, refreshed
  // by the node build effect - spreading the map on every pointermove
  // allocated a fresh array per event.
  const nodeMeshArrayRef = useRef<THREE.Mesh[]>([])
  const summonMeshesRef = useRef<Map<string, THREE.Mesh>>(new Map())
  const resolvedSummonMeshesRef = useRef<Map<string, THREE.Mesh>>(new Map())
  const summonEffectsRef = useRef<THREE.Object3D[]>([])
  const summonGroupRef = useRef<THREE.Group | null>(null)
  const summonBlackHoleCoreRef = useRef<THREE.Mesh[]>([])
  const summonBlackHoleDistortionRef = useRef<THREE.Mesh[]>([])
  const summonBlackHoleFlowRef = useRef<THREE.Group[]>([])
  const summonBlackHoleBackAccretionRef = useRef<THREE.Group[]>([])
  const summonBlackHoleFrontAccretionRef = useRef<THREE.Group[]>([])
  const summonBlackHoleParticlesRef = useRef<THREE.Points | null>(null)
  const summonBlackHolePhotonRingRef = useRef<THREE.Mesh[]>([])
  const summonBlackHoleStateRef = useRef<Array<{ intensity: number; bornAt: number }>>([])
  const lastSummonResultTargetRef = useRef<{ x: number; y: number } | undefined>(undefined)
  const linkObjectsRef = useRef<THREE.Object3D[]>([])
  // Item A (v1.2.1): per-node cache of built selection sets. A set is
  // deterministic for a given data/layout, so it is built at most once
  // and afterwards only attached/detached — selection changes no
  // longer pay geometry/material construction on the click path. The
  // structure effect disposes the whole cache when data/layout change.
  const selectionCacheRef = useRef(new Map<string, { links: THREE.Object3D[]; effects: THREE.Object3D[]; halos: THREE.Object3D[] }>())
  const starfieldsRef = useRef<THREE.Points[]>([])
  const nebulaRef = useRef<THREE.Sprite[]>([])
  const atmosphereNebulaRef = useRef<THREE.Sprite[]>([])
  const backgroundFlaresRef = useRef<THREE.Sprite[]>([])
  const stardustRef = useRef<StardustSystem | null>(null)
  const stardustTransitionRef = useRef({ active: false, startedAt: 0, direction: 1, blurApplied: false })
  const summonTransitionDirectionRef = useRef<'enter' | 'exit' | undefined>(undefined)
  // Stardust colour pool (J-Pet weighting): solar golds anchor the
  // palette, two of seven slots ride the ACTIVE nebula theme (preset or
  // the user's custom star-sea colours), white and pale gold carry the
  // highlights. Nebula picks are vivid-lifted — deep-space theme tones
  // are authored dim, and the dust must read as saturated jewel light,
  // never pastel (the dormant stardust recipe stays dormant). Rebuilt
  // at every transition start from nebulaThemeRef, so a settings
  // change is picked up by the very next transition.
  const assignStardustColors = (system: StardustSystem) => {
    const theme = nebulaThemeRef.current
    const lift = (hex: number) => {
      const color = new THREE.Color(hex)
      const hsl = { h: 0, s: 0, l: 0 }
      color.getHSL(hsl)
      color.setHSL(hsl.h, Math.max(hsl.s, 0.72), THREE.MathUtils.clamp(hsl.l, 0.58, 0.74))
      return color
    }
    const nebulaA = lift(theme.nebulaColors[3] ?? theme.nebulaColors[0] ?? 0x516f96)
    const nebulaB = lift(theme.flareColors[0] ?? theme.nebulaColors[1] ?? 0xdcecff)
    const pool: THREE.Color[] = [
      new THREE.Color(0xffc93c),
      nebulaA,
      nebulaB,
      new THREE.Color(0xffffff),
      new THREE.Color(0xffe9a8),
      nebulaA,
      new THREE.Color(0xffffff),
    ]
    const { colors, params } = system
    for (let index = 0; index < STARDUST_COUNT; index += 1) {
      const color = pool[params.colorSlot[index]]
      colors[index * 3] = color.r
      colors[index * 3 + 1] = color.g
      colors[index * 3 + 2] = color.b
    }
    system.points.geometry.getAttribute('aColor').needsUpdate = true
  }
  const selectedEffectsRef = useRef<THREE.Object3D[]>([])
  const contentMarkersRef = useRef<THREE.Object3D[]>([])
  const coreEffectsRef = useRef<THREE.Object3D[]>([])
  // Stardust halo layer: material instances register per scene so the
  // render loop can push the shared time / density uniforms; geometries
  // register for explicit disposal on rebuild (disposeObject ignores
  // THREE.Points). The governor owns the density tier state.
  const graphDustMaterialsRef = useRef<THREE.ShaderMaterial[]>([])
  const summonDustMaterialsRef = useRef<THREE.ShaderMaterial[]>([])
  const graphDustGeometriesRef = useRef<THREE.BufferGeometry[]>([])
  const summonDustGeometriesRef = useRef<THREE.BufferGeometry[]>([])
  const dustGovernorRef = useRef({ tier: 1, density: DUST_TIER_DENSITY[1], emaMs: 16, lastEval: 0, goodStreak: 0, forcedTier: -1 })
  // Pixel-ratio governor (v1.2.0, classroom-touchscreen round): the
  // renderer starts at min(devicePixelRatio, 1.6) exactly as before.
  // If the frame-time EMA stays slow across two consecutive ~1.5s
  // evaluations, the ratio steps down toward a floor of 1.0 — the
  // established adaptive-resolution pattern from the sister teaching
  // tools. It NEVER steps back up mid-session, and it changes only
  // the rasterisation resolution: scene content, effects, textures
  // and colours are untouched.
  const pixelRatioGovernorRef = useRef({ emaMs: 16, lastEval: 0, badStreak: 0, ratio: 1, evals: 0 })
  const labelSpritesRef = useRef<THREE.Sprite[]>([])
  const relatedHalosRef = useRef<THREE.Object3D[]>([])
  const dwellFeedbackRef = useRef<THREE.Mesh | null>(null)
  const selectBurstRef = useRef<THREE.Object3D[]>([])
  const dwellRef = useRef<{ nodeId?: string; since: number; triggeredAt: number; armed: boolean }>({ since: 0, triggeredAt: 0, armed: true })
  const raycasterRef = useRef(new THREE.Raycaster())
  const pointerRef = useRef(new THREE.Vector2(10, 10))
  const dragRef = useRef({
    active: false,
    dragging: false,
    pendingTap: false,
    pointerType: '',
    pointerDownTime: 0,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    rotX: 0,
    rotY: 0,
  })
  const mousePanRef = useRef({
    active: false,
    consumed: false,
    lastX: 0,
    lastY: 0,
  })
  const pointerSummonHoldRef = useRef({
    active: false,
    pointerId: -1,
    summonId: undefined as string | undefined,
    startedAt: 0,
    startX: 0,
    startY: 0,
    timeout: undefined as number | undefined,
  })
  const suppressContextMenuRef = useRef(false)
  const lastTapRef = useRef({
    time: 0,
    x: 0,
    y: 0,
    pointerType: '',
    blank: false,
    nodeId: undefined as string | undefined,
  })
  const touchRef = useRef({
    mode: 'none' as 'none' | 'rotate' | 'gesturePending' | 'pinchZoom' | 'twoFingerPan',
    startDistance: 0,
    startZoom: DEFAULT_CAMERA_POSITION.z,
    startMidpoint: new THREE.Vector2(),
    lastMidpoint: new THREE.Vector2(),
    startTarget: new THREE.Vector3(),
    startCameraPosition: new THREE.Vector3(),
    startViewerScale: 1,
  })
  const groupRef = useRef<THREE.Group | null>(null)
  const cameraTargetRef = useRef(new THREE.Vector3(0, 0, 0))
  const viewResetRef = useRef<CameraTransition | null>(null)
  const focusTransitionRef = useRef<CameraTransition | null>(null)
  const summonMotionBlurRef = useRef({
    current: 0,
    initialized: false,
    cameraPosition: new THREE.Vector3(),
    cameraTarget: new THREE.Vector3(),
    groupRotation: new THREE.Euler(),
  })
  const universeFocusMotionBlurRef = useRef({
    current: 0,
    initialized: false,
    cameraPosition: new THREE.Vector3(),
    cameraTarget: new THREE.Vector3(),
  })
  const initialViewRef = useRef<InitialView | null>(null)
  const universeSnapshotRef = useRef<UniverseSnapshot | null>(null)
  const backgroundResetRef = useRef<BackgroundResetAnimation | null>(null)
  const backgroundTimeOriginRef = useRef(0)
  const gesturePointerBlockedRef = useRef(gesturePointerBlocked)
  const isGesturePointerOverUiRef = useRef<Props['isGesturePointerOverUi']>(undefined)
  const selectedIdRef = useRef<string | undefined>(selectedId)
  const hoveredIdRef = useRef<string | undefined>(hoveredId)
  const focusIdRef = useRef<string | undefined>(focusId)
  const gestureControlRef = useRef<Props['gestureControl']>(undefined)
  const onViewerLoadStateChangeRef = useRef(onViewerLoadStateChange)
  const immersiveRef = useRef(immersive)
  const appModeRef = useRef(appMode)
  const summonStageRef = useRef(summonStage)
  const selectedSummonStarIdRef = useRef<string | undefined>(selectedSummonStarId)
  // The star the camera is still parked on after its selection ended
  // (a draw resolving it, a deselect, a blank-tap clear): the focus
  // flight parked the camera on it and nothing flew it home, so a
  // zoom-out from here should take the same blurred flight back to
  // the field as a zoom-out from a live selection - not the plain
  // z-dolly the unselected field gets, which reads as a cut.
  const summonParkedStarIdRef = useRef<string | undefined>(undefined)
  const selectedSummonRippleIdRef = useRef<string | undefined>(undefined)
  const armedSummonStarIdRef = useRef<string | undefined>(armedSummonStarId)
  const holdingSummonStarIdRef = useRef<string | undefined>(holdingSummonStarId)
  const summonBlackHoleOcclusionsRef = useRef(summonBlackHoleOcclusions)
  // Per-frame effective occlusion list: the gesture (fist) holes from
  // props when present, otherwise the touch/mouse hole the scene itself
  // summons for a pointer charge. Consumers that need "the hole" (the
  // tidal stretch) read this instead of the raw props mirror.
  const activeBlackHoleOcclusionsRef = useRef<Array<{ point: { x: number; y: number }; scale: number; grip?: number }>>([])
  const resultReturnStarIdRef = useRef<string | undefined>(resultReturnStarId)
  const handsRef = useRef<TrackedHand[]>(hands)
  const summonCallbacksRef = useRef({ onSummonStarSelect, onSummonStarClearSelection, onSummonStarArm, onSummonStarHoldChange, onSummonStarTrigger, onSummonResultTargetChange, onSummonBlackHoleOriginChange })
  const summonTouchDrainSinkRef = useRef<{ current: SummonTouchDrain | undefined } | undefined>(undefined)
  const summonArmLockRef = useRef({ armedAt: 0, triggeredAt: 0, holdStartedAt: 0, holdingId: undefined as string | undefined })
  const nebulaThemeRef = useRef(nebulaTheme)
  const cometsRef = useRef<THREE.Object3D[]>([])
  const nextCometAtRef = useRef(0)
  const layout = useMemo(() => createKnowledgeLayout(data.nodes).positions, [data.nodes])
  const softDiscTexture = useMemo(() => createSoftDiscTexture(), [])
  const selectedCoronaTexture = useMemo(() => createSelectedCoronaTexture(), [])
  const selectedStarburstTexture = useMemo(() => createSelectedStarburstTexture(), [])
  const starFlareTexture = useMemo(() => createStarFlareTexture(), [])
  // Theme presets retint the summon palettes as well (body layer):
  // under the stardust recipe the six jewel palettes are rebuilt as
  // luminous pastels BEFORE any texture or material derives from
  // them, so surfaces, state colours, rim light and dust all follow
  // the same single retint. Identity for the default preset.
  const themedSummonPalettes = useMemo(
    () => summonStarPalettes.map((palette) => applyThemeToPalette(palette, getActiveCelestialTheme())),
    [],
  )
  const summonCelestialTextures = useMemo(
    () => themedSummonPalettes.map((palette, index) => createSummonCelestialTexture(palette, 0.137 + index * 0.149)),
    [themedSummonPalettes],
  )
  const gasGiantRingTexture = useMemo(() => createGasGiantRingTexture(), [])
  const summonDustRingTexture = useMemo(() => createSummonDustRingTexture(), [])
  // Node body surfaces are generated once per node id and cached across
  // rebuilds (the node effect rebuilds on every selection change, and
  // re-painting 28-100 canvases per click would jank). Cost per node is
  // bounded: two 512x256 canvases.
  const nodeSurfaceCacheRef = useRef(new Map<string, { map: THREE.Texture; bumpMap: THREE.Texture; roughnessMap: THREE.Texture }>())
  const getNodeCelestialSurface = (node: KnowledgeNode, kind: CelestialKind) => {
    // Theme presets (celestialThemes.ts) retint ONLY this palette -
    // the body layer. The cache key carries the theme id so a reskin
    // never serves another preset's surfaces.
    const theme = getActiveCelestialTheme()
    const key = `${theme.id}:${node.id}:${node.type}`
    const cached = nodeSurfaceCacheRef.current.get(key)
    if (cached) return cached
    const rawPalette = kind === 'void'
      ? deriveVoidPalette(node)
      : jitterNodePalette(deriveNodeCelestialPalette(typeColors[node.type] ?? typeColors.topic, kind === 'moon' ? 0.78 : 0), node.id)
    const palette: CelestialPalette = applyThemeToPalette(rawPalette, theme)
    const surface = createCelestialSurface(kind, palette, seedFromString(node.id), 512, 256, false, seedFromString(node.id))
    nodeSurfaceCacheRef.current.set(key, surface)
    return surface
  }

  const setSelectedSummonFocusDistance = (camera: THREE.PerspectiveCamera, requestedDistance: number) => {
    const target = cameraTargetRef.current
    const currentDistance = camera.position.distanceTo(target)
    if (currentDistance <= SUMMON_SELECTED_FOCUS_MIN_DISTANCE + SUMMON_SELECTED_FOCUS_DISTANCE_EPSILON) return false

    const nextDistance = Math.max(SUMMON_SELECTED_FOCUS_MIN_DISTANCE, requestedDistance)
    if (nextDistance >= currentDistance) return false

    const direction = camera.position.clone().sub(target)
    if (direction.lengthSq() < 0.000001) direction.set(0, 0, 1)
    direction.normalize()
    camera.position.copy(target).addScaledVector(direction, nextDistance)
    return true
  }

  const moveSelectedSummonFocusCloser = (camera: THREE.PerspectiveCamera, distanceStep: number) => {
    if (distanceStep <= 0) return false
    return setSelectedSummonFocusDistance(camera, camera.position.distanceTo(cameraTargetRef.current) - distanceStep)
  }

  const setFocusedUniverseDistance = (camera: THREE.PerspectiveCamera, requestedDistance: number) => {
    const target = cameraTargetRef.current
    const currentDistance = camera.position.distanceTo(target)
    if (currentDistance <= UNIVERSE_FOCUSED_MIN_DISTANCE + UNIVERSE_FOCUSED_DISTANCE_EPSILON) return false

    const nextDistance = Math.max(UNIVERSE_FOCUSED_MIN_DISTANCE, requestedDistance)
    if (nextDistance >= currentDistance) return false

    const direction = camera.position.clone().sub(target)
    if (direction.lengthSq() < 0.000001) direction.set(0, 0, 1)
    direction.normalize()
    camera.position.copy(target).addScaledVector(direction, nextDistance)
    return true
  }

  const moveFocusedUniverseCloser = (camera: THREE.PerspectiveCamera, distanceStep: number) => {
    if (distanceStep <= 0) return false
    return setFocusedUniverseDistance(camera, camera.position.distanceTo(cameraTargetRef.current) - distanceStep)
  }

  useEffect(() => {
    selectedIdRef.current = selectedId
  }, [selectedId])

  const onSelectionJourneyRef = useRef(onSelectionJourney)
  useEffect(() => {
    onSelectionJourneyRef.current = onSelectionJourney
  }, [onSelectionJourney])

  const journeySelectionRef = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    const previous = journeySelectionRef.current
    journeySelectionRef.current = selectedId
    if (!selectedId || selectedId === previous) return
    const camera = cameraRef.current
    const renderer = rendererRef.current
    const mesh = nodeMeshesRef.current.get(selectedId)
    if (!camera || !renderer || !mesh) return
    mesh.updateWorldMatrix(true, false)
    const world = new THREE.Vector3()
    mesh.getWorldPosition(world)
    const projected = world.project(camera)
    if (projected.z < -1 || projected.z > 1) return
    const canvasRect = renderer.domElement.getBoundingClientRect()
    const x = canvasRect.left + (projected.x * 0.5 + 0.5) * canvasRect.width
    const y = canvasRect.top + (-projected.y * 0.5 + 0.5) * canvasRect.height
    const node = mesh.userData.node as KnowledgeNode | undefined
    const colorHex = getNodeColor(node)
    onSelectionJourneyRef.current?.({
      nodeId: selectedId,
      color: `#${colorHex.toString(16).padStart(6, '0')}`,
      point: { x, y },
    })
  }, [selectedId])

  useEffect(() => {
    hoveredIdRef.current = hoveredId
  }, [hoveredId])

  useEffect(() => {
    focusIdRef.current = focusId
  }, [focusId])

  useEffect(() => {
    if (!selectedSummonStarId) selectedSummonRippleIdRef.current = undefined
  }, [selectedSummonStarId])

  useEffect(() => {
    gestureControlRef.current = gestureControl
  }, [gestureControl])

  useEffect(() => {
    onViewerLoadStateChangeRef.current = onViewerLoadStateChange
  }, [onViewerLoadStateChange])

  useEffect(() => {
    nebulaThemeRef.current = nebulaTheme
    nebulaRef.current.forEach((sprite, index) => {
      const color = nebulaTheme.nebulaColors[index % nebulaTheme.nebulaColors.length]
      sprite.material.color.setHex(color).multiplyScalar(nebulaTheme.brightness)
      sprite.userData.themeOpacity = nebulaTheme.opacity
    })
    backgroundFlaresRef.current.forEach((sprite, index) => {
      const color = index % 5 === 0 ? nebulaTheme.flareColors[0] : nebulaTheme.flareColors[1]
      sprite.material.color.setHex(color).multiplyScalar(nebulaTheme.brightness)
      sprite.userData.themeOpacity = nebulaTheme.opacity
    })
    atmosphereNebulaRef.current.forEach((sprite, index) => {
      const color = nebulaTheme.atmosphereColors[index % nebulaTheme.atmosphereColors.length]
      sprite.material.color.setHex(color).multiplyScalar(nebulaTheme.brightness)
      sprite.userData.themeOpacity = nebulaTheme.opacity * nebulaTheme.atmosphereOpacity
    })
  }, [nebulaTheme])

  useEffect(() => {
    gesturePointerBlockedRef.current = gesturePointerBlocked
  }, [gesturePointerBlocked])

  useEffect(() => {
    isGesturePointerOverUiRef.current = isGesturePointerOverUi
  }, [isGesturePointerOverUi])

  useEffect(() => {
    immersiveRef.current = immersive
    if (immersive) {
      nextCometAtRef.current = performance.now() * 0.001 + 1.4 + Math.random() * 3
    } else {
      nextCometAtRef.current = 0
    }
  }, [immersive])

  const restoreUniverseSnapshot = () => {
    const snapshot = universeSnapshotRef.current
    const camera = cameraRef.current
    const group = groupRef.current
    if (!snapshot || !camera || !group) return
    focusTransitionRef.current = null
    viewResetRef.current = null
    backgroundResetRef.current = null
    clearFocusMotionBlur(mountRef.current)
    camera.position.copy(snapshot.cameraPosition)
    cameraTargetRef.current.copy(snapshot.cameraTarget)
    group.rotation.copy(snapshot.groupRotation)
    starfieldsRef.current.forEach((field, index) => {
      field.rotation.y = snapshot.starfieldRotationY[index] ?? field.rotation.y
    })
    nebulaRef.current.forEach((sprite, index) => {
      sprite.position.copy(snapshot.nebulaPositions[index] ?? sprite.position)
      sprite.material.rotation = snapshot.nebulaMaterialRotations[index] ?? sprite.material.rotation
    })
    atmosphereNebulaRef.current.forEach((sprite, index) => {
      sprite.position.copy(snapshot.atmospherePositions[index] ?? sprite.position)
      sprite.material.rotation = snapshot.atmosphereMaterialRotations[index] ?? sprite.material.rotation
    })
    backgroundFlaresRef.current.forEach((sprite, index) => {
      sprite.material.rotation = snapshot.flareMaterialRotations[index] ?? sprite.material.rotation
      sprite.scale.copy(snapshot.flareScales[index] ?? sprite.scale)
    })
  }

  useLayoutEffect(() => {
    const previousMode = appModeRef.current
    const previousTransitionDirection = summonTransitionDirectionRef.current
    summonTransitionDirectionRef.current = summonTransitionDirection
    // v1.2.1: the universe snapshot is captured when the ENTRY ride
    // starts (direction flips on, mode still 'universe') — the focus
    // flight is still ahead of the camera at that point, exactly as
    // when this ran on the old 'transition-to-summon' mode change —
    // and restored when the mode flips back to 'universe' at the
    // exit ride's covered switch point.
    if (summonTransitionDirection === 'enter' && previousTransitionDirection === undefined) {
      const camera = cameraRef.current
      const group = groupRef.current
      if (camera && group) {
        universeSnapshotRef.current = {
          cameraPosition: camera.position.clone(),
          cameraTarget: cameraTargetRef.current.clone(),
          groupRotation: group.rotation.clone(),
          starfieldRotationY: starfieldsRef.current.map((field) => field.rotation.y),
          nebulaPositions: nebulaRef.current.map((sprite) => sprite.position.clone()),
          nebulaMaterialRotations: nebulaRef.current.map((sprite) => sprite.material.rotation),
          atmospherePositions: atmosphereNebulaRef.current.map((sprite) => sprite.position.clone()),
          atmosphereMaterialRotations: atmosphereNebulaRef.current.map((sprite) => sprite.material.rotation),
          flareMaterialRotations: backgroundFlaresRef.current.map((sprite) => sprite.material.rotation),
          flareScales: backgroundFlaresRef.current.map((sprite) => sprite.scale.clone()),
        }
      }
    } else if (appMode === 'universe' && previousMode === 'summon') {
      restoreUniverseSnapshot()
    }
    appModeRef.current = appMode
    summonStageRef.current = summonStage
    const previousSelectedSummonStarId = selectedSummonStarIdRef.current
    selectedSummonStarIdRef.current = selectedSummonStarId
    if (appMode !== 'summon' || summonStage !== 'drawing') {
      summonParkedStarIdRef.current = undefined
    } else if (selectedSummonStarId) {
      summonParkedStarIdRef.current = undefined
    } else if (previousSelectedSummonStarId && !summonTransitionDirection) {
      // Not while the exit ride is starting: exitSummon clears the
      // selection as the ride begins, and the star must not park
      // itself for the ride out (it never did when the mode flipped
      // away in the same commit).
      summonParkedStarIdRef.current = previousSelectedSummonStarId
    }
    armedSummonStarIdRef.current = armedSummonStarId
    holdingSummonStarIdRef.current = holdingSummonStarId
    summonBlackHoleOcclusionsRef.current = summonBlackHoleOcclusions
    resultReturnStarIdRef.current = resultReturnStarId
    handsRef.current = hands
    summonCallbacksRef.current = { onSummonStarSelect, onSummonStarClearSelection, onSummonStarArm, onSummonStarHoldChange, onSummonStarTrigger, onSummonResultTargetChange, onSummonBlackHoleOriginChange }
    summonTouchDrainSinkRef.current = summonTouchDrainRef
  }, [appMode, summonStage, selectedSummonStarId, armedSummonStarId, holdingSummonStarId, summonBlackHoleOcclusions, resultReturnStarId, hands, onSummonStarSelect, onSummonStarClearSelection, onSummonStarArm, onSummonStarHoldChange, onSummonStarTrigger, onSummonResultTargetChange, onSummonBlackHoleOriginChange, summonTouchDrainRef])

  useEffect(() => {
    dragRef.current.active = false
    dragRef.current.dragging = false
    dragRef.current.pendingTap = false
    dragRef.current.pointerType = ''
    mousePanRef.current.active = false
    mousePanRef.current.consumed = false
    suppressContextMenuRef.current = false
    touchRef.current.mode = 'none'
    touchRef.current.startDistance = 0
    touchRef.current.lastMidpoint.set(0, 0)
    touchRef.current.startMidpoint.set(0, 0)
    dwellRef.current = { since: 0, triggeredAt: dwellRef.current.triggeredAt, armed: true }
    if (dwellFeedbackRef.current) dwellFeedbackRef.current.visible = false
    if (mountRef.current) mountRef.current.dataset.activeTouches = '0'
    onHover(undefined)
  }, [controlResetKey, onHover])

  useEffect(() => {
    const mount = mountRef.current
    if (!mount) return
    const scene = new THREE.Scene()
    scene.fog = new THREE.FogExp2(0x030713, 0.016)
    const camera = new THREE.PerspectiveCamera(55, mount.clientWidth / mount.clientHeight, 0.1, 500)
    camera.position.copy(DEFAULT_CAMERA_POSITION)
    scene.add(camera)
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })
    renderer.setClearColor(0x030713, 0)
    // Stardust overlay layer (v1.2.2): the summon-transition dust
    // lives in its own scene on a second, transparent canvas stacked
    // over the main one. The house motion-blur cover is a CSS filter
    // on the main canvas only (see styles.css), so the motes stay
    // sharp while the scene underneath blurs over the switch point —
    // Jimmy: the particles must not be covered by the blur. The
    // overlay camera mirrors the main camera every frame the dust is
    // active, and size/pixel-ratio stay in lockstep with the main
    // renderer (governor included) so the two layers stay registered.
    const stardustScene = new THREE.Scene()
    const stardustCamera = new THREE.PerspectiveCamera(55, 1, 0.1, 500)
    const stardustRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })
    stardustRenderer.setClearColor(0x000000, 0)
    stardustRenderer.domElement.classList.add('stardust-overlay-canvas')
    let stardustOverlayDirty = false
    const syncRendererSize = () => {
      const width = mount.clientWidth
      const height = mount.clientHeight
      if (width <= 0 || height <= 0) return

      camera.aspect = width / height
      camera.updateProjectionMatrix()
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.6))
      pixelRatioGovernorRef.current.ratio = Math.min(window.devicePixelRatio, 1.6)
      renderer.setSize(width, height, false)
      stardustRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.6))
      stardustRenderer.setSize(width, height, false)
      imageViewerRef.current?.resize()
    }
    mount.appendChild(renderer.domElement)
    mount.appendChild(stardustRenderer.domElement)
    syncRendererSize()
    // Lighting rebalance (material pass): with three r155+ physical
    // lights, a decay-2 point light at scene distance contributed
    // almost nothing, so bodies were lit by flat ambient + emissive
    // alone - the "printed sticker" look. The key light now has no
    // distance falloff (decay 0), so it behaves like a directional sun
    // from the upper right: bump relief and roughness variation finally
    // shade, and every sphere gets a real day/night terminator.
    // Ambient drops so the terminator keeps its contrast; the lost
    // base brightness is returned through higher emissive floors.
    scene.add(new THREE.AmbientLight(0x9fb8ff, 0.68))
    const light = new THREE.PointLight(0xcddcff, 1.85, 0, 0)
    light.position.set(8, 10, 18)
    scene.add(light)
    const pointScale = mount.clientWidth < 760 ? 1.35 : 1.08
    const deepDust = createStarfield({ count: 6200, radiusMin: 118, radiusMax: 285, size: 0.9 * pointScale, opacity: 0.58, drift: 0.000025, twinkle: 0.3, occasional: 0.045, banded: true, screenSized: true })
    const galaxyBand = createGalaxyBand({ count: 9200, width: 32, length: 178, depth: 150, size: 1.45 * pointScale, opacity: 0.9, drift: -0.000035 })
    const farStars = createStarfield({ count: 3400, radiusMin: 82, radiusMax: 215, size: 1.16 * pointScale, opacity: 0.72, drift: 0.00007, twinkle: 0.48, occasional: 0.12, banded: true, glow: true, screenSized: true })
    const visibleStars = createBrightStarfield({ count: 3200, radiusMin: 68, radiusMax: 190, size: 2.25 * pointScale, opacity: 0.88, drift: 0.000095 })
    const midStars = createStarfield({ count: 1700, radiusMin: 42, radiusMax: 122, size: 1.68 * pointScale, opacity: 0.76, drift: -0.00013, twinkle: 0.38, occasional: 0.1, banded: true, glow: true, screenSized: true })
    const brightStars = createBrightStarfield({ count: 560, radiusMin: 50, radiusMax: 168, size: 4.2 * pointScale, opacity: 0.95, drift: -0.000055, bright: true })
    const nearDust = createStarfield({ count: 520, radiusMin: 24, radiusMax: 68, size: 1.24 * pointScale, opacity: 0.32, drift: 0.0002, twinkle: 0.18, occasional: 0.035, glow: true, screenSized: true })
    starfieldsRef.current = [deepDust, galaxyBand, farStars, visibleStars, midStars, brightStars, nearDust]
    starfieldsRef.current.forEach((field) => {
      field.userData.initialRotationY = field.rotation.y
      field.userData.baseSize = (field.material as THREE.PointsMaterial).size
      field.renderOrder = 0
      scene.add(field)
    })
    // Summon transition stardust: built once at scene init (geometry,
    // sprite texture, seeded params) so the first entry pays no build
    // cost — same prewarm discipline as the black-hole stack below.
    // The group belongs to the overlay scene (v1.2.2), not the main
    // scene, so the CSS motion-blur cover never reaches it.
    const stardust = createStardustTransition()
    stardustScene.add(stardust.group)
    stardustRef.current = stardust
    // One parked warm render (every mote alpha is 0, so the frame is
    // fully transparent): compiles the overlay programs and uploads
    // the buffers at init instead of on the first transition frame.
    stardust.group.visible = true
    stardustRenderer.render(stardustScene, camera)
    stardust.group.visible = false
    const nebulaLayer = [
      { color: 0x27456f, opacity: 0.215, position: [-30, 12, -72], scale: [60, 32, 1] },
      { color: 0x3b527d, opacity: 0.16, position: [34, -8, -84], scale: [54, 28, 1] },
      { color: 0x2f4068, opacity: 0.14, position: [-4, -24, -96], scale: [72, 36, 1] },
      { color: 0x496082, opacity: 0.12, position: [4, 28, -118], scale: [84, 40, 1] },
      { color: 0x516f96, opacity: 0.19, position: [-18, -2, -132], scale: [152, 32, 1] },
      { color: 0x345d87, opacity: 0.155, position: [22, 10, -150], scale: [168, 28, 1] },
      { color: 0x5a4f86, opacity: 0.09, position: [-44, -18, -156], scale: [64, 32, 1] },
      { color: 0x2d6d8d, opacity: 0.08, position: [48, 24, -172], scale: [76, 34, 1] },
    ].map((item, index) => {
      const theme = nebulaThemeRef.current
      const themeColor = theme.nebulaColors[index % theme.nebulaColors.length]
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
        map: softDiscTexture,
        color: new THREE.Color(themeColor).multiplyScalar(theme.brightness),
        opacity: item.opacity,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      }))
      sprite.position.set(item.position[0], item.position[1], item.position[2])
      sprite.scale.set(item.scale[0], item.scale[1], item.scale[2])
      sprite.userData = {
        baseOpacity: item.opacity,
        themeOpacity: theme.opacity,
        drift: index % 2 === 0 ? 0.00018 : -0.00014,
        phase: index * 1.8,
        initialPosition: sprite.position.clone(),
        initialMaterialRotation: sprite.material.rotation,
      }
      sprite.renderOrder = 0
      scene.add(sprite)
      return sprite
    })
    nebulaRef.current = nebulaLayer
    const atmosphereLayer = [
      { opacity: 0.09, position: [-12, 6, -104], scale: [178, 86, 1], drift: 0.00006, phase: 0.4 },
      { opacity: 0.073, position: [30, -14, -138], scale: [148, 72, 1], drift: -0.00005, phase: 2.2 },
      { opacity: 0.06, position: [-46, 18, -166], scale: [132, 64, 1], drift: 0.00004, phase: 4.1 },
    ].map((item, index) => {
      const theme = nebulaThemeRef.current
      const themeColor = theme.atmosphereColors[index % theme.atmosphereColors.length]
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
        map: softDiscTexture,
        color: new THREE.Color(themeColor).multiplyScalar(theme.brightness),
        opacity: item.opacity,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      }))
      sprite.position.set(item.position[0], item.position[1], item.position[2])
      sprite.scale.set(item.scale[0], item.scale[1], item.scale[2])
      sprite.userData = {
        baseOpacity: item.opacity,
        themeOpacity: theme.opacity * theme.atmosphereOpacity,
        drift: item.drift,
        phase: item.phase,
        initialPosition: sprite.position.clone(),
        initialMaterialRotation: sprite.material.rotation,
      }
      sprite.renderOrder = 0
      scene.add(sprite)
      return sprite
    })
    atmosphereNebulaRef.current = atmosphereLayer
    const distantFlares = Array.from({ length: mount.clientWidth < 760 ? 18 : 24 }, (_, index) => {
      const theme = nebulaThemeRef.current
      const flareColor = index % 5 === 0 ? theme.flareColors[0] : theme.flareColors[1]
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
        map: starFlareTexture,
        color: new THREE.Color(flareColor).multiplyScalar(theme.brightness),
        opacity: 0.16 + Math.random() * 0.16,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      }))
      const radius = 58 + Math.random() * 118
      const theta = Math.random() * Math.PI * 2
      const phi = Math.PI * (0.32 + Math.random() * 0.38)
      sprite.position.set(
        radius * Math.sin(phi) * Math.cos(theta),
        radius * Math.sin(phi) * Math.sin(theta),
        -70 - Math.random() * 142,
      )
      const scale = (1.2 + Math.random() * 1.5) * (mount.clientWidth < 760 ? 1.16 : 1)
      sprite.scale.setScalar(scale)
      sprite.userData = {
        baseScale: scale,
        baseOpacity: 0.12 + Math.random() * 0.16,
        opacityRange: 0.08 + Math.random() * 0.12,
        themeOpacity: theme.opacity,
        speed: 0.24 + Math.random() * 0.72,
        phase: Math.random() * Math.PI * 2,
        initialMaterialRotation: sprite.material.rotation,
        initialScale: sprite.scale.clone(),
      }
      sprite.renderOrder = 0
      scene.add(sprite)
      return sprite
    })
    backgroundFlaresRef.current = distantFlares
    const group = new THREE.Group()
    scene.add(group)
    const summonScene = new THREE.Scene()
    summonScene.fog = scene.fog
    const summonGroup = new THREE.Group()
    summonGroup.visible = false
    summonScene.add(new THREE.AmbientLight(0x9fb8ff, 0.68))
    const summonLight = new THREE.PointLight(0xcddcff, 1.8, 0, 0)
    summonLight.position.set(8, 10, 18)
    summonScene.add(summonLight)
    summonScene.add(summonGroup)
    const blackHoleBackScene = new THREE.Scene()
    const blackHoleScene = new THREE.Scene()
    const blackHoleForegroundScene = new THREE.Scene()
    const summonBlackHoleDistortionGroup = new THREE.Group()
    summonBlackHoleDistortionGroup.renderOrder = 8
    blackHoleBackScene.add(summonBlackHoleDistortionGroup)
    const summonBlackHoleBackAccretionGroup = new THREE.Group()
    summonBlackHoleBackAccretionGroup.renderOrder = 9
    blackHoleBackScene.add(summonBlackHoleBackAccretionGroup)
    const summonBlackHoleCoreGroup = new THREE.Group()
    summonBlackHoleCoreGroup.renderOrder = 10
    blackHoleScene.add(summonBlackHoleCoreGroup)
    const summonBlackHoleFlowGroup = new THREE.Group()
    summonBlackHoleFlowGroup.renderOrder = 11
    blackHoleForegroundScene.add(summonBlackHoleFlowGroup)
    const summonBlackHoleFrontAccretionGroup = new THREE.Group()
    summonBlackHoleFrontAccretionGroup.renderOrder = 12
    blackHoleForegroundScene.add(summonBlackHoleFrontAccretionGroup)
    // Real gravitational lensing: when a fist black hole is active the main
    // scene is rendered into a target and re-projected through a radial
    // deflection shader, so the starfield visibly bends around the shadow.
    const blackHoleLensTarget = new THREE.WebGLRenderTarget(2, 2)
    blackHoleLensTarget.samples = window.matchMedia('(hover: none) and (pointer: coarse)').matches ? 0 : 4
    const blackHoleLensScene = new THREE.Scene()
    const blackHoleLensCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
    const blackHoleLensMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tScene: { value: blackHoleLensTarget.texture },
        uHoles: { value: [new THREE.Vector4(0, 0, 0, 0), new THREE.Vector4(0, 0, 0, 0)] },
        uAspect: { value: 1 },
      },
      vertexShader: summonBlackHoleVertexShader,
      fragmentShader: `
        uniform sampler2D tScene;
        uniform vec4 uHoles[2];
        uniform float uAspect;
        varying vec2 vUv;
        void main() {
          vec2 sampleUv = vUv;
          float shadow = 0.0;
          float ringGlow = 0.0;
          for (int i = 0; i < 2; i++) {
            vec4 hole = uHoles[i];
            if (hole.z <= 0.0) continue;
            vec2 d = (vUv - hole.xy) * vec2(uAspect, 1.0);
            float r = length(d);
            float R = hole.z;
            float falloff = smoothstep(R * 4.4, R * 1.12, r);
            if (falloff > 0.001 && r > 0.00001) {
              float bend = hole.w * falloff * (R * R) / max(r, R * 0.6);
              float bendCap = R * 0.9;
              bend = bendCap * bend / (bendCap + bend);
              sampleUv -= (d / r) * bend / vec2(uAspect, 1.0);
            }
            shadow = max(shadow, 1.0 - smoothstep(R * 0.90, R * 1.01, r));
            ringGlow = max(ringGlow, exp(-pow((r - R * 1.05) / (R * 0.14), 2.0)) * 0.22 * hole.w);
          }
          vec4 tex = texture2D(tScene, clamp(sampleUv, vec2(0.001), vec2(0.999)));
          vec3 col = tex.rgb * (1.0 - shadow) + vec3(1.0, 0.82, 0.55) * ringGlow * tex.a;
          gl_FragColor = vec4(col, tex.a);
        }
      `,
      transparent: false,
      depthTest: false,
      depthWrite: false,
    })
    const blackHoleLensQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), blackHoleLensMaterial)
    blackHoleLensQuad.frustumCulled = false
    blackHoleLensScene.add(blackHoleLensQuad)
    const dwellFeedback = new THREE.Mesh(
      new THREE.RingGeometry(0.8, 0.92, 72),
      makeHaloMaterial(0xffdf8a, 0),
    )
    dwellFeedback.visible = false
    dwellFeedback.renderOrder = 30
    scene.add(dwellFeedback)
    dwellFeedbackRef.current = dwellFeedback
    sceneRef.current = scene
    cameraRef.current = camera
    rendererRef.current = renderer
    groupRef.current = group
    summonGroupRef.current = summonGroup
    initialViewRef.current = {
      position: camera.position.clone(),
      target: cameraTargetRef.current.clone(),
      rotation: group.rotation.clone(),
    }
    backgroundTimeOriginRef.current = performance.now() * 0.001

    const labelWorld = new THREE.Vector3()
    const labelAnchorWorld = new THREE.Vector3()
    const labelCamForward = new THREE.Vector3()
    const labelRay = new THREE.Vector3()
    const labelWorldScale = new THREE.Vector3()
    const tidalScratch = new THREE.Vector3()
    const touchDrainScratch = new THREE.Vector3()
    const tidalLocal = new THREE.Vector3()
    const tidalQuat = new THREE.Quaternion()
    const labelCameraDirection = new THREE.Vector3()
    const labelParentInverseQuaternion = new THREE.Quaternion()
    const summonLabelWorld = new THREE.Vector3()
    const summonLabelDirection = new THREE.Vector3()
    const summonLabelParentInverseQuaternion = new THREE.Quaternion()
    // Touch/mouse black hole (pointer-charge path). The gesture path
    // owns its holes through the summonBlackHoleOcclusions prop; this
    // is a parallel, scene-local hole summoned by a pointer charge:
    // the user controls the STAR (select -> charge -> release), and
    // the hole answers at a random direction / controlled distance
    // around it, grows with the charge exactly like fist grip grows
    // the gesture hole, then DRAINS the star in place on release -
    // the same tidal pull the fist path applies while holding, so
    // the star never leaves home - flickers shut, and the result
    // numeral bursts from the hole's mouth.
    const TOUCH_ABSORB_DRAIN_SECONDS = 0.5
    const TOUCH_ABSORB_COLLAPSE_SECONDS = 0.6
    const TOUCH_HOLE_END_GRACE_SECONDS = 0.3
    // The energy stream starts on pointer-down, not on release: the
    // charge builds it to this share of full power (grip-driven), and
    // the absorbing beat then continues from there to full - one
    // continuous power curve and flow clock, no restart at release.
    const TOUCH_CHARGE_FLOW_POWER = 0.55
    type TouchBlackHole = {
      summonId: string
      point: { x: number; y: number }
      scale: number
      phase: 'charging' | 'absorbing' | 'collapsing'
      phaseStartedAt: number
      endedAt?: number
      grip: number
      flowTime: number
      flowUpdatedAt: number
      powerAtRelease: number
    }
    let touchBlackHole: TouchBlackHole | undefined
    const pickTouchBlackHoleSpot = (starId: string) => {
      const clientWidth = Math.max(1, renderer.domElement.clientWidth)
      const clientHeight = Math.max(1, renderer.domElement.clientHeight)
      let starX = clientWidth / 2
      let starY = clientHeight / 2
      const mesh = summonMeshesRef.current.get(starId)
      if (mesh) {
        const world = mesh.getWorldPosition(new THREE.Vector3())
        const projected = world.project(camera)
        starX = (projected.x * 0.5 + 0.5) * clientWidth
        starY = (-projected.y * 0.5 + 0.5) * clientHeight
      }
      const portrait = clientHeight > clientWidth
      const scale = THREE.MathUtils.clamp(1.3 * Math.min(clientWidth / 1280, clientHeight / 800), 0.85, 1.6) * (portrait ? 1.35 : 1)
      // Keep the whole disk inside the viewport and clear of the UI:
      // the top bar above, the summon panel pill (bottom centre) and
      // the screen edges all stay outside the hole's rim.
      const coreRadiusPx = 82 * scale
      const safeMinX = Math.min(coreRadiusPx + 30, clientWidth * 0.5)
      const safeMaxX = Math.max(clientWidth - coreRadiusPx - 30, clientWidth * 0.5)
      const safeMinY = Math.min(coreRadiusPx + 46, clientHeight * 0.5)
      const safeMaxY = Math.max(clientHeight - coreRadiusPx - 128, clientHeight * 0.5)
      const distMin = coreRadiusPx + 84
      const distMax = distMin + 170
      let point: { x: number; y: number } | undefined
      for (let attempt = 0; attempt < 18 && !point; attempt += 1) {
        const angle = Math.random() * Math.PI * 2
        const dist = distMin + Math.random() * (distMax - distMin)
        const x = starX + Math.cos(angle) * dist
        const y = starY + Math.sin(angle) * dist * 0.82
        if (x >= safeMinX && x <= safeMaxX && y >= safeMinY && y <= safeMaxY) point = { x, y }
      }
      if (!point) {
        const angle = Math.random() * Math.PI * 2
        point = {
          x: THREE.MathUtils.clamp(starX + Math.cos(angle) * distMin, safeMinX, safeMaxX),
          y: THREE.MathUtils.clamp(starY + Math.sin(angle) * distMin * 0.82, safeMinY, safeMaxY),
        }
      }
      return { point, scale }
    }
    const isSummonStarResolved = (id: string) =>
      summonEffectsRef.current.some((object) => object.userData.id === id && object.userData.resolved === true)
    // Publishes the live energy-flow state so App can draw the star ->
    // hole stream (the gesture path's plasma stream) over the canvas:
    // sourced at the star's surface, funnelled into the hole. Runs
    // from the first charging frame - the press itself starts the
    // flow - and through the absorbing beat.
    const publishTouchFlow = (hole: TouchBlackHole, power: number, drain: number) => {
      const sink = summonTouchDrainSinkRef.current
      if (!sink) return
      // Before release the star lives in the summon map; on release it
      // resolves and its mesh moves to the resolved map - same
      // fallback the return-flight uses.
      const mesh = resolvedSummonMeshesRef.current.get(hole.summonId) ?? summonMeshesRef.current.get(hole.summonId)
      if (!mesh) return
      const projected = mesh.getWorldPosition(touchDrainScratch).project(camera)
      sink.current = {
        starPoint: {
          x: (projected.x * 0.5 + 0.5) * renderer.domElement.clientWidth,
          y: (-projected.y * 0.5 + 0.5) * renderer.domElement.clientHeight,
        },
        holePoint: hole.point,
        drain,
        power,
        flowTime: hole.flowTime,
      }
    }
    const advanceTouchFlow = (hole: TouchBlackHole, time: number, rate: number) => {
      const dt = THREE.MathUtils.clamp(time - hole.flowUpdatedAt, 0, 0.1)
      hole.flowUpdatedAt = time
      hole.flowTime += dt * rate
    }
    // Advances the touch hole and returns this frame's occlusion for
    // it (undefined once the hole has fully collapsed shut).
    const updateTouchBlackHole = (time: number) => {
      const pointerHold = pointerSummonHoldRef.current
      const gestureBusy = summonBlackHoleOcclusionsRef.current.length > 0 || !!summonArmLockRef.current.holdingId
      if (!touchBlackHole && pointerHold.active && pointerHold.summonId && !gestureBusy
        && appModeRef.current === 'summon' && summonStageRef.current === 'drawing') {
        const picked = pickTouchBlackHoleSpot(pointerHold.summonId)
        touchBlackHole = {
          summonId: pointerHold.summonId,
          point: picked.point,
          scale: picked.scale,
          phase: 'charging',
          phaseStartedAt: time,
          grip: 0,
          flowTime: 0,
          flowUpdatedAt: time,
          powerAtRelease: 0,
        }
        summonCallbacksRef.current.onSummonBlackHoleOriginChange?.({ ...picked.point })
      }
      const hole = touchBlackHole
      if (!hole) {
        const sink = summonTouchDrainSinkRef.current
        if (sink && sink.current) sink.current = undefined
        return undefined
      }
      if (hole.phase === 'charging') {
        const stillHolding = pointerHold.active && pointerHold.summonId === hole.summonId
        if (stillHolding) {
          hole.endedAt = undefined
          hole.grip = THREE.MathUtils.clamp((time - pointerHold.startedAt) / (SUMMON_CHARGE_VISUAL_MS / 1000), 0, 1)
          // Energy starts flowing the moment the pointer goes down:
          // the stream clock runs and its power ramps with the grip,
          // exactly the fist path's hold-driven stream.
          advanceTouchFlow(hole, time, 1.1 + hole.grip * 1.4)
          publishTouchFlow(hole, hole.grip * TOUCH_CHARGE_FLOW_POWER, 0)
        } else {
          // The pointer went up: either the draw triggered (the star
          // flips to resolved a React beat later - wait a grace beat
          // for it) or the charge was cancelled, in which case the
          // hole just goes away like an un-clenching fist.
          if (hole.endedAt === undefined) hole.endedAt = time
          if (isSummonStarResolved(hole.summonId)) {
            hole.phase = 'absorbing'
            hole.phaseStartedAt = time
            hole.flowUpdatedAt = time
            hole.powerAtRelease = hole.grip * TOUCH_CHARGE_FLOW_POWER
          } else if (time - hole.endedAt > TOUCH_HOLE_END_GRACE_SECONDS) {
            summonCallbacksRef.current.onSummonBlackHoleOriginChange?.(undefined)
            const sink = summonTouchDrainSinkRef.current
            if (sink) sink.current = undefined
            touchBlackHole = undefined
            return undefined
          }
        }
      }
      if (hole.phase === 'absorbing') {
        const drain = THREE.MathUtils.clamp((time - hole.phaseStartedAt) / TOUCH_ABSORB_DRAIN_SECONDS, 0, 1)
        if (drain >= 1) {
          const sink = summonTouchDrainSinkRef.current
          if (sink) sink.current = undefined
          hole.phase = 'collapsing'
          hole.phaseStartedAt = time
        } else {
          // The stream continues seamlessly from the charge: same
          // clock (now at the absorbing rate that maps the old
          // drain * 1.5 sweep), power continuing from the release
          // value up to full as the drain completes.
          advanceTouchFlow(hole, time, 3)
          publishTouchFlow(hole, hole.powerAtRelease + (1 - hole.powerAtRelease) * drain, drain)
          return { point: hole.point, scale: hole.scale * (1 + drain * 0.12), grip: hole.grip }
        }
      }
      if (hole.phase === 'collapsing') {
        const collapse = THREE.MathUtils.clamp((time - hole.phaseStartedAt) / TOUCH_ABSORB_COLLAPSE_SECONDS, 0, 1)
        if (collapse >= 1) {
          touchBlackHole = undefined
          return undefined
        }
        const flicker = 0.8 + 0.3 * Math.sin(time * 43.0) * Math.sin(time * 29.0 + 1.3)
        return { point: hole.point, scale: hole.scale * 1.12 * (1 - collapse * 0.85), grip: Math.max(0.04, hole.grip * (1 - collapse) * flicker) }
      }
      return { point: hole.point, scale: hole.scale, grip: hole.grip }
    }
    let frame = 0
    let lastFrameMs = performance.now()
    // Builds (and pools) the fist black-hole part sets up to `count`.
    // Extracted from the frame loop so the first-draw warmup below can
    // pay the first-use creation cost through this exact code path.
    const ensureSummonBlackHoleParts = (count: number) => {
    while (summonBlackHoleDistortionRef.current.length < count) {
      const distortionMaterial = new THREE.ShaderMaterial({
        uniforms: {
          time: { value: 0 },
          opacity: { value: blackHoleEffectParams.blackHoleDistortionOpacity },
          lensingOpacity: { value: blackHoleEffectParams.blackHoleLensingOpacity },
          distortionEnabled: { value: blackHoleEffectFlags.enableBlackHoleDistortion ? 1 : 0 },
          lensingEnabled: { value: blackHoleEffectFlags.enableBlackHoleLensing ? 1 : 0 },
          shimmerEnabled: { value: blackHoleEffectFlags.enableBlackHoleShimmer ? 1 : 0 },
          shimmerStrength: { value: blackHoleEffectParams.blackHoleShimmerStrength },
          intensity: { value: 1 },
        },
        vertexShader: `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          uniform float time;
          uniform float opacity;
          uniform float lensingOpacity;
          uniform float distortionEnabled;
          uniform float lensingEnabled;
          uniform float shimmerEnabled;
          uniform float shimmerStrength;
          uniform float intensity;
          varying vec2 vUv;
          void main() {
            vec2 p = vUv * 2.0 - 1.0;
            float radius = length(p);
            float angle = atan(p.y, p.x);
            float inner = smoothstep(0.12, 0.34, radius);
            float outer = 1.0 - smoothstep(0.64, 0.93, radius);
            float ripple = 0.5 + 0.5 * sin(angle * 4.0 - radius * 13.0 + time * 0.58);
            float shear = 0.5 + 0.5 * sin(angle * 6.0 + radius * 17.0 - time * 0.41);
            float field = inner * outer * (0.76 + shear * 0.24);
            // Caustic hugs the shadow edge (plane scale 1.56 -> core edge at r ~ 0.64).
            float caustic = exp(-pow((radius - 0.645) * 13.0, 2.0)) * (0.50 + ripple * 0.50);
            float shimmer = (
              sin(angle * 7.0 + radius * 11.0 - time * 0.82)
              + sin(angle * 3.0 - radius * 19.0 + time * 0.47) * 0.56
            ) * shimmerStrength * shimmerEnabled;
            float alpha = distortionEnabled * field * (0.70 + ripple * 0.34 + shimmer) * opacity;
            alpha += lensingEnabled * caustic * lensingOpacity * (0.65 + 0.55 * intensity);
            vec3 distortionColor = mix(vec3(0.20, 0.34, 0.64), vec3(0.94, 0.73, 0.38), caustic);
            gl_FragColor = vec4(distortionColor, clamp(alpha, 0.0, 0.36));
          }
        `,
        transparent: true,
        depthTest: false,
        depthWrite: false,
        blending: THREE.NormalBlending,
      })
      const distortion = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), distortionMaterial)
      distortion.renderOrder = 8
      distortion.userData = { role: 'summonBlackHoleDistortion' }
      summonBlackHoleDistortionGroup.add(distortion)
      summonBlackHoleDistortionRef.current.push(distortion)
    }
    while (summonBlackHoleCoreRef.current.length < count) {
      const core = new THREE.Mesh(
        new THREE.CircleGeometry(1, 128),
        new THREE.MeshBasicMaterial({
          color: 0x000000,
          opacity: 1,
          transparent: false,
          blending: THREE.NormalBlending,
          depthTest: false,
          depthWrite: false,
          fog: false,
        }),
      )
      core.renderOrder = 10
      summonBlackHoleCoreGroup.add(core)
      summonBlackHoleCoreRef.current.push(core)
    }
    while (summonBlackHolePhotonRingRef.current.length < count) {
      const photonRing = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), createPhotonRingMaterial())
      photonRing.renderOrder = 11
      photonRing.userData = { role: 'summonBlackHolePhotonRing' }
      summonBlackHoleCoreGroup.add(photonRing)
      summonBlackHolePhotonRingRef.current.push(photonRing)
    }
    while (summonBlackHoleBackAccretionRef.current.length < count) {
      const backAccretion = new THREE.Group()
      backAccretion.renderOrder = 9
      const backDisk = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), createAccretionDiskMaterial(0))
      backDisk.renderOrder = 9
      backDisk.userData = { role: 'summonBlackHoleDisk' }
      backAccretion.add(backDisk)
      summonBlackHoleBackAccretionGroup.add(backAccretion)
      summonBlackHoleBackAccretionRef.current.push(backAccretion)
    }
    while (summonBlackHoleFrontAccretionRef.current.length < count) {
      const frontAccretion = new THREE.Group()
      frontAccretion.renderOrder = 12
      const frontDisk = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), createAccretionDiskMaterial(1))
      frontDisk.renderOrder = 12
      frontDisk.userData = { role: 'summonBlackHoleDisk' }
      frontAccretion.add(frontDisk)
      const halo = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), createLensingHaloMaterial())
      halo.renderOrder = 12
      halo.userData = { role: 'summonBlackHoleHalo' }
      frontAccretion.add(halo)
      summonBlackHoleFrontAccretionGroup.add(frontAccretion)
      summonBlackHoleFrontAccretionRef.current.push(frontAccretion)
    }
    while (summonBlackHoleFlowRef.current.length < count) {
      const flow = new THREE.Group()
      flow.renderOrder = 11
      if (blackHoleEffectFlags.enableBlackHoleParticles) {
        const coarsePointer = window.matchMedia('(hover: none) and (pointer: coarse)').matches
        const particles = createSummonBlackHoleParticles(
          coarsePointer ? summonBlackHoleParams.particleCountCoarsePointer : summonBlackHoleParams.particleCount,
        )
        flow.add(particles)
        summonBlackHoleParticlesRef.current = particles
      }
      summonBlackHoleFlowGroup.add(flow)
      summonBlackHoleFlowRef.current.push(flow)
    }
    }

    // First-draw warmup: the fist black hole's part sets are built lazily
    // on first use, and that first frame also pays every shader compile,
    // the noise-texture upload, the flow-particle buffer upload and the
    // lens target's full-size allocation. Until v1.2.0 the whole bill
    // was paid in ONE frame the moment summon mode was entered — a
    // ~1s single-frame block sitting on the selection/commit path.
    // v1.2.1 (item A): the same work is sliced into steps and run one
    // step per frame during the first idle frames after mount (behind
    // the intro, in the real app), so no single frame — and no click —
    // ever pays it whole. If summon mode is somehow entered before
    // the steps finish, the remainder still runs at once as a fallback
    // (the old behaviour), so a first draw can never meet a cold stack.
    // Each render step parks every part back to hidden before the
    // frame presents; nothing is presented to the canvas, and no
    // visual spec changes.
    let blackHoleWarmupStep = 0
    const BLACK_HOLE_WARMUP_STEPS = 4
    let warmupHoles: Array<{ x: number; y: number; radius: number; strength: number }> = []
    const placeWarmupParts = () => {
      const clientWidth = Math.max(1, renderer.domElement.clientWidth)
      const clientHeight = Math.max(1, renderer.domElement.clientHeight)
      const portraitScale = clientHeight > clientWidth ? 0.8 : 1
      const time = performance.now() * 0.001
      const intensity = 0.85
      const dummyOcclusions = [
        { point: { x: clientWidth * 0.5, y: clientHeight * 0.46 }, scale: 1.3 },
        { point: { x: clientWidth * 0.3, y: clientHeight * 0.38 }, scale: 1.05 },
      ]
      const placePart = (part: THREE.Object3D, occlusion: (typeof dummyOcclusions)[number]) => {
        const distance = 24
        const ndc = new THREE.Vector3(
          (occlusion.point.x / clientWidth) * 2 - 1,
          -(occlusion.point.y / clientHeight) * 2 + 1,
          0.1,
        )
        ndc.unproject(camera)
        const direction = ndc.sub(camera.position).normalize()
        part.position.copy(camera.position).addScaledVector(direction, distance)
        part.quaternion.copy(camera.quaternion)
        return (82 * occlusion.scale / clientHeight) * 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)) * distance * portraitScale
      }
      warmupHoles = []
      summonBlackHoleDistortionRef.current.forEach((distortion, index) => {
        const occlusion = dummyOcclusions[index]
        if (!occlusion) return
        distortion.visible = true
        const worldRadius = placePart(distortion, occlusion)
        distortion.scale.setScalar(worldRadius * blackHoleEffectParams.blackHoleDistortionRadius)
        const material = distortion.material as THREE.ShaderMaterial
        material.uniforms.time.value = time
        material.uniforms.intensity.value = intensity
      })
      summonBlackHoleCoreRef.current.forEach((core, index) => {
        const occlusion = dummyOcclusions[index]
        if (!occlusion) return
        core.visible = true
        const worldRadius = placePart(core, occlusion)
        const effectiveRadius = worldRadius * (1 - summonBlackHoleParams.coreShrinkWithGrip * intensity)
        core.scale.setScalar(effectiveRadius)
        warmupHoles.push({
          x: occlusion.point.x / clientWidth,
          y: 1 - occlusion.point.y / clientHeight,
          radius: effectiveRadius / (48 * Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5))),
          strength: summonBlackHoleParams.lensStrength * (0.35 + 0.65 * intensity),
        })
      })
      summonBlackHolePhotonRingRef.current.forEach((ring, index) => {
        const occlusion = dummyOcclusions[index]
        if (!occlusion) return
        ring.visible = true
        const worldRadius = placePart(ring, occlusion)
        ring.scale.setScalar(worldRadius * (1 - summonBlackHoleParams.coreShrinkWithGrip * intensity) * summonBlackHoleParams.photonRingPlaneScale)
        const material = ring.material as THREE.ShaderMaterial
        material.uniforms.uTime.value = time
        material.uniforms.uIntensity.value = 0.55 + 0.95 * intensity
      })
      const placeDiskLayer = (layers: THREE.Group[]) => {
        layers.forEach((layer, index) => {
          const occlusion = dummyOcclusions[index]
          if (!occlusion) return
          layer.visible = true
          const worldRadius = placePart(layer, occlusion)
          layer.scale.setScalar(worldRadius * (1 - summonBlackHoleParams.coreShrinkWithGrip * intensity))
          layer.children.forEach((child) => {
            if (!(child instanceof THREE.Mesh)) return
            const material = child.material as THREE.ShaderMaterial
            if (child.userData.role === 'summonBlackHoleDisk') {
              child.scale.set(SUMMON_DISK_OUTER_RADIUS, SUMMON_DISK_OUTER_RADIUS * SUMMON_DISK_SQUASH, 1)
              material.uniforms.uTime.value = time
              material.uniforms.uIntensity.value = 0.35 + 0.85 * intensity
              material.uniforms.uSpinRate.value = 0.65 + 0.90 * intensity
            } else if (child.userData.role === 'summonBlackHoleHalo') {
              child.scale.set(summonBlackHoleParams.haloPlaneScale, summonBlackHoleParams.haloPlaneScale, 1)
              material.uniforms.uTime.value = time
              material.uniforms.uIntensity.value = 0.30 + 0.95 * intensity
            }
          })
        })
      }
      placeDiskLayer(summonBlackHoleBackAccretionRef.current)
      placeDiskLayer(summonBlackHoleFrontAccretionRef.current)
      summonBlackHoleFlowRef.current.forEach((flow, index) => {
        const occlusion = dummyOcclusions[index]
        if (!occlusion) return
        flow.visible = true
        const worldRadius = placePart(flow, occlusion)
        const effectiveRadius = worldRadius * (1 - summonBlackHoleParams.coreShrinkWithGrip * intensity)
        flow.scale.setScalar(effectiveRadius)
        flow.children.forEach((child) => {
          if (!(child instanceof THREE.Points)) return
          const material = child.material as THREE.ShaderMaterial
          material.uniforms.uTime.value = time
          material.uniforms.uFlowRate.value = 0.55 + 1.15 * intensity
          material.uniforms.uIntensity.value = 0.30 + 0.90 * intensity
          material.uniforms.uProjFactor.value = renderer.domElement.height * 0.5 * camera.projectionMatrix.elements[5]
          material.uniforms.uGroupScale.value = effectiveRadius
        })
      })
    }
    const parkWarmupParts = () => {
      // Park every warmed part back to hidden before the frame
      // presents; the frame loop owns part visibility from here on.
      summonBlackHoleDistortionRef.current.forEach((part) => { part.visible = false })
      summonBlackHoleCoreRef.current.forEach((part) => { part.visible = false })
      summonBlackHolePhotonRingRef.current.forEach((part) => { part.visible = false })
      summonBlackHoleBackAccretionRef.current.forEach((part) => { part.visible = false })
      summonBlackHoleFrontAccretionRef.current.forEach((part) => { part.visible = false })
      summonBlackHoleFlowRef.current.forEach((part) => { part.visible = false })
    }
    // One slice of the warmup per call — see the header note above.
    const runBlackHoleWarmupStep = () => {
      if (blackHoleWarmupStep === 0) {
        ensureSummonBlackHoleParts(1)
      } else if (blackHoleWarmupStep === 1) {
        ensureSummonBlackHoleParts(2)
      } else if (blackHoleWarmupStep === 2) {
        // Lens pass part 1, offscreen: resize pays the full-size
        // (MSAA) target allocation and the scene render compiles the
        // black-hole stack's programs in the main-scene context.
        placeWarmupParts()
        const bufferSize = renderer.getDrawingBufferSize(new THREE.Vector2())
        if (blackHoleLensTarget.width !== bufferSize.x || blackHoleLensTarget.height !== bufferSize.y) {
          blackHoleLensTarget.setSize(bufferSize.x, bufferSize.y)
        }
        const previousTarget = renderer.getRenderTarget()
        const previousAutoClear = renderer.autoClear
        renderer.autoClear = true
        renderer.setRenderTarget(blackHoleLensTarget)
        renderer.render(scene, camera)
        renderer.autoClear = previousAutoClear
        renderer.setRenderTarget(previousTarget)
        parkWarmupParts()
      } else if (blackHoleWarmupStep === 3) {
        // Lens pass part 2: the lens quad + the three black-hole
        // sub-scene renders compile their programs.
        placeWarmupParts()
        const clientWidth = Math.max(1, renderer.domElement.clientWidth)
        const clientHeight = Math.max(1, renderer.domElement.clientHeight)
        const warmTarget = new THREE.WebGLRenderTarget(256, 256)
        const previousTarget = renderer.getRenderTarget()
        const previousAutoClear = renderer.autoClear
        const holeUniforms = blackHoleLensMaterial.uniforms.uHoles.value as THREE.Vector4[]
        for (let holeIndex = 0; holeIndex < holeUniforms.length; holeIndex += 1) {
          const hole = warmupHoles[holeIndex]
          if (hole) holeUniforms[holeIndex].set(hole.x, hole.y, hole.radius, hole.strength)
          else holeUniforms[holeIndex].set(0, 0, 0, 0)
        }
        blackHoleLensMaterial.uniforms.uAspect.value = clientWidth / clientHeight
        renderer.autoClear = true
        renderer.setRenderTarget(warmTarget)
        renderer.render(blackHoleLensScene, blackHoleLensCamera)
        renderer.autoClear = false
        renderer.render(blackHoleBackScene, camera)
        renderer.clearDepth()
        renderer.render(blackHoleScene, camera)
        renderer.clearDepth()
        renderer.render(blackHoleForegroundScene, camera)
        renderer.autoClear = previousAutoClear
        renderer.setRenderTarget(previousTarget)
        warmTarget.dispose()
        parkWarmupParts()
      }
      blackHoleWarmupStep += 1
    }
    // Fallback: finish every remaining step at once (the pre-v1.2.1
    // behaviour) — used only if summon mode arrives before the idle
    // stepping got there.
    const runSummonBlackHoleWarmup = () => {
      while (blackHoleWarmupStep < BLACK_HOLE_WARMUP_STEPS) runBlackHoleWarmupStep()
    }

    let animateFrameCount = 0
    const animate = () => {
      frame = requestAnimationFrame(animate)
      animateFrameCount += 1
      const nowMs = performance.now()
      const deltaTimeMs = nowMs - lastFrameMs
      lastFrameMs = nowMs
      const time = nowMs * 0.001
      // Stardust density governor: EMA frame time, evaluated every
      // ~1.5s. Starts at MID; steps up only after two consecutive
      // comfortable evaluations, steps down immediately when frame
      // time degrades, and stays at LOW if it is still bad there. It
      // adjusts ONLY the dust density - body brightness, colour and
      // texture quality are never traded away.
      const dustGovernor = dustGovernorRef.current
      dustGovernor.emaMs = dustGovernor.emaMs * 0.95 + Math.min(deltaTimeMs, 100) * 0.05
      if (nowMs - dustGovernor.lastEval > 1500) {
        dustGovernor.lastEval = nowMs
        if (dustGovernor.forcedTier >= 0) {
          dustGovernor.tier = dustGovernor.forcedTier
        } else if (dustGovernor.emaMs > 19 && dustGovernor.tier > 0) {
          dustGovernor.tier -= 1
          dustGovernor.goodStreak = 0
        } else if (dustGovernor.emaMs < 12.5) {
          dustGovernor.goodStreak += 1
          if (dustGovernor.goodStreak >= 2 && dustGovernor.tier < DUST_TIER_DENSITY.length - 1) {
            dustGovernor.tier += 1
            dustGovernor.goodStreak = 0
          }
        } else {
          dustGovernor.goodStreak = 0
        }
        ;(window as unknown as { __dustGovernor?: unknown }).__dustGovernor = {
          tier: dustGovernor.tier,
          density: Number(dustGovernor.density.toFixed(2)),
          emaMs: Number(dustGovernor.emaMs.toFixed(1)),
          setTier: (tier: number | null) => {
            dustGovernor.forcedTier = tier === null ? -1 : Math.max(0, Math.min(DUST_TIER_DENSITY.length - 1, tier))
          },
        }
      }
      // Pixel-ratio governor: same EMA/cadence family as the dust
      // governor above, stricter trigger (two consecutive slow
      // evaluations after a warm-up grace), down-only steps.
      const prGovernor = pixelRatioGovernorRef.current
      prGovernor.emaMs = prGovernor.emaMs * 0.95 + Math.min(deltaTimeMs, 100) * 0.05
      if (nowMs - prGovernor.lastEval > 1500) {
        prGovernor.lastEval = nowMs
        prGovernor.evals += 1
        if (prGovernor.evals > 4) {
          if (prGovernor.emaMs > 26) {
            prGovernor.badStreak += 1
            if (prGovernor.badStreak >= 2 && prGovernor.ratio > 1) {
              prGovernor.ratio = Math.max(1, prGovernor.ratio - 0.15)
              prGovernor.badStreak = 0
              renderer.setPixelRatio(prGovernor.ratio)
              renderer.setSize(mount.clientWidth, mount.clientHeight, false)
              // The stardust overlay follows the same governed ratio
              // so its buffer size (and the mote projection factor
              // derived from it) stays registered with the main canvas.
              stardustRenderer.setPixelRatio(prGovernor.ratio)
              stardustRenderer.setSize(mount.clientWidth, mount.clientHeight, false)
            }
          } else {
            prGovernor.badStreak = 0
          }
        }
        ;(window as unknown as { __pixelRatioGovernor?: unknown }).__pixelRatioGovernor = {
          ratio: Number(prGovernor.ratio.toFixed(2)),
          emaMs: Number(prGovernor.emaMs.toFixed(1)),
        }
      }
      const dustDensityTarget = DUST_TIER_DENSITY[dustGovernor.tier]
      dustGovernor.density += (dustDensityTarget - dustGovernor.density) * Math.min(1, deltaTimeMs * 0.0012)
      for (const material of graphDustMaterialsRef.current) {
        material.uniforms.uTime.value = time
        material.uniforms.uDensity.value = dustGovernor.density
      }
      for (const material of summonDustMaterialsRef.current) {
        material.uniforms.uTime.value = time
        material.uniforms.uDensity.value = dustGovernor.density
      }
      let transitionOwnsBlur = false
      const backgroundTime = time - backgroundTimeOriginRef.current
      const activeGesture = gestureControlRef.current
      const viewer = imageViewerRef.current
      const viewerActive = !!viewer?.ready
      // Effective holes for this frame: gesture (fist) holes from App
      // always win; the touch/mouse hole only exists while no gesture
      // hole does, so the two input paths can never double-summon.
      const gestureOcclusions = summonBlackHoleOcclusionsRef.current
      if (blackHoleWarmupStep < BLACK_HOLE_WARMUP_STEPS) {
        // Item A (v1.2.1): one warmup slice per frame during the
        // opening idle frames; the one-shot fallback fires only if
        // summon mode arrives first.
        if (appModeRef.current === 'summon') runSummonBlackHoleWarmup()
        else if (animateFrameCount > 4) runBlackHoleWarmupStep()
      }
      const touchOcclusion = updateTouchBlackHole(time)
      const blackHoleOcclusions = gestureOcclusions.length > 0
        ? gestureOcclusions
        : touchOcclusion ? [touchOcclusion] : gestureOcclusions
      activeBlackHoleOcclusionsRef.current = blackHoleOcclusions
      ensureSummonBlackHoleParts(blackHoleOcclusions.length)
      const blackHolePortraitScale = renderer.domElement.clientHeight > renderer.domElement.clientWidth ? 0.8 : 1
      // Per-hole intensity: landmark grip when App could measure it, with a
      // hold-time ramp as the floor, exponentially smoothed so the black hole
      // breathes instead of snapping between states.
      const blackHoleStates = summonBlackHoleStateRef.current
      if (blackHoleStates.length > blackHoleOcclusions.length) blackHoleStates.length = blackHoleOcclusions.length
      const deltaSeconds = Math.min(0.1, Math.max(0.001, deltaTimeMs / 1000))
      const blackHoleIntensities = blackHoleOcclusions.map((occlusion, index) => {
        let state = blackHoleStates[index]
        if (!state) {
          state = { intensity: 0, bornAt: time }
          blackHoleStates[index] = state
        }
        const ramp = Math.min(1, Math.max(0, (time - state.bornAt) / summonBlackHoleParams.gripRampSeconds))
        const grip = occlusion.grip ?? 0.55
        const desired = Math.max(ramp * (0.45 + 0.55 * grip), grip)
        const rate = desired > state.intensity ? summonBlackHoleParams.intensityRiseRate : summonBlackHoleParams.intensityFallRate
        state.intensity += (desired - state.intensity) * (1 - Math.exp(-rate * deltaSeconds))
        return state.intensity
      })
      const lensHoles: Array<{ x: number; y: number; radius: number; strength: number }> = []
      const placeBlackHolePart = (part: THREE.Object3D, occlusion: (typeof blackHoleOcclusions)[number]) => {
        const distance = 24
        const ndc = new THREE.Vector3(
          (occlusion.point.x / Math.max(1, renderer.domElement.clientWidth)) * 2 - 1,
          -(occlusion.point.y / Math.max(1, renderer.domElement.clientHeight)) * 2 + 1,
          0.1,
        )
        ndc.unproject(camera)
        const direction = ndc.sub(camera.position).normalize()
        part.position.copy(camera.position).addScaledVector(direction, distance)
        part.quaternion.copy(camera.quaternion)
        return (82 * occlusion.scale / Math.max(1, renderer.domElement.clientHeight)) * 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)) * distance * blackHolePortraitScale
      }
      summonBlackHoleDistortionRef.current.forEach((distortion, index) => {
        const occlusion = blackHoleOcclusions[index]
        distortion.visible = !!occlusion
        if (!occlusion) return
        const worldRadius = placeBlackHolePart(distortion, occlusion)
        distortion.scale.setScalar(worldRadius * blackHoleEffectParams.blackHoleDistortionRadius)
        const material = distortion.material as THREE.ShaderMaterial
        material.uniforms.time.value = time
        material.uniforms.intensity.value = blackHoleIntensities[index] ?? 0
        material.uniforms.distortionEnabled.value = blackHoleEffectFlags.enableBlackHoleDistortion ? 1 : 0
        material.uniforms.lensingEnabled.value = blackHoleEffectFlags.enableBlackHoleLensing ? 1 : 0
        material.uniforms.shimmerEnabled.value = blackHoleEffectFlags.enableBlackHoleShimmer ? 1 : 0
      })
      summonBlackHoleCoreRef.current.forEach((core, index) => {
        const occlusion = blackHoleOcclusions[index]
        core.visible = !!occlusion
        if (!occlusion) return
        const intensity = blackHoleIntensities[index] ?? 0
        const worldRadius = placeBlackHolePart(core, occlusion)
        const effectiveRadius = worldRadius * (1 - summonBlackHoleParams.coreShrinkWithGrip * intensity)
        core.scale.setScalar(effectiveRadius)
        lensHoles.push({
          x: occlusion.point.x / Math.max(1, renderer.domElement.clientWidth),
          y: 1 - occlusion.point.y / Math.max(1, renderer.domElement.clientHeight),
          radius: effectiveRadius / (48 * Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5))),
          strength: summonBlackHoleParams.lensStrength * (0.35 + 0.65 * intensity),
        })
      })
      summonBlackHolePhotonRingRef.current.forEach((ring, index) => {
        const occlusion = blackHoleOcclusions[index]
        ring.visible = !!occlusion
        if (!occlusion) return
        const intensity = blackHoleIntensities[index] ?? 0
        const worldRadius = placeBlackHolePart(ring, occlusion)
        ring.scale.setScalar(worldRadius * (1 - summonBlackHoleParams.coreShrinkWithGrip * intensity) * summonBlackHoleParams.photonRingPlaneScale)
        const material = ring.material as THREE.ShaderMaterial
        material.uniforms.uTime.value = time
        material.uniforms.uIntensity.value = 0.55 + 0.95 * intensity
      })
      const positionDiskLayer = (layers: THREE.Group[]) => {
        layers.forEach((layer, index) => {
          const occlusion = blackHoleOcclusions[index]
          layer.visible = !!occlusion
          if (!occlusion) return
          const intensity = blackHoleIntensities[index] ?? 0
          const worldRadius = placeBlackHolePart(layer, occlusion)
          layer.scale.setScalar(worldRadius * (1 - summonBlackHoleParams.coreShrinkWithGrip * intensity))
          layer.children.forEach((child) => {
            if (!(child instanceof THREE.Mesh)) return
            const material = child.material as THREE.ShaderMaterial
            if (child.userData.role === 'summonBlackHoleDisk') {
              child.scale.set(SUMMON_DISK_OUTER_RADIUS, SUMMON_DISK_OUTER_RADIUS * SUMMON_DISK_SQUASH, 1)
              material.uniforms.uTime.value = time
              material.uniforms.uIntensity.value = 0.35 + 0.85 * intensity
              material.uniforms.uSpinRate.value = 0.65 + 0.90 * intensity
            } else if (child.userData.role === 'summonBlackHoleHalo') {
              child.scale.set(summonBlackHoleParams.haloPlaneScale, summonBlackHoleParams.haloPlaneScale, 1)
              material.uniforms.uTime.value = time
              material.uniforms.uIntensity.value = 0.30 + 0.95 * intensity
            }
          })
        })
      }
      positionDiskLayer(summonBlackHoleBackAccretionRef.current)
      positionDiskLayer(summonBlackHoleFrontAccretionRef.current)
      summonBlackHoleFlowRef.current.forEach((flow, index) => {
        const occlusion = blackHoleOcclusions[index]
        flow.visible = !!occlusion
        if (!occlusion) return
        const intensity = blackHoleIntensities[index] ?? 0
        const worldRadius = placeBlackHolePart(flow, occlusion)
        const effectiveRadius = worldRadius * (1 - summonBlackHoleParams.coreShrinkWithGrip * intensity)
        flow.scale.setScalar(effectiveRadius)
        flow.children.forEach((child) => {
          if (!(child instanceof THREE.Points)) return
          const material = child.material as THREE.ShaderMaterial
          material.uniforms.uTime.value = time
          material.uniforms.uFlowRate.value = 0.55 + 1.15 * intensity
          material.uniforms.uIntensity.value = 0.30 + 0.90 * intensity
          material.uniforms.uProjFactor.value = renderer.domElement.height * 0.5 * camera.projectionMatrix.elements[5]
          material.uniforms.uGroupScale.value = effectiveRadius
        })
      })
      const summonActive = appModeRef.current === 'summon'
      const summonStage = summonStageRef.current
      const summonDeploying = summonActive && summonStage === 'deploying'
      const transitionActive = summonTransitionDirectionRef.current !== undefined
      const summonGroup = summonGroupRef.current
      group.visible = !summonActive
      if (summonGroup) summonGroup.visible = summonActive && summonStage !== 'setup'
      viewer?.update(nowMs)
      if (!viewerActive && focusTransitionRef.current && activeGesture && ['zoomIn', 'zoomOut', 'pan', 'rotate'].includes(activeGesture.activeGesture) && !(summonActive && activeGesture.activeGesture === 'zoomOut')) {
        focusTransitionRef.current = null
        clearFocusMotionBlur(mount)
      }
      const viewReset = viewResetRef.current
      const resettingBackground = !!viewReset && !!backgroundResetRef.current
      if (viewerActive) {
        if (activeGesture?.activeGesture === 'rotate') {
          viewer.rotateByRadians(
            THREE.MathUtils.clamp(activeGesture.rotateDelta.x * -4.2, -0.045, 0.045),
            THREE.MathUtils.clamp(activeGesture.rotateDelta.y * -3.2, -0.035, 0.035),
          )
        } else if (activeGesture && (activeGesture.activeGesture === 'zoomIn' || activeGesture.activeGesture === 'zoomOut')) {
          const zoomStep = THREE.MathUtils.clamp(activeGesture.zoomDelta * 34, -0.65, 0.65)
          viewer.zoomByGestureStep(zoomStep, deltaTimeMs)
        } else if (activeGesture?.activeGesture === 'pan') {
          viewer.panByGesturePixels(
            THREE.MathUtils.clamp(activeGesture.panDelta.x, -0.036, 0.036) * -760,
            THREE.MathUtils.clamp(activeGesture.panDelta.y, -0.036, 0.036) * 760,
            mount.clientWidth,
            mount.clientHeight,
          )
        }
      } else if (viewReset) {
        const progress = THREE.MathUtils.clamp((nowMs - viewReset.startedAt) / viewReset.duration, 0, 1)
        const eased = 1 - (1 - progress) ** 3
        camera.position.lerpVectors(viewReset.fromPosition, viewReset.toPosition, eased)
        cameraTargetRef.current.lerpVectors(viewReset.fromTarget, viewReset.toTarget, eased)
        if (viewReset.blurMax) {
          transitionOwnsBlur = true
          applyFocusMotionBlur(mount, progress, viewReset.blurMax, viewReset.scaleMax)
        }
        if (viewReset.resetRotation) {
          const resettingSummon = appModeRef.current === 'summon'
          const initialRotation = resettingSummon ? new THREE.Euler() : initialViewRef.current?.rotation ?? new THREE.Euler()
          const resetGroup = resettingSummon ? summonGroupRef.current : group
          resetGroup?.rotation.set(
            THREE.MathUtils.lerp(viewReset.fromRotation.x, initialRotation.x, eased),
            THREE.MathUtils.lerp(viewReset.fromRotation.y, initialRotation.y, eased),
            THREE.MathUtils.lerp(viewReset.fromRotation.z, initialRotation.z, eased),
          )
        }
        const backgroundReset = backgroundResetRef.current
        if (backgroundReset) {
          starfieldsRef.current.forEach((field, index) => {
            field.rotation.y = THREE.MathUtils.lerp(
              backgroundReset.starfieldRotationY[index] ?? field.rotation.y,
              field.userData.initialRotationY ?? 0,
              eased,
            )
          })
          nebulaRef.current.forEach((sprite, index) => {
            const initialPosition = sprite.userData.initialPosition as THREE.Vector3
            sprite.position.lerpVectors(backgroundReset.nebulaPositions[index] ?? sprite.position, initialPosition, eased)
            sprite.material.rotation = THREE.MathUtils.lerp(
              backgroundReset.nebulaMaterialRotations[index] ?? sprite.material.rotation,
              sprite.userData.initialMaterialRotation ?? 0,
              eased,
            )
          })
          atmosphereNebulaRef.current.forEach((sprite, index) => {
            const initialPosition = sprite.userData.initialPosition as THREE.Vector3
            sprite.position.lerpVectors(backgroundReset.atmospherePositions[index] ?? sprite.position, initialPosition, eased)
            sprite.material.rotation = THREE.MathUtils.lerp(
              backgroundReset.atmosphereMaterialRotations[index] ?? sprite.material.rotation,
              sprite.userData.initialMaterialRotation ?? 0,
              eased,
            )
          })
          backgroundFlaresRef.current.forEach((sprite, index) => {
            sprite.material.rotation = THREE.MathUtils.lerp(
              backgroundReset.flareMaterialRotations[index] ?? sprite.material.rotation,
              sprite.userData.initialMaterialRotation ?? 0,
              eased,
            )
            sprite.scale.lerpVectors(
              backgroundReset.flareScales[index] ?? sprite.scale,
              sprite.userData.initialScale as THREE.Vector3,
              eased,
            )
          })
        }
        if (progress >= 1) {
          viewResetRef.current = null
          backgroundResetRef.current = null
          backgroundTimeOriginRef.current = time
          clearFocusMotionBlur(mount)
        }
      } else if (focusTransitionRef.current) {
        const transition = focusTransitionRef.current
        const progress = THREE.MathUtils.clamp((nowMs - transition.startedAt) / transition.duration, 0, 1)
        const eased = progress < 0.5
          ? 4 * progress ** 3
          : 1 - (-2 * progress + 2) ** 3 / 2
        camera.position.lerpVectors(transition.fromPosition, transition.toPosition, eased)
        cameraTargetRef.current.lerpVectors(transition.fromTarget, transition.toTarget, eased)
        if (transition.blurMax) {
          transitionOwnsBlur = true
          applyFocusMotionBlur(mount, progress, transition.blurMax, transition.scaleMax)
        }
        if (progress >= 1) {
          focusTransitionRef.current = null
          clearFocusMotionBlur(mount)
        }
      } else if (!transitionActive && !summonDeploying) {
        const controlGroup = summonActive && summonGroup ? summonGroup : group
        controlGroup.rotation.y += 0.00085
        if (activeGesture?.activeGesture === 'rotate') {
          controlGroup.rotation.y += THREE.MathUtils.clamp(activeGesture.rotateDelta.x * -4.2, -0.045, 0.045)
          controlGroup.rotation.x += THREE.MathUtils.clamp(activeGesture.rotateDelta.y * 3.2, -0.035, 0.035)
        } else if (activeGesture && (activeGesture.activeGesture === 'zoomIn' || activeGesture.activeGesture === 'zoomOut')) {
          const zoomStep = THREE.MathUtils.clamp(activeGesture.zoomDelta * 34, -0.65, 0.65)
          if (summonActive && selectedSummonStarIdRef.current) {
            if (activeGesture.activeGesture === 'zoomOut' && zoomStep < -0.08) {
              startSummonZoomOutTransition()
            } else if (activeGesture.activeGesture === 'zoomIn' && zoomStep > 0.08) {
              moveSelectedSummonFocusCloser(camera, zoomStep)
            }
          } else if (summonActive && summonParkedStarIdRef.current && activeGesture.activeGesture === 'zoomOut' && zoomStep < -0.08) {
            startSummonZoomOutTransition()
          } else if (appModeRef.current === 'universe' && focusIdRef.current) {
            if (activeGesture.activeGesture === 'zoomOut' && zoomStep < -0.08) {
              startUniverseZoomOutTransition()
            } else if (activeGesture.activeGesture === 'zoomIn' && zoomStep > 0.08) {
              moveFocusedUniverseCloser(camera, zoomStep)
            }
          } else {
            camera.position.z = THREE.MathUtils.clamp(camera.position.z - zoomStep, 11, 70)
          }
        } else if (activeGesture?.activeGesture === 'pan') {
          const targetDistance = camera.position.distanceTo(cameraTargetRef.current)
          panCameraView(
            camera,
            cameraTargetRef.current,
            THREE.MathUtils.clamp(activeGesture.panDelta.x, -0.036, 0.036) * -760,
            THREE.MathUtils.clamp(activeGesture.panDelta.y, -0.036, 0.036) * 760,
            targetDistance * 0.0017,
          )
        }
      }
      camera.lookAt(cameraTargetRef.current)
      camera.updateMatrixWorld()
      const summonMotionBlur = summonMotionBlurRef.current
      const selectedSummonCameraMotion = summonActive && !!selectedSummonStarIdRef.current && !viewerActive
      if (!selectedSummonCameraMotion) {
        const ownedBlur = summonMotionBlur.initialized || summonMotionBlur.current > 0.01
        summonMotionBlur.current = 0
        summonMotionBlur.initialized = false
        if (ownedBlur) clearFocusMotionBlur(mount)
      } else {
        const activeControlGroup = summonGroupRef.current
        if (!summonMotionBlur.initialized) {
          summonMotionBlur.initialized = true
          summonMotionBlur.cameraPosition.copy(camera.position)
          summonMotionBlur.cameraTarget.copy(cameraTargetRef.current)
          summonMotionBlur.groupRotation.copy(activeControlGroup?.rotation ?? new THREE.Euler())
        } else {
          const cameraDistance = camera.position.distanceTo(summonMotionBlur.cameraPosition)
          const targetDistance = cameraTargetRef.current.distanceTo(summonMotionBlur.cameraTarget)
          const groupRotationDistance = activeControlGroup
            ? Math.abs(activeControlGroup.rotation.x - summonMotionBlur.groupRotation.x) +
              Math.abs(activeControlGroup.rotation.y - summonMotionBlur.groupRotation.y) +
              Math.abs(activeControlGroup.rotation.z - summonMotionBlur.groupRotation.z)
            : 0
          const manualGroupMotion = activeGesture?.activeGesture === 'rotate' ||
            (dragRef.current.active && dragRef.current.dragging) ||
            touchRef.current.mode === 'rotate'
          const movementStrength = cameraDistance * 1.6 + targetDistance * 1.2 + (manualGroupMotion ? groupRotationDistance * 24 : 0)
          const transitionControlsBlur = !!focusTransitionRef.current || !!viewResetRef.current
          if (!transitionControlsBlur) {
            const targetBlur = THREE.MathUtils.clamp(movementStrength, 0, 4.8)
            const smoothing = 1 - Math.exp(-(targetBlur > summonMotionBlur.current ? 16 : 11) * Math.max(0.001, deltaTimeMs / 1000))
            summonMotionBlur.current += (targetBlur - summonMotionBlur.current) * smoothing
            if (summonMotionBlur.current > 0.01) applyContinuousFocusMotionBlur(mount, summonMotionBlur.current)
            else clearFocusMotionBlur(mount)
          }
          summonMotionBlur.cameraPosition.copy(camera.position)
          summonMotionBlur.cameraTarget.copy(cameraTargetRef.current)
          if (activeControlGroup) summonMotionBlur.groupRotation.copy(activeControlGroup.rotation)
        }
      }
      const universeFocusMotionBlur = universeFocusMotionBlurRef.current
      const focusedUniverseCameraMotion = appModeRef.current === 'universe' && !!focusIdRef.current && !viewerActive
      if (!focusedUniverseCameraMotion) {
        const ownedBlur = universeFocusMotionBlur.initialized || universeFocusMotionBlur.current > 0.01
        universeFocusMotionBlur.current = 0
        universeFocusMotionBlur.initialized = false
        if (ownedBlur) clearFocusMotionBlur(mount)
      } else if (!universeFocusMotionBlur.initialized) {
        universeFocusMotionBlur.initialized = true
        universeFocusMotionBlur.cameraPosition.copy(camera.position)
        universeFocusMotionBlur.cameraTarget.copy(cameraTargetRef.current)
      } else {
        const cameraDistance = camera.position.distanceTo(universeFocusMotionBlur.cameraPosition)
        const targetDistance = cameraTargetRef.current.distanceTo(universeFocusMotionBlur.cameraTarget)
        if (transitionOwnsBlur) {
          universeFocusMotionBlur.current = 0
        } else {
          const movementStrength = cameraDistance * 1.8 + targetDistance * 1.25
          const targetBlur = THREE.MathUtils.clamp(movementStrength, 0, 4.8)
          const smoothing = 1 - Math.exp(-(targetBlur > universeFocusMotionBlur.current ? 16 : 11) * Math.max(0.001, deltaTimeMs / 1000))
          universeFocusMotionBlur.current += (targetBlur - universeFocusMotionBlur.current) * smoothing
          if (universeFocusMotionBlur.current > 0.01) applyContinuousFocusMotionBlur(mount, universeFocusMotionBlur.current)
          else clearFocusMotionBlur(mount)
        }
        universeFocusMotionBlur.cameraPosition.copy(camera.position)
        universeFocusMotionBlur.cameraTarget.copy(cameraTargetRef.current)
      }
      const dust = stardustTransitionRef.current
      const dustSystem = stardustRef.current
      // The camera the dust is anchored through this frame. While the
      // ride runs under appMode 'summon' the positioning block below
      // swaps in the snapshot anchor camera (v1.2.3); the overlay pass
      // at the end of the frame renders through this same camera.
      let dustAnchorCamera: THREE.PerspectiveCamera = camera
      if (transitionActive && !dust.active) {
        dust.active = true
        dust.startedAt = nowMs
        dust.direction = summonTransitionDirectionRef.current === 'exit' ? -1 : 1
        if (dustSystem) assignStardustColors(dustSystem)
      } else if (!transitionActive && dust.active) {
        dust.active = false
        if (dustSystem) dustSystem.group.visible = false
        if (dust.blurApplied) {
          dust.blurApplied = false
          clearFocusMotionBlur(mount)
        }
      }
      if (dust.active) {
        // Motion-blur cover for the mid-transition scene switch
        // (v1.2.1): the house envelope (sin over the transition, the
        // same applyFocusMotionBlur the focus flights use) peaks at
        // the switch point App flips the mode at, so the cut lands
        // inside peak blur + the densest dust and is never seen. This
        // block runs after every other blur writer in the frame, so
        // the envelope owns the mount while the transition plays.
        // Since v1.2.2 the CSS blur reaches only the main canvas —
        // the dust itself is composited sharp from the overlay canvas
        // (see the overlay pass at the end of this frame).
        const blurProgress = THREE.MathUtils.clamp((nowMs - dust.startedAt) / SUMMON_TRANSITION_MS, 0, 1)
        applyFocusMotionBlur(mount, blurProgress, 4.2, 1.035)
        dust.blurApplied = true
      }
      if (dust.active && dustSystem) {
        const summonMesh = nodeMeshesRef.current.get(SUMMON_NODE_ID)
        if (summonMesh) {
          const elapsed = THREE.MathUtils.clamp((nowMs - dust.startedAt) / 1000, 0, STARDUST_TOTAL_S)
          const tau = dust.direction === 1 ? elapsed : STARDUST_TOTAL_S - elapsed

          // Anchor source (v1.2.3 fix): while the ride runs under
          // appMode 'summon' — the exit's pre-flip half, the entry's
          // post-flip half — the live camera frames the SUMMON scene,
          // so anchoring the dust to the node's world position through
          // it projected the disc wherever that point happens to land
          // in summon framing (in Jimmy's recording the return ring
          // converged on empty space below the ball, then the flip
          // snapped it onto the ball). The anchor for those frames is
          // the universe snapshot instead: the camera position/target
          // and group rotation restoreUniverseSnapshot() will put back
          // at the flip. The graph group carries rotation only, so the
          // restored world position is the snapshot rotation applied
          // to the mesh's local position — the dust then sits on the
          // ball's screen position for the whole ride, and the flip
          // changes nothing under it.
          const snapshot = universeSnapshotRef.current
          let anchorCamera: THREE.PerspectiveCamera = camera
          if (appModeRef.current === 'summon' && snapshot) {
            stardustAnchorCamera.position.copy(snapshot.cameraPosition)
            stardustLookAtScratch.lookAt(snapshot.cameraPosition, snapshot.cameraTarget, STARDUST_UP)
            stardustAnchorCamera.quaternion.setFromRotationMatrix(stardustLookAtScratch)
            stardustAnchorCamera.projectionMatrix.copy(camera.projectionMatrix)
            stardustAnchorCamera.projectionMatrixInverse.copy(camera.projectionMatrixInverse)
            anchorCamera = stardustAnchorCamera
            stardustCenterScratch.copy(summonMesh.position).applyEuler(snapshot.groupRotation)
          } else {
            summonMesh.getWorldPosition(stardustCenterScratch)
          }
          dustAnchorCamera = anchorCamera
          summonMesh.getWorldScale(stardustScaleScratch)
          // Disc radius: J-Pet's motes spawn across the body ellipse
          // (rx ≈ 0.88 × body radius); the summon body radius is 0.52,
          // so one disc unit ≈ 0.4576 world units at scale 1.
          const discR = 0.4576 * stardustScaleScratch.x
          const dustGroup = dustSystem.group
          dustGroup.visible = true
          dustGroup.position.copy(stardustCenterScratch)
          dustGroup.quaternion.copy(anchorCamera.quaternion).multiply(STARDUST_TILT_QUAT)
          dustGroup.scale.setScalar(discR)
          const projFactor = stardustRenderer.domElement.height * 0.5 * anchorCamera.projectionMatrix.elements[5]
          const centerDistance = Math.max(0.1, anchorCamera.position.distanceTo(stardustCenterScratch))
          const pxPerUnit = (projFactor * discR) / centerDistance
          const pointsMaterial = dustSystem.points.material as THREE.ShaderMaterial
          pointsMaterial.uniforms.uProjFactor.value = projFactor
          pointsMaterial.uniforms.uSizeFactor.value = (7 * discR * projFactor) / STARDUST_REF_DISC_PX
          const { params, positions, colors, alphas, sizeMuls, trailPositions, trailColors } = dustSystem
          for (let index = 0; index < STARDUST_COUNT; index += 1) {
            const head = stardustPose(params, index, tau, elapsed)
            const hx = head.x
            const hy = head.y
            const hAlpha = head.alpha
            positions[index * 3] = hx
            positions[index * 3 + 1] = hy
            positions[index * 3 + 2] = 0
            alphas[index] = hAlpha
            sizeMuls[index] = head.sizeMul
            // Trail: sample the same timeline 0.07s behind the mote's
            // direction of travel (J-Pet strokes pos − v·0.07), shown
            // only above J-Pet's 104px/s speed threshold.
            const tail = stardustPose(params, index, tau - dust.direction * 0.07, elapsed)
            const dx = hx - tail.x
            const dy = hy - tail.y
            const speedPx = (Math.sqrt(dx * dx + dy * dy) / 0.07) * pxPerUnit
            const tBase = index * 6
            if (hAlpha > 0.01 && tail.alpha > 0 && speedPx > 104) {
              trailPositions[tBase] = tail.x
              trailPositions[tBase + 1] = tail.y
              trailPositions[tBase + 2] = 0
              trailPositions[tBase + 3] = hx
              trailPositions[tBase + 4] = hy
              trailPositions[tBase + 5] = 0
              const fade = hAlpha * 0.46
              trailColors[tBase] = 0
              trailColors[tBase + 1] = 0
              trailColors[tBase + 2] = 0
              trailColors[tBase + 3] = colors[index * 3] * fade
              trailColors[tBase + 4] = colors[index * 3 + 1] * fade
              trailColors[tBase + 5] = colors[index * 3 + 2] * fade
            } else {
              trailPositions[tBase] = hx
              trailPositions[tBase + 1] = hy
              trailPositions[tBase + 2] = 0
              trailPositions[tBase + 3] = hx
              trailPositions[tBase + 4] = hy
              trailPositions[tBase + 5] = 0
              trailColors[tBase] = 0
              trailColors[tBase + 1] = 0
              trailColors[tBase + 2] = 0
              trailColors[tBase + 3] = 0
              trailColors[tBase + 4] = 0
              trailColors[tBase + 5] = 0
            }
          }
          dustSystem.points.geometry.getAttribute('position').needsUpdate = true
          dustSystem.points.geometry.getAttribute('aAlpha').needsUpdate = true
          dustSystem.points.geometry.getAttribute('aSizeMul').needsUpdate = true
          dustSystem.trails.geometry.getAttribute('position').needsUpdate = true
          dustSystem.trails.geometry.getAttribute('color').needsUpdate = true
          // Opening bloom (J-Pet): a gold glow that swells with the
          // burst across the timeline's first 0.55s and is gone before
          // the burst ends — on the return trip the same function of τ
          // makes it reappear, contracting, as the motes coalesce.
          const bloomMaterial = dustSystem.bloom.material as THREE.SpriteMaterial
          if (tau < 0.55) {
            const bk = tau / 0.55
            const bloomR = 0.68 + 2.45 * (1 - Math.pow(1 - bk, 3))
            dustSystem.bloom.scale.set(bloomR * 2, bloomR * 2, 1)
            bloomMaterial.opacity = 0.3 * Math.sin(Math.min(1, bk * 1.12) * Math.PI)
          } else {
            bloomMaterial.opacity = 0
          }
        } else {
          dustSystem.group.visible = false
        }
      }
      const pointerOverUi = !!activeGesture?.pointerScreen && !!isGesturePointerOverUiRef.current?.(activeGesture.pointerScreen)
      if (summonActive && summonStage === 'drawing' && !transitionActive && !viewerActive && activeGesture?.activeGesture === 'pointer' && activeGesture.pointerScreen && !gesturePointerBlockedRef.current && !pointerOverUi) {
        const hitId = getScreenSummonHit(activeGesture.pointerScreen, summonMeshesRef.current, camera, renderer)
        if (hitId) {
          const mesh = summonMeshesRef.current.get(hitId)
          const world = new THREE.Vector3()
          mesh?.getWorldPosition(world)
          if (dwellRef.current.nodeId !== hitId) {
            dwellRef.current = { nodeId: hitId, since: performance.now(), triggeredAt: dwellRef.current.triggeredAt, armed: true }
            onHover(undefined)
          }
          const dwellMs = performance.now() - dwellRef.current.since
          const isSelected = hitId === selectedSummonStarIdRef.current
          const dwellDuration = isSelected ? DWELL_DESELECT_MS : DWELL_SELECT_MS
          const progress = dwellRef.current.armed ? THREE.MathUtils.clamp(dwellMs / dwellDuration, 0, 1) : 0
          const feedback = dwellFeedbackRef.current
          if (feedback) {
            const material = feedback.material as THREE.MeshBasicMaterial
            feedback.visible = dwellRef.current.armed
            feedback.position.copy(world)
            feedback.quaternion.copy(camera.quaternion)
            feedback.scale.setScalar(0.92 + progress * 0.62)
            material.color.setHex(isSelected ? 0xffd48a : 0xbfeeff)
            material.opacity = 0.2 + progress * 0.42
          }
          const nowMs = performance.now()
          if (progress >= 1 && dwellRef.current.armed && nowMs - dwellRef.current.triggeredAt > DWELL_COOLDOWN_MS) {
            dwellRef.current.triggeredAt = nowMs
            dwellRef.current.armed = false
            summonCallbacksRef.current.onSummonStarSelect?.(hitId)
          }
        } else {
          dwellRef.current = { since: 0, triggeredAt: dwellRef.current.triggeredAt, armed: true }
          if (dwellFeedbackRef.current) dwellFeedbackRef.current.visible = false
        }
      } else if (!viewerActive && !summonActive && activeGesture?.activeGesture === 'pointer' && activeGesture.pointerScreen && !gesturePointerBlockedRef.current && !pointerOverUi) {
        const hit = getScreenHit(activeGesture.pointerScreen, nodeMeshesRef.current, camera, renderer)
        if (hit?.id) {
          if (dwellRef.current.nodeId !== hit.id) {
            dwellRef.current = { nodeId: hit.id, since: performance.now(), triggeredAt: dwellRef.current.triggeredAt, armed: true }
            onHover(hit.id)
          }
          const dwellMs = performance.now() - dwellRef.current.since
          const isSelected = hit.id === selectedIdRef.current
          const dwellDuration = isSelected ? DWELL_DESELECT_MS : DWELL_SELECT_MS
          const progress = dwellRef.current.armed ? THREE.MathUtils.clamp(dwellMs / dwellDuration, 0, 1) : 0
          const nodeColor = getNodeColor(hit.node)
          const feedback = dwellFeedbackRef.current
          if (feedback) {
            const material = feedback.material as THREE.MeshBasicMaterial
            feedback.visible = dwellRef.current.armed
            feedback.position.copy(hit.world)
            feedback.quaternion.copy(camera.quaternion)
            feedback.scale.setScalar(0.86 + progress * 0.52)
            material.color.setHex(nodeColor)
            material.opacity = 0.16 + progress * 0.38
          }
          const nowMs = performance.now()
          if (progress >= 1 && hit.node && dwellRef.current.armed && nowMs - dwellRef.current.triggeredAt > DWELL_COOLDOWN_MS) {
            dwellRef.current.triggeredAt = nowMs
            dwellRef.current.armed = false
            const burst = isSelected
              ? createDeselectBurst(hit.world, nodeColor, softDiscTexture)
              : createSelectBurst(hit.world, nodeColor, softDiscTexture)
            scene.add(burst)
            selectBurstRef.current.push(burst)
            if (isSelected) {
              onClearSelection()
              onHover(undefined)
            } else {
              onSelect(hit.node, 'pointerGesture')
              onHover(hit.id)
            }
          }
        } else {
          if (dwellRef.current.nodeId) onHover(undefined)
          dwellRef.current = { since: 0, triggeredAt: dwellRef.current.triggeredAt, armed: true }
          lastTapRef.current = { time: 0, x: 0, y: 0, pointerType: '', blank: false, nodeId: undefined }
          if (dwellFeedbackRef.current) dwellFeedbackRef.current.visible = false
        }
      } else {
        if (dwellRef.current.nodeId) onHover(undefined)
        dwellRef.current = { since: 0, triggeredAt: dwellRef.current.triggeredAt, armed: true }
        if (dwellFeedbackRef.current) dwellFeedbackRef.current.visible = false
      }
      if (summonActive && summonStage === 'drawing' && !transitionActive) {
        const selectedSummonId = selectedSummonStarIdRef.current
        const armedSummonId = armedSummonStarIdRef.current
        if (selectedSummonId && !armedSummonId) {
          const openPalmOnSelected = handsRef.current.some((hand) => {
            if (hand.gesture !== 'open') return false
            const point = { x: hand.palmCenter.x * renderer.domElement.clientWidth, y: hand.palmCenter.y * renderer.domElement.clientHeight }
            return getScreenSummonHit(point, summonMeshesRef.current, camera, renderer) === selectedSummonId
          })
          if (openPalmOnSelected && time - summonArmLockRef.current.armedAt > 0.75) {
            summonArmLockRef.current.armedAt = time
            summonCallbacksRef.current.onSummonStarArm?.(selectedSummonId)
          }
        }
        if (armedSummonId) {
          const fistActive = handsRef.current.some((hand) => hand.gesture === 'fist' || hand.gesture === 'fistWithIndex')
          if (fistActive) {
            if (summonArmLockRef.current.holdingId !== armedSummonId) {
              summonArmLockRef.current.holdingId = armedSummonId
              summonArmLockRef.current.holdStartedAt = time
              summonCallbacksRef.current.onSummonStarHoldChange?.(armedSummonId)
            }
          } else if (summonArmLockRef.current.holdingId) {
            const releasedId = summonArmLockRef.current.holdingId
            if (time - summonArmLockRef.current.triggeredAt > 0.35) {
              summonArmLockRef.current.triggeredAt = time
              summonCallbacksRef.current.onSummonStarTrigger?.(releasedId)
            }
            summonArmLockRef.current.holdingId = undefined
            summonArmLockRef.current.holdStartedAt = 0
            summonCallbacksRef.current.onSummonStarHoldChange?.(undefined)
          }
        } else if (summonArmLockRef.current.holdingId) {
          summonArmLockRef.current.holdingId = undefined
          summonArmLockRef.current.holdStartedAt = 0
          summonCallbacksRef.current.onSummonStarHoldChange?.(undefined)
        }
      }
      camera.lookAt(cameraTargetRef.current)
      const backgroundDim = viewerActive ? 0.32 : 1
      starfieldsRef.current.forEach((field) => {
        if (!resettingBackground) field.rotation.y += field.userData.drift * (viewerActive ? 0.18 : 1)
        const material = field.material as THREE.PointsMaterial
        material.size = field.userData.baseSize ?? material.size
        material.opacity = field.userData.baseOpacity ?? material.opacity
        const colorAttribute = field.geometry.getAttribute('color') as THREE.BufferAttribute
        const colors = colorAttribute.array as Float32Array
        const baseColors = field.geometry.userData.baseColors as Float32Array
        const phases = field.geometry.userData.phases as Float32Array
        const speeds = field.geometry.userData.speeds as Float32Array
        const twinkleAmounts = field.geometry.userData.twinkleAmounts as Float32Array
        for (let i = 0; i < phases.length; i += 1) {
          const pulse = 1 + Math.sin(backgroundTime * speeds[i] + phases[i]) * twinkleAmounts[i]
          colors[i * 3] = baseColors[i * 3] * pulse * backgroundDim
          colors[i * 3 + 1] = baseColors[i * 3 + 1] * pulse * backgroundDim
          colors[i * 3 + 2] = baseColors[i * 3 + 2] * pulse * backgroundDim
        }
        colorAttribute.needsUpdate = true
      })
      nebulaRef.current.forEach((sprite, index) => {
        sprite.material.opacity = (sprite.userData.baseOpacity + Math.sin(backgroundTime * 0.18 + sprite.userData.phase) * 0.018) * backgroundDim * (sprite.userData.themeOpacity ?? 1)
        if (!resettingBackground) {
          sprite.material.rotation += sprite.userData.drift
          sprite.position.x += Math.sin(backgroundTime * 0.08 + index) * 0.0012
        }
      })
      atmosphereNebulaRef.current.forEach((sprite, index) => {
        sprite.material.opacity = (sprite.userData.baseOpacity + Math.sin(backgroundTime * 0.11 + sprite.userData.phase) * 0.009) * backgroundDim * (sprite.userData.themeOpacity ?? 1)
        if (!resettingBackground) {
          sprite.material.rotation += sprite.userData.drift
          sprite.position.y += Math.sin(backgroundTime * 0.045 + index * 1.7) * 0.0007
        }
      })
      backgroundFlaresRef.current.forEach((sprite, index) => {
        const material = sprite.material as THREE.SpriteMaterial
        const shimmer = Math.sin(backgroundTime * sprite.userData.speed + sprite.userData.phase) * 0.5 + 0.5
        const rarePulse = Math.max(0, Math.sin(backgroundTime * 0.34 + index * 2.1)) ** 7
        material.opacity = (sprite.userData.baseOpacity + shimmer * sprite.userData.opacityRange + rarePulse * 0.18) * backgroundDim * (sprite.userData.themeOpacity ?? 1)
        if (!resettingBackground) {
          material.rotation += index % 2 === 0 ? 0.00045 : -0.00032
          sprite.scale.setScalar((sprite.userData.baseScale ?? sprite.scale.x) * (1 + rarePulse * 0.18))
        }
      })
      if (immersiveRef.current && !viewerActive) {
        if (time >= nextCometAtRef.current && cometsRef.current.length < 1) {
          const comet = createComet(starFlareTexture)
          scene.add(comet)
          cometsRef.current.push(comet)
          nextCometAtRef.current = time + randomCometDelay()
        }
      } else if (cometsRef.current.length) {
        cometsRef.current.forEach((comet) => {
          scene.remove(comet)
          disposeComet(comet)
        })
        cometsRef.current = []
      }
      cometsRef.current = cometsRef.current.filter((comet) => {
        const age = time - (comet.userData.createdAt ?? time)
        const life = comet.userData.life ?? 3
        const direction = comet.userData.direction as THREE.Vector3
        comet.position.addScaledVector(direction, comet.userData.speed * 0.016)
        comet.children.forEach((child) => {
          if (child instanceof THREE.Line) {
            ;(child.material as THREE.LineBasicMaterial).opacity = 0.54 * Math.max(0, 1 - age / life)
          }
          if (child instanceof THREE.Sprite) {
            const material = child.material as THREE.SpriteMaterial
            const pulse = Math.sin(time * 4.2) * 0.5 + 0.5
            material.opacity = (0.62 + pulse * 0.24) * Math.max(0, 1 - age / life)
          }
        })
        if (age > life) {
          scene.remove(comet)
          disposeComet(comet)
          return false
        }
        return true
      })
      linkObjectsRef.current.forEach((object, index) => {
        const age = Math.max(0, time - (object.userData.createdAt ?? time))
        const intro = Math.min(1, age / 0.75)
        if (object.userData.drawRange && object instanceof THREE.Line) {
          object.geometry.setDrawRange(0, Math.max(2, Math.floor(object.userData.pointCount * intro)))
        }
        if (object.userData.curve && object.userData.energyDots) {
          const dots = object.userData.energyDots as THREE.Mesh[]
          const offset = object.userData.energyOffset as number
          dots.forEach((dot, dotIndex) => {
            const travel = Math.max(0, (age - 0.16) * (0.34 + dotIndex * 0.05) + offset + dotIndex * 0.38) % 1
            dot.position.copy((object.userData.curve as THREE.CatmullRomCurve3).getPointAt(travel))
            const dotMaterial = dot.material as THREE.MeshBasicMaterial
            const blackHoleFade = object.userData.blackHoleCenter && blackHoleEffectFlags.enableBlackHoleFade
              ? getBlackHoleFade(dot.position, object.userData.blackHoleCenter as THREE.Vector3)
              : 1
            dotMaterial.opacity = ((dotIndex === 0 ? 0.34 : 0.18) + Math.sin(time * 2.05 + index + dotIndex) * 0.06) * blackHoleFade
            dot.visible = intro > 0.3
          })
        }
        if (object instanceof THREE.Line || object instanceof THREE.Mesh) {
          const material = object.material as THREE.Material & { opacity: number }
          const baseOpacity = object.userData.baseOpacity ?? 0.28
          material.opacity = (baseOpacity + Math.sin(time * 1.12 + index * 0.7) * 0.075) * intro
        }
      })
      // Camera-facing helpers (selection rings, hover ring, flares)
      // are children of the ROTATING graph group, so copying the
      // camera's WORLD quaternion into their LOCAL quaternion - the
      // old code, in the three loops below - left them tilted by
      // exactly the group's current rotation: a full ellipse slewed
      // across the node's face and its label, worst while orbiting.
      // THIS is the ring that kept "blocking the text" on device: the
      // gas-giant ring's back-arc clip was verified working (front arc
      // genuinely gone at device-equivalent angles), but every
      // tap/hold put one of these mis-oriented ellipses over the
      // selected node instead. Local orientation must be
      // groupInverse * cameraQuaternion.
      group.getWorldQuaternion(labelParentInverseQuaternion).invert()
      const faceCameraLocal = (object: THREE.Object3D) => {
        object.quaternion.copy(labelParentInverseQuaternion).multiply(camera.quaternion)
      }
      selectedEffectsRef.current.forEach((object, index) => {
        const nodeId = object.userData.nodeId as string | undefined
        const nodeMesh = nodeId ? nodeMeshesRef.current.get(nodeId) : undefined
        if (nodeMesh) object.position.copy(nodeMesh.position)
        const material = (object as THREE.Mesh).material as THREE.MeshBasicMaterial
        const baseScale = object.userData.baseScale ?? 1
        const pulse = Math.sin(time * (object.userData.speed ?? 1) + index * 1.4) * 0.5 + 0.5
        object.scale.setScalar(baseScale + pulse * (object.userData.scaleRange ?? 0.3))
        setLayerOpacity(material, (object.userData.baseOpacity ?? 0.22) * (1 - pulse * (object.userData.fade ?? 0.45)))
        if (object.userData.faceCamera) faceCameraLocal(object)
      })
      selectBurstRef.current = selectBurstRef.current.filter((burst) => {
        const age = time - (burst.userData.createdAt ?? time)
        burst.children.forEach((child, index) => {
          const reverse = burst.userData.reverse === true
          if (child instanceof THREE.Mesh) {
            child.quaternion.copy(camera.quaternion)
            child.scale.setScalar(reverse
              ? Math.max(0.12, (child.userData.baseScale ?? 1.7) - age * (1.8 + index * 0.35))
              : (child.userData.baseScale ?? 1) + age * (1.4 + index * 0.4))
            const material = child.material as THREE.MeshBasicMaterial
            material.opacity = Math.max(0, 0.42 * (1 - age / 0.82))
          } else if (child instanceof THREE.Sprite) {
            child.quaternion.copy(camera.quaternion)
            child.scale.setScalar(reverse
              ? Math.max(0.18, (child.userData.baseScale ?? 2.5) - age * 3.1)
              : 2.35 + age * 1.45)
            const material = child.material as THREE.SpriteMaterial
            material.opacity = Math.max(0, 0.46 * (1 - age / 0.55))
          }
        })
        if (age > 0.86) {
          scene.remove(burst)
          return false
        }
        return true
      })
      coreEffectsRef.current.forEach((object, index) => {
        const nodeId = object.userData.nodeId as string | undefined
        const nodeMesh = nodeId ? nodeMeshesRef.current.get(nodeId) : undefined
        if (nodeMesh) object.position.copy(nodeMesh.position)
        if (nodeMesh && object.userData.offsetX) object.position.x += object.userData.offsetX
        if (nodeMesh && object.userData.offsetY) object.position.y += object.userData.offsetY
        if (object.userData.followNodeScale && nodeMesh) object.scale.setScalar(nodeMesh.scale.x)
        const distanceBoost = object.userData.distanceAware
          ? THREE.MathUtils.clamp((camera.position.distanceTo(object.position) - 24) / 46, 0, 0.18)
          : 0
        if (object.userData.orbit) {
          object.rotation.z += object.userData.speed ?? 0.004
          object.rotation.x += (object.userData.tiltDrift ?? 0.0006)
          return
        }
        const material = (object as THREE.Mesh | THREE.Sprite).material as THREE.MeshBasicMaterial | THREE.SpriteMaterial
        const breath = Math.sin(time * (object.userData.speed ?? 0.48) + index * 0.8) * 0.5 + 0.5
        material.opacity = (object.userData.baseOpacity ?? 0.1) + distanceBoost + breath * (object.userData.opacityRange ?? 0.04)
        if (object.userData.spin) object.rotation.z += object.userData.spin
        if (object.userData.faceCamera) faceCameraLocal(object)
      })
      contentMarkersRef.current.forEach((object, index) => {
        const nodeId = object.userData.nodeId as string | undefined
        const nodeMesh = nodeId ? nodeMeshesRef.current.get(nodeId) : undefined
        if (nodeMesh) object.position.copy(nodeMesh.position)
        const material = (object as THREE.Mesh | THREE.Sprite).material as THREE.MeshBasicMaterial | THREE.SpriteMaterial
        const breath = Math.sin(time * 0.72 + index * 0.6) * 0.5 + 0.5
        object.scale.setScalar((object.userData.baseScale ?? 1) + breath * (object.userData.scaleRange ?? 0.05))
        material.opacity = (object.userData.baseOpacity ?? 0.18) + breath * (object.userData.opacityRange ?? 0.05)
        if (object.userData.faceCamera) faceCameraLocal(object)
      })
      relatedHalosRef.current.forEach((object, index) => {
        const nodeId = object.userData.nodeId as string | undefined
        const nodeMesh = nodeId ? nodeMeshesRef.current.get(nodeId) : undefined
        if (nodeMesh) object.position.copy(nodeMesh.position)
        // Rim-shell peak (the shell's face contributes ~0, so the peak
        // can run brighter than the old filled disc ever could).
        setLayerOpacity((object as THREE.Mesh).material as THREE.Material, 0.42 + Math.sin(time * 1.05 + index) * 0.1)
      })
      group.getWorldQuaternion(labelParentInverseQuaternion).invert()
      labelSpritesRef.current.forEach((label) => {
        const nodeMesh = label.userData.nodeMesh as THREE.Mesh
        nodeMesh.getWorldPosition(labelWorld)
        const distance = camera.position.distanceTo(labelWorld)
        const screenRadius = ((label.userData.nodeRadius ?? 0.36) / Math.max(1, distance)) * (renderer.domElement.height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5))))
        const nodeId = label.userData.nodeId as string | undefined
        const selected = selectedIdRef.current === nodeId
        const hovered = hoveredIdRef.current === nodeId
        const focused = focusIdRef.current === nodeId
        const priority = selected || hovered || focused
        const visible = priority || ((label.userData.isCluster ?? false) && screenRadius > 6.5) || screenRadius > 16
        label.visible = visible
        if (visible) {
          const material = label.material as THREE.SpriteMaterial
          const depth = THREE.MathUtils.clamp((distance - 10) / 54, 0, 1)
          const depthScale = THREE.MathUtils.lerp(1.04, 0.88, depth)
          const depthOrder = Math.round(THREE.MathUtils.lerp(45, 42, depth))
          const priorityBoost = selected ? 1.2 : hovered || focused ? 1.14 : 1
          const clusterBoost = priority ? 1 : label.userData.isCluster ? 1.08 : 1

          // Labels are FULLY opaque and sit above every transparent
          // layer of their own node: renderOrder 42-48 tops everything
          // else in the scene's transparent pass (atmosphere shells,
          // orbit rings and their satellite dots, coronas, auras, the
          // dwell feedback at 30), and the anchor moved out to 1.12R -
          // beyond the 1.06R atmosphere shell - so a ring's front arc
          // or the shell's rim can no longer slice across the glyphs.
          // The old distance/priority opacity fade (0.42-0.94) let the
          // bright body shine through the glyphs and wash the text
          // out; priority is expressed by scale only. depthTest stays
          // on, so a nearer node's opaque body still occludes this
          // label (cross-node occlusion is depth, not order).
          material.opacity = 1
          label.renderOrder = priority ? 48 : depthOrder
          labelCameraDirection.copy(camera.position).sub(labelWorld).normalize().applyQuaternion(labelParentInverseQuaternion)
          label.position.copy(nodeMesh.position).addScaledVector(
            labelCameraDirection,
            (label.userData.nodeRadius ?? 0.36) * 1.12 * nodeMesh.scale.x + 0.02,
          )
          // Own-body depth guard (block-hunt verdict): the sprite plane
          // is perpendicular to the camera FORWARD axis, but the anchor
          // rides the node->camera axis. Off-axis, the plane's edge-side
          // wing tilts back across the body's front hemisphere and the
          // depth test carves a circular bite out of the glyphs on that
          // side - the recurring "colour block" over characters near the
          // screen edges (isolation: bite identical with the reflection
          // pool off; glyph whole with label depthTest off or with body
          // depthWrite off). Guarantee instead of tuning: pull the
          // anchor toward the camera along its own ray - screen position
          // unchanged - until the whole sprite plane is nearer than the
          // body's nearest view depth, so a node's OWN body can never
          // cull its label at any angle or distance. Nearer NEIGHBOUR
          // bodies still occlude: cross-node occlusion is untouched.
          label.updateWorldMatrix(true, false)
          labelAnchorWorld.setFromMatrixPosition(label.matrixWorld)
          camera.getWorldDirection(labelCamForward)
          labelRay.copy(labelAnchorWorld).sub(camera.position)
          const labelViewDepth = labelRay.dot(labelCamForward)
          const nodeViewDepth = labelRay.copy(labelWorld).sub(camera.position).dot(labelCamForward)
          const worldRadius = (label.userData.nodeRadius ?? 0.36) * nodeMesh.getWorldScale(labelWorldScale).x
          const maxLabelDepth = nodeViewDepth - worldRadius - 0.03
          if (maxLabelDepth > 0 && labelViewDepth > maxLabelDepth) {
            labelRay.copy(labelAnchorWorld).sub(camera.position)
            labelAnchorWorld.copy(camera.position).addScaledVector(labelRay, maxLabelDepth / labelViewDepth)
            label.position.copy(group.worldToLocal(labelAnchorWorld))
          }
          label.scale.set(
            (label.userData.baseWidth ?? 1) * depthScale * clusterBoost * priorityBoost,
            (label.userData.baseHeight ?? 0.5) * depthScale * clusterBoost * priorityBoost,
            1,
          )
        }
      })
      nodeMeshesRef.current.forEach((mesh) => {
        const node = mesh.userData.node as KnowledgeNode
        const material = mesh.material as THREE.MeshStandardMaterial
        const nodeReflectionTime = material.userData.nodeReflectionTime as { value: number } | undefined
        if (nodeReflectionTime) nodeReflectionTime.value = time
        const spinSpeed = mesh.userData.spinSpeed as number | undefined
        if (spinSpeed) mesh.rotation.y += spinSpeed * deltaSeconds

        if (!isClusterNode(node)) return
        const world = new THREE.Vector3()
        mesh.getWorldPosition(world)
        const distance = camera.position.distanceTo(world)
        const farBoost = THREE.MathUtils.clamp((distance - 22) / 48, 0, 0.62)
        const selected = selectedIdRef.current === node.id
        material.emissiveIntensity = Math.max(
          material.emissiveIntensity,
          (selected ? 1.75 : 1.02) + farBoost + Math.sin(time * 0.55) * 0.06,
        )
      })
      summonEffectsRef.current.forEach((object) => {
        const phase = object.userData.phase ?? 0
        const holding = object.userData.holding === true
        const resolved = object.userData.resolved === true
        const clearing = object.userData.clearing === true
        const clearingProgress = clearing ? THREE.MathUtils.clamp((time - (object.userData.clearingAt ?? time)) / 0.72, 0, 1) : 0
        const objectId = object.userData.id as string | undefined
        // A revealed star stays in the scene so the result numeral can return to the same physical object.
        object.visible = true
        const pointerHoldStartedAt = pointerSummonHoldRef.current.active && pointerSummonHoldRef.current.summonId === objectId
          ? pointerSummonHoldRef.current.startedAt
          : 0
        const gestureHoldStartedAt = summonArmLockRef.current.holdingId === objectId ? summonArmLockRef.current.holdStartedAt : 0
        const holdStartedAt = pointerHoldStartedAt || gestureHoldStartedAt
        const holdProgress = holding && holdStartedAt ? THREE.MathUtils.clamp((time - holdStartedAt) / (SUMMON_CHARGE_VISUAL_MS / 1000), 0, 1) : 0
        // Touch-hole drain: after a pointer draw resolves, the hole
        // drains this star IN PLACE - the star itself never travels
        // (a swallowed star popping back out for the result reads
        // wrong). The drain replays the gesture hold's tidal pull:
        // it ramps up over the absorbing beat, then releases as the
        // hole collapses shut.
        const absorbHole = touchBlackHole && objectId === touchBlackHole.summonId && touchBlackHole.phase !== 'charging'
          ? touchBlackHole
          : undefined
        let absorbDrain = 0
        if (absorbHole?.phase === 'absorbing') {
          absorbDrain = THREE.MathUtils.clamp((time - absorbHole.phaseStartedAt) / TOUCH_ABSORB_DRAIN_SECONDS, 0, 1)
        } else if (absorbHole?.phase === 'collapsing') {
          absorbDrain = 1 - THREE.MathUtils.clamp((time - absorbHole.phaseStartedAt) / TOUCH_ABSORB_COLLAPSE_SECONDS, 0, 1)
        }
        // Tidal stretch: while the fist black hole drains this star, the
        // body elongates toward the hole (spaghettification) instead of
        // just shrinking in place. Direction is computed in screen space;
        // the core is camera-billboarded, so local X/Y map to screen axes.
        let tidalAngle = 0
        let tidalAlong = 1
        let tidalAcross = 1
        let tidalDriftX = 0
        let tidalDriftY = 0
        if ((holding && holdProgress > 0) || absorbDrain > 0) {
          const occlusion = activeBlackHoleOcclusionsRef.current[0]
          if (occlusion) {
            const projected = object.getWorldPosition(tidalScratch).project(camera)
            const sx = (projected.x * 0.5 + 0.5) * renderer.domElement.clientWidth
            const sy = (-projected.y * 0.5 + 0.5) * renderer.domElement.clientHeight
            tidalAngle = Math.atan2(-(occlusion.point.y - sy), occlusion.point.x - sx)
            // One pull for both input paths: a live hold drives it
            // with its own progress; the touch drain replays the same
            // stretch + drift with the drain progress.
            const pullProgress = absorbDrain > 0 ? absorbDrain : holdProgress
            tidalAlong = (1 - pullProgress * 0.08) * (1 + pullProgress * 0.62)
            tidalAcross = (1 - pullProgress * 0.08) * (1 - pullProgress * 0.2)
            // Drift toward the hole: screen direction -> camera space ->
            // world -> star-group local (core/shell positions live there).
            tidalLocal.set(Math.cos(tidalAngle), Math.sin(tidalAngle), 0).applyQuaternion(camera.quaternion)
            const parent = object.parent
            if (parent) tidalLocal.applyQuaternion(parent.getWorldQuaternion(tidalQuat).invert())
            const drift = pullProgress * 0.35
            tidalDriftX = tidalLocal.x * drift
            tidalDriftY = tidalLocal.y * drift
          }
        }
        if (object.userData.deploying) {
          const progress = THREE.MathUtils.clamp((time - (object.userData.createdAt ?? time)) / 1.08, 0, 1)
          const eased = 1 - (1 - progress) ** 3
          const start = object.userData.startPosition as THREE.Vector3
          const target = object.userData.targetPosition as THREE.Vector3
          object.position.lerpVectors(start, target, eased)
          object.scale.setScalar(0.58 + eased * 0.48 + Math.sin(progress * Math.PI) * 0.18)
        } else if (holding) {
          object.scale.setScalar(1 - holdProgress * 0.2 + Math.sin(time * (18 + holdProgress * 18) + phase) * (0.018 + holdProgress * 0.018))
        } else if (resolved) {
          object.scale.setScalar(0.94 + Math.sin(time * 0.9 + phase) * 0.012)
        } else if (clearing) {
          object.scale.setScalar(1 + Math.sin(clearingProgress * Math.PI) * 0.18 - clearingProgress * 0.62)
        }
        object.children.forEach((child) => {
          if (child instanceof THREE.Mesh) {
            child.quaternion.copy(camera.quaternion)
            if (child.userData.role === 'resolvedRing') child.scale.setScalar(1 + Math.sin(time * 0.8 + phase) * 0.03)
            if (child.userData.role === 'shockwave') {
              const delay = child.userData.delay ?? 0
              const age = child.userData.createdAt ? Math.max(0, (nowMs - child.userData.createdAt) / 1000 - delay) : 0
              child.scale.setScalar(0.45 + age * 2.5)
            }
            const material = child.material as THREE.MeshBasicMaterial | THREE.MeshStandardMaterial
            if ('opacity' in material && child.userData.role === 'shockwave') {
              const delay = child.userData.delay ?? 0
              const age = child.userData.createdAt ? Math.max(0, (nowMs - child.userData.createdAt) / 1000 - delay) : 0
              material.opacity = age <= 0 ? 0 : Math.max(0, (0.56 + Math.sin(time * 1.5 + phase) * 0.08) * (1 - age / 1.12))
            }
            if (child.userData.role === 'core') {
              if ('emissiveIntensity' in material && holding) {
                material.emissiveIntensity = 2.2 + holdProgress * 2.2 + Math.sin(time * 18 + phase) * 0.35
              }
              if ((holding && holdProgress > 0) || absorbDrain > 0) {
                child.rotateZ(tidalAngle)
                child.scale.set(tidalAlong, tidalAcross, 1)
                child.position.x = tidalDriftX
                child.position.y = tidalDriftY
              } else {
                child.scale.setScalar(1)
                child.position.x = 0
                child.position.y = 0
              }
            }
            if (child.userData.role === 'atmosphereShell') {
              if ((holding && holdProgress > 0) || absorbDrain > 0) {
                child.rotateZ(tidalAngle)
                child.scale.set(tidalAlong, tidalAcross, 1)
                child.position.x = tidalDriftX
                child.position.y = tidalDriftY
              } else {
                child.scale.setScalar(1)
                child.position.x = 0
                child.position.y = 0
              }
            }
            if (child.userData.role === 'celestialShell') {
              child.rotation.x += (child.userData.speed ?? 0.002) * 0.7
              child.rotation.y += child.userData.speed ?? 0.002
            }
            if (clearing && 'opacity' in material) material.opacity *= Math.max(0, 1 - clearingProgress)
          }
          if (child instanceof THREE.Line && child.userData.role === 'deployTrail') {
            const progress = object.userData.deploying
              ? THREE.MathUtils.clamp((time - (object.userData.createdAt ?? time)) / 1.08, 0, 1)
              : 1
            ;(child.material as THREE.LineBasicMaterial).opacity = 0.56 * Math.max(0, 1 - progress)
          }
          if (child instanceof THREE.Line && (child.userData.role === 'burstStreak' || child.userData.role === 'burstRay')) {
            const age = child.userData.createdAt ? Math.max(0, (nowMs - child.userData.createdAt) / 1000) : 0
            const base = child.userData.role === 'burstRay' ? 0.86 : 0.68
            const duration = child.userData.role === 'burstRay' ? 0.5 : 0.72
            ;(child.material as THREE.LineBasicMaterial).opacity = Math.max(0, base * (1 - age / duration))
          }
          if (child instanceof THREE.Line && child.userData.role === 'surfaceBand') {
            const material = child.material as THREE.LineBasicMaterial
            material.opacity = (child.userData.baseOpacity ?? 0.18) + Math.sin(time * 0.85 + phase + (child.userData.offset ?? 0)) * 0.045
          }
          if (child instanceof THREE.Line && child.userData.role === 'holdTendril') {
            const material = child.material as THREE.LineBasicMaterial
            material.opacity = holding ? 0.16 + holdProgress * 0.44 + Math.sin(time * (9 + holdProgress * 10) + phase + (child.userData.offset ?? 0)) * 0.08 : 0
            child.rotation.z += (child.userData.speed ?? 0.01) * (1 + holdProgress * 3)
          }
          if (child.userData.role === 'holdParticles') {
            child.rotation.z += child.userData.speed ?? 0.012
          }
          if (child instanceof THREE.Sprite) {
            child.quaternion.copy(camera.quaternion)
            const material = child.material as THREE.SpriteMaterial
            if (child.userData.role === 'summonSelectedCorona') {
              const baseScaleX = child.userData.baseScaleX ?? child.scale.x
              const baseScaleY = child.userData.baseScaleY ?? child.scale.y
              const baseOpacity = child.userData.baseOpacity ?? 0.44
              const breathe = Math.sin(time * 0.42 + phase) * 0.035
              child.scale.set(baseScaleX * (1 + breathe), baseScaleY * (1 - breathe * 0.55), 1)
              material.rotation = (child.userData.rotationOffset ?? 0) + time * (child.userData.rotationSpeed ?? 0.014)
              material.opacity = Math.max(baseOpacity * 0.82, baseOpacity + Math.sin(time * 0.42 + phase) * 0.028)
            } else if (child.userData.role === 'summonSelectedStarburst') {
              const baseScaleX = child.userData.baseScaleX ?? child.scale.x
              const baseScaleY = child.userData.baseScaleY ?? child.scale.y
              const baseOpacity = child.userData.baseOpacity ?? 0.32
              const breathe = Math.sin(time * 0.5 + phase) * 0.045
              child.scale.set(baseScaleX * (1 + breathe), baseScaleY * (1 + breathe * 0.82), 1)
              material.rotation = (child.userData.rotationOffset ?? 0) + time * 0.009
              material.opacity = Math.max(baseOpacity * 0.82, baseOpacity + Math.sin(time * 0.5 + phase) * 0.032)
            } else if (child.userData.role === 'summonSelectedDust') {
              const duration = child.userData.duration ?? 7
              const cycle = ((time + (child.userData.offset ?? 0)) % duration) / duration
              const angle = (child.userData.angle ?? 0) + Math.sin(time * (child.userData.speed ?? 0.14) + (child.userData.offset ?? 0)) * 0.46 + cycle * 0.32
              const radius = THREE.MathUtils.lerp(child.userData.outerRadius ?? 1.9, child.userData.innerRadius ?? 1.2, cycle)
              child.position.set(
                Math.cos(angle) * radius + Math.sin(time * 0.31 + (child.userData.offset ?? 0)) * 0.08,
                Math.sin(angle) * radius * (child.userData.ellipse ?? 0.82),
                (child.userData.depth ?? 0.42) + Math.sin(time * 0.28 + (child.userData.offset ?? 0)) * 0.12,
              )
              child.scale.setScalar((child.userData.baseScale ?? 0.04) * (0.8 + Math.sin(cycle * Math.PI) * 0.3))
              const baseOpacity = child.userData.baseOpacity ?? 0.18
              material.opacity = Math.max(0.03, baseOpacity * Math.sin(cycle * Math.PI))
            } else if (child.userData.role === 'summonSelectionRipple') {
              const age = child.userData.createdAt ? Math.max(0, time - child.userData.createdAt) : 1
              const progress = THREE.MathUtils.clamp(age / (child.userData.duration ?? 0.62), 0, 1)
              const eased = 1 - (1 - progress) ** 2
              const baseScale = child.userData.baseScale ?? 1
              child.scale.setScalar(baseScale * (0.7 + eased * 1.15))
              material.opacity = Math.max(0, (child.userData.baseOpacity ?? 0.38) * (1 - progress) ** 2)
              child.visible = progress < 1
            } else if (child.userData.role === 'result') {
              const age = child.userData.createdAt ? Math.max(0, (nowMs - child.userData.createdAt) / 1000) : 0
              child.position.y = 0.26 + Math.sin(time * 0.9 + phase) * 0.08
              const labelPulse = 1 + Math.sin(Math.min(1, age) * Math.PI) * 0.18
              child.scale.set((child.userData.baseWidth ?? 3.1) * labelPulse, (child.userData.baseHeight ?? 1.55) * labelPulse, 1)
              material.opacity = Math.max(0, (age < 1.55 ? 0.9 : 0.9 * (1 - (age - 1.55) / 0.85)) + Math.sin(time * 1.4 + phase) * 0.04)
            } else if (child.userData.role === 'resolvedLabel') {
              const age = child.userData.createdAt ? Math.max(0, (nowMs - child.userData.createdAt) / 1000) : 9
              const intro = THREE.MathUtils.clamp((age - 2.1) / 0.35, 0, 1)
              // Anchor exactly like the main-graph node labels: centred
              // on the sphere's face toward the camera, one radius out
              // from the centre, with the same distance easing - the
              // number rides ON its star instead of floating off it at
              // a fixed local offset. Only position/scale changed; the
              // fade-in timing above is untouched.
              const starSize = child.userData.starSize ?? 0.62
              object.getWorldPosition(summonLabelWorld)
              summonLabelDirection.copy(camera.position).sub(summonLabelWorld).normalize()
              if (object.parent) {
                object.parent.getWorldQuaternion(summonLabelParentInverseQuaternion).invert()
                summonLabelDirection.applyQuaternion(summonLabelParentInverseQuaternion)
              }
              child.position.copy(summonLabelDirection).multiplyScalar(starSize * 1.12 + 0.02)
              // Own-body depth guard - the same guarantee the main-graph
              // labels got in 14d8890, which this branch never received:
              // it copied the 1.12R anchor but not the guard, so off-axis
              // the sprite plane (perpendicular to the camera FORWARD
              // axis) tilts back across the star's front hemisphere and
              // the depth test carves a circular bite out of the numeral
              // - the summon screen's own 'ghost block' (reproduced in
              // qa-labelbite/: an edge star's '40' lost the right half of
              // its 0 while a near-centre '37' stayed whole). Pull the
              // anchor toward the camera along its own ray - screen
              // position unchanged - until the whole sprite plane is
              // nearer than the body's nearest view depth, so a star's
              // OWN body can never cull its number at any angle or
              // distance. Nearer NEIGHBOUR stars still occlude:
              // cross-star occlusion is untouched (depthTest stays on).
              child.updateWorldMatrix(true, false)
              labelAnchorWorld.setFromMatrixPosition(child.matrixWorld)
              camera.getWorldDirection(labelCamForward)
              labelRay.copy(labelAnchorWorld).sub(camera.position)
              const summonLabelViewDepth = labelRay.dot(labelCamForward)
              const starViewDepth = labelRay.copy(summonLabelWorld).sub(camera.position).dot(labelCamForward)
              const starWorldRadius = starSize * object.getWorldScale(labelWorldScale).x
              const maxSummonLabelDepth = starViewDepth - starWorldRadius - 0.03
              if (maxSummonLabelDepth > 0 && summonLabelViewDepth > maxSummonLabelDepth) {
                labelRay.copy(labelAnchorWorld).sub(camera.position)
                labelAnchorWorld.copy(camera.position).addScaledVector(labelRay, maxSummonLabelDepth / summonLabelViewDepth)
                child.position.copy(object.worldToLocal(labelAnchorWorld))
              }
              const labelDepth = THREE.MathUtils.clamp((camera.position.distanceTo(summonLabelWorld) - 10) / 54, 0, 1)
              const labelDepthScale = THREE.MathUtils.lerp(1.04, 0.88, labelDepth)
              child.scale.set((child.userData.baseWidth ?? 0.92) * labelDepthScale, (child.userData.baseHeight ?? 0.46) * labelDepthScale, 1)
              material.opacity = intro
            } else if (child.userData.role === 'holdingParticle') {
              child.position.multiplyScalar(0.985)
              material.opacity = 0.26 + Math.sin(time * 14 + phase) * 0.08
            } else if (child.userData.role === 'holdParticle') {
              const speed = child.userData.speed ?? 1.2
              const squeeze = child.userData.squeeze ?? 0.78
              const angle = (child.userData.angle ?? 0) + time * speed * (1 + holdProgress * 3.4)
              const radius = Math.max(0.06, (child.userData.radius ?? 1) * (1 - holdProgress * squeeze))
              const wobble = Math.sin(time * (5.5 + speed) + (child.userData.offset ?? phase)) * (0.1 + holdProgress * 0.08)
              child.position.set(Math.cos(angle) * (radius + wobble), Math.sin(angle * 0.92) * radius * (child.userData.ellipse ?? 0.82), 0.08 + holdProgress * 0.08)
              material.opacity = 0.5 + holdProgress * 0.46 + Math.sin(time * 10 + phase) * 0.08
              child.scale.setScalar((child.userData.baseScale ?? 0.12) * (1 + holdProgress * 0.72) * (1 + Math.sin(time * 8 + phase) * 0.18))
            } else if (child.userData.role === 'holdGleam') {
              const angle = (child.userData.angle ?? 0) + time * (child.userData.speed ?? 1.5)
              const radius = (child.userData.radius ?? 1) * (1 - holdProgress * 0.62)
              child.position.set(Math.cos(angle) * radius, Math.sin(angle) * radius * 0.72, 0.16)
              child.scale.setScalar((child.userData.baseScale ?? 0.32) * (0.8 + holdProgress * 1.1) * (1 + Math.sin(time * 14 + phase) * 0.22))
              material.opacity = 0.16 + holdProgress * 0.72 + Math.sin(time * 12 + phase) * 0.08
            } else if (child.userData.role === 'burstFlash') {
              const age = child.userData.createdAt ? Math.max(0, (nowMs - child.userData.createdAt) / 1000) : 0
              child.scale.setScalar(1.4 + age * 6.2)
              material.opacity = Math.max(0, 0.96 * (1 - age / 0.42))
            } else if (child.userData.role === 'burstSpark') {
              const age = child.userData.createdAt ? Math.max(0, (nowMs - child.userData.createdAt) / 1000) : 0
              const angle = child.userData.angle ?? 0
              const travel = age * (child.userData.speed ?? 1.8)
              const baseX = child.userData.baseX ?? child.position.x
              const baseY = child.userData.baseY ?? child.position.y
              child.position.set(baseX + Math.cos(angle) * travel, baseY + Math.sin(angle) * travel, 0.08)
              material.opacity = Math.max(0, 0.62 * (1 - age / 0.78))
            } else if (child.userData.role === 'corona') {
              const baseScale = child.userData.baseScale ?? child.scale.x
              const baseOpacity = child.userData.baseOpacity ?? 0.18
              child.scale.setScalar(baseScale * (1 + Math.sin(time * 1.2 + phase) * 0.04))
              material.opacity = Math.max(0.06, holding ? 0.34 + holdProgress * 0.38 : baseOpacity + Math.sin(time * 1.1 + phase) * 0.035)
            } else if (child.userData.role === 'rimHaze' || child.userData.role === 'dustHaze' || child.userData.role === 'iceShard') {
              const baseOpacity = child.userData.baseOpacity ?? 0.11
              material.opacity = Math.max(0.04, baseOpacity + Math.sin(time * 1.4 + phase) * 0.015)
            } else if (child.userData.role === 'coreGlow' || child.userData.role === 'celestialAura' || child.userData.role === 'localHalo' || child.userData.role === 'atmosphere') {
              const baseOpacity = child.userData.baseOpacity ?? 0.16
              const baseScaleX = child.userData.baseScaleX ?? child.userData.baseScale ?? child.scale.x
              const baseScaleY = child.userData.baseScaleY ?? child.userData.baseScale ?? child.scale.y
              const breath = 1 + Math.sin(time * (child.userData.speed ?? 0.42) + phase) * (holding ? 0.1 : 0.025)
              child.scale.set(baseScaleX * breath * (holding ? 1 - holdProgress * 0.18 : 1), baseScaleY * breath * (holding ? 1 - holdProgress * 0.18 : 1), 1)
              material.opacity = Math.max(0.04, baseOpacity + (holding ? holdProgress * 0.22 : 0) + Math.sin(time * 0.52 + phase) * 0.018)
            } else if (child.userData.role === 'celestialMote') {
              const speed = child.userData.speed ?? 0.4
              const angle = (child.userData.angle ?? 0) + time * speed * (holding ? 2.2 : 1)
              const radius = (child.userData.radius ?? 1) * (holding ? 1 - holdProgress * 0.34 : 1)
              child.position.set(Math.cos(angle) * radius, Math.sin(angle) * radius * (child.userData.ellipse ?? 0.8), 0.36)
              child.scale.setScalar((child.userData.baseScale ?? 0.1) * (1 + Math.sin(time * 3.4 + phase) * 0.22))
              const baseOpacity = child.userData.baseOpacity ?? 0.18
              material.opacity = holding ? 0.42 + holdProgress * 0.46 : baseOpacity + Math.sin(time * 0.48 + phase) * 0.025
            } else if (child.userData.role === 'surfaceGlow') {
              const baseOpacity = child.userData.baseOpacity ?? 0.08
              child.position.x = (child.userData.baseX ?? child.position.x) + Math.sin(time * 0.72 + phase) * 0.035
              child.position.y = (child.userData.baseY ?? child.position.y) + Math.cos(time * 0.58 + phase) * 0.028
              material.opacity = Math.max(0.02, baseOpacity + (holding ? holdProgress * 0.2 : 0) + Math.sin(time * 2.2 + phase) * 0.028)
            } else if (child.userData.role === 'surfaceShade') {
              material.opacity = child.userData.baseOpacity ?? 0.1
            } else {
              material.opacity = Math.max(material.opacity, 0.16 + Math.sin(time * 1.6 + phase) * 0.05)
            }
            if (clearing) material.opacity *= Math.max(0, 1 - clearingProgress)
          }
          if (child instanceof THREE.Mesh && child.userData.role === 'core' && !holding) {
            const material = child.material as THREE.MeshStandardMaterial
            material.emissiveIntensity = (child.userData.baseEmissiveIntensity ?? 0.2) + Math.sin(time * 0.52 + phase) * 0.04
          }
        })
      })
      const returnStarId = resultReturnStarIdRef.current
      if (returnStarId) {
        const mesh = resolvedSummonMeshesRef.current.get(returnStarId) ?? summonMeshesRef.current.get(returnStarId)
        if (mesh) {
          mesh.updateWorldMatrix(true, false)
          camera.updateMatrixWorld()
          const world = resultTargetWorldScratch
          mesh.getWorldPosition(world)
          const projected = resultTargetProjectedScratch.copy(world).project(camera)
          const canvasRect = renderer.domElement.getBoundingClientRect()
          const x = canvasRect.left + (projected.x * 0.5 + 0.5) * canvasRect.width
          const y = canvasRect.top + (-projected.y * 0.5 + 0.5) * canvasRect.height
          const previousTarget = lastSummonResultTargetRef.current
          if (!previousTarget || Math.abs(previousTarget.x - x) > 0.35 || Math.abs(previousTarget.y - y) > 0.35) {
            lastSummonResultTargetRef.current = { x, y }
            summonCallbacksRef.current.onSummonResultTargetChange?.({ x, y })
          }
        }
      } else {
        lastSummonResultTargetRef.current = undefined
        summonCallbacksRef.current.onSummonResultTargetChange?.(undefined)
      }
      renderer.autoClear = true
      if (summonActive && summonStage !== 'setup' && lensHoles.length > 0) {
        const bufferSize = renderer.getDrawingBufferSize(lensBufferSizeScratch)
        if (blackHoleLensTarget.width !== bufferSize.x || blackHoleLensTarget.height !== bufferSize.y) {
          blackHoleLensTarget.setSize(bufferSize.x, bufferSize.y)
        }
        renderer.setRenderTarget(blackHoleLensTarget)
        renderer.render(scene, camera)
        renderer.setRenderTarget(null)
        const holeUniforms = blackHoleLensMaterial.uniforms.uHoles.value as THREE.Vector4[]
        for (let holeIndex = 0; holeIndex < holeUniforms.length; holeIndex += 1) {
          const hole = lensHoles[holeIndex]
          if (hole) holeUniforms[holeIndex].set(hole.x, hole.y, hole.radius, hole.strength)
          else holeUniforms[holeIndex].set(0, 0, 0, 0)
        }
        blackHoleLensMaterial.uniforms.uAspect.value = renderer.domElement.clientWidth / Math.max(1, renderer.domElement.clientHeight)
        renderer.render(blackHoleLensScene, blackHoleLensCamera)
      } else {
        renderer.render(scene, camera)
      }
      if (summonActive && summonStage !== 'setup') {
        renderer.autoClear = false
        renderer.clearDepth()
        renderer.render(blackHoleBackScene, camera)
        renderer.clearDepth()
        renderer.render(blackHoleScene, camera)
        renderer.clearDepth()
        renderer.render(blackHoleForegroundScene, camera)
        renderer.clearDepth()
        renderer.render(summonScene, camera)
        renderer.autoClear = true
      }
      // Stardust overlay pass (v1.2.2): drawn last, on its own canvas,
      // with a camera mirrored from the main one — the dust lands on
      // the exact pixels the main scene would have put it on, but the
      // CSS motion-blur cover on the main canvas never touches it.
      // When the ride ends, one clear wipes the overlay back to
      // transparent instead of leaving the last frame parked.
      if (dust.active && dustSystem) {
        // Render through the frame's anchor camera (v1.2.3): the live
        // camera normally, the universe-snapshot camera while the ride
        // runs under appMode 'summon' — the same camera the dust was
        // positioned through, so the two never disagree.
        stardustCamera.position.copy(dustAnchorCamera.position)
        stardustCamera.quaternion.copy(dustAnchorCamera.quaternion)
        stardustCamera.projectionMatrix.copy(dustAnchorCamera.projectionMatrix)
        stardustCamera.projectionMatrixInverse.copy(dustAnchorCamera.projectionMatrixInverse)
        stardustRenderer.render(stardustScene, stardustCamera)
        stardustOverlayDirty = true
      } else if (stardustOverlayDirty) {
        stardustRenderer.clear()
        stardustOverlayDirty = false
      }
    }
    animate()

    let settleFrame: number | undefined
    const settleTimeouts: number[] = []
    const clearSizeSettle = () => {
      if (settleFrame !== undefined) {
        cancelAnimationFrame(settleFrame)
        settleFrame = undefined
      }
      settleTimeouts.splice(0).forEach((timeout) => window.clearTimeout(timeout))
    }
    const scheduleRendererSizeSync = () => {
      syncRendererSize()
      clearSizeSettle()
      settleFrame = requestAnimationFrame(() => {
        settleFrame = undefined
        syncRendererSize()
      })
      settleTimeouts.push(
        window.setTimeout(syncRendererSize, 120),
        window.setTimeout(syncRendererSize, 260),
      )
    }
    const resizeObserver = new ResizeObserver(syncRendererSize)
    const visualViewport = window.visualViewport
    resizeObserver.observe(mount)
    window.addEventListener('resize', scheduleRendererSizeSync)
    window.addEventListener('orientationchange', scheduleRendererSizeSync)
    visualViewport?.addEventListener('resize', scheduleRendererSizeSync)
    visualViewport?.addEventListener('scroll', scheduleRendererSizeSync)
    return () => {
      cancelAnimationFrame(frame)
      clearSizeSettle()
      resizeObserver.disconnect()
      window.removeEventListener('resize', scheduleRendererSizeSync)
      window.removeEventListener('orientationchange', scheduleRendererSizeSync)
      visualViewport?.removeEventListener('resize', scheduleRendererSizeSync)
      visualViewport?.removeEventListener('scroll', scheduleRendererSizeSync)
      clearFocusMotionBlur(mount)
      imageViewerRef.current?.dispose()
      imageViewerRef.current = null
      summonBlackHoleCoreRef.current.forEach((core) => {
        core.geometry.dispose()
        ;(core.material as THREE.Material).dispose()
      })
      summonBlackHoleCoreRef.current = []
      summonBlackHolePhotonRingRef.current.forEach((ring) => {
        ring.geometry.dispose()
        ;(ring.material as THREE.Material).dispose()
      })
      summonBlackHolePhotonRingRef.current = []
      summonBlackHoleStateRef.current = []
      blackHoleLensTarget.dispose()
      blackHoleLensQuad.geometry.dispose()
      blackHoleLensMaterial.dispose()
      summonBlackHoleDistortionRef.current.forEach((distortion) => {
        distortion.geometry.dispose()
        ;(distortion.material as THREE.Material).dispose()
      })
      summonBlackHoleDistortionRef.current = []
      ;[summonBlackHoleBackAccretionRef.current, summonBlackHoleFrontAccretionRef.current].forEach((layers) => {
        layers.forEach((layer) => {
          layer.traverse((object) => {
            if (object instanceof THREE.Mesh) {
              object.geometry.dispose()
              const material = object.material as THREE.MeshBasicMaterial
              material.map?.dispose()
              material.dispose()
            }
          })
        })
      })
      summonBlackHoleBackAccretionRef.current = []
      summonBlackHoleFrontAccretionRef.current = []
      summonBlackHoleFlowRef.current.forEach((flow) => {
        flow.traverse((object) => {
          if (object instanceof THREE.Line) {
            object.geometry.dispose()
            ;(object.material as THREE.Material).dispose()
          }
          if (object instanceof THREE.Points) {
            object.geometry.dispose()
            ;(object.material as THREE.Material).dispose()
          }
        })
      })
      summonBlackHoleFlowRef.current = []
      summonBlackHoleParticlesRef.current = null
      renderer.dispose()
      cometsRef.current.forEach(disposeComet)
      if (stardustRef.current) {
        const system = stardustRef.current
        system.points.geometry.dispose()
        ;(system.points.material as THREE.Material).dispose()
        system.trails.geometry.dispose()
        ;(system.trails.material as THREE.Material).dispose()
        ;(system.bloom.material as THREE.Material).dispose()
        system.texture.dispose()
        stardustRef.current = null
      }
      stardustRenderer.dispose()
      mount.removeChild(stardustRenderer.domElement)
      mount.removeChild(renderer.domElement)
    }
  }, [])

  useEffect(() => {
    const camera = cameraRef.current
    imageViewerRef.current?.dispose()
    imageViewerRef.current = null
    const mount = mountRef.current
    if (!viewerNode || viewerNode.contentType !== 'image' || !viewerNode.imageUrl || !camera || !mount) {
      onViewerLoadStateChangeRef.current?.('idle')
      return
    }

    const viewer = new ImageContentViewer3D(camera, mount)
    imageViewerRef.current = viewer
    focusTransitionRef.current = null
    viewResetRef.current = null
    clearFocusMotionBlur(mountRef.current)
    onViewerLoadStateChangeRef.current?.('loading')
    let current = true
    viewer.load(viewerNode.imageUrl)
      .then(() => {
        if (current) onViewerLoadStateChangeRef.current?.('ready')
      })
      .catch((error: unknown) => {
        console.error('Image viewer texture load failed:', error)
        if (!current) return
        viewer.dispose()
        if (imageViewerRef.current === viewer) imageViewerRef.current = null
        onViewerLoadStateChangeRef.current?.('error')
      })

    return () => {
      current = false
      viewer.dispose()
      if (imageViewerRef.current === viewer) imageViewerRef.current = null
    }
  }, [viewerNode?.id, viewerNode?.imageUrl])

  useEffect(() => {
    if (viewerResetKey > 0) imageViewerRef.current?.reset()
  }, [viewerResetKey])

  useEffect(() => {
    const group = groupRef.current
    if (!group) return
    group.clear()
    nodeMeshesRef.current.clear()
    nodeMeshArrayRef.current = []
    linkObjectsRef.current = []
    selectedEffectsRef.current = []
    contentMarkersRef.current = []
    coreEffectsRef.current = []
    graphDustGeometriesRef.current.forEach((geometry) => geometry.dispose())
    graphDustGeometriesRef.current = []
    graphDustMaterialsRef.current.forEach((material) => material.dispose())
    graphDustMaterialsRef.current = []
    labelSpritesRef.current = []
    relatedHalosRef.current = []
    // Selection-set cache invalidation (item A): cached sets bake
    // this data/layout's positions, so a structural rebuild disposes
    // them all; the selection effect below then rebuilds on demand.
    selectionCacheRef.current.forEach((set) => {
      const disposeCached = (object: THREE.Object3D) => {
        const dots = object.userData.energyDots as THREE.Mesh[] | undefined
        dots?.forEach((dot) => {
          dot.geometry?.dispose()
          ;(dot.material as THREE.Material | undefined)?.dispose()
        })
        if (!(object instanceof THREE.Sprite)) (object as THREE.Mesh).geometry?.dispose()
        ;((object as THREE.Mesh).material as THREE.Material | undefined)?.dispose()
      }
      set.links.forEach(disposeCached)
      set.effects.forEach(disposeCached)
      set.halos.forEach(disposeCached)
    })
    selectionCacheRef.current.clear()
    // Prune cached surfaces for nodes that left the graph. The cache
    // key carries the theme id (see getNodeCelestialSurface) - the
    // alive set must use the SAME key format or every cached surface
    // is judged dead and repainted on every rebuild.
    const aliveThemeId = getActiveCelestialTheme().id
    const aliveSurfaceKeys = new Set(data.nodes.map((node) => `${aliveThemeId}:${node.id}:${node.type}`))
    nodeSurfaceCacheRef.current.forEach((surface, key) => {
      if (!aliveSurfaceKeys.has(key)) {
        surface.map.dispose()
        surface.bumpMap.dispose()
        nodeSurfaceCacheRef.current.delete(key)
      }
    })
    data.nodes.forEach((node) => {
      const isCluster = isClusterNode(node)
      const isSummonNode = node.id === SUMMON_NODE_ID
      const hasContent = isContentNode(node)
      const nodeRadius = getKnowledgeNodeRadius(node)
      const nodeColor = isSummonNode ? summonNodeColors.core : typeColors[node.type]
      // Moon emissive in silver-ice: the full-strength mint type colour
      // dyed the whole body green through the emissive channel even
      // after the albedo was desaturated - the body must glow like
      // bright metal / ice crystal, with only a whisper of the hue.
      const moonEmissiveColor = applyThemeToEmissiveHex(new THREE.Color(nodeColor).lerp(new THREE.Color(0xe9f2ef), 0.68).getHex(), getActiveCelestialTheme())
      // Theme presets retint the BODY layer only: under the stardust
      // recipe the emissive tint becomes the pastel / warm-gold glow
      // version of the node colour. Identity colours (getNodeColor,
      // sidebar, selection accents) never move - only the material
      // tints derived from them here.
      const bodyEmissiveColor = applyThemeToEmissiveHex(nodeColor, getActiveCelestialTheme())
      const geometry = new THREE.SphereGeometry(nodeRadius, isCluster || hasContent ? 48 : 36, isCluster || hasContent ? 32 : 24)
      // Celestial bodies: every non-summon node gets a seeded procedural
      // surface for its type (topic=star, project=planet, resource=moon,
      // website=gas giant, file=ice world). The summon node gets its own
      // one-of-one granulated gold surface (see getSummonNodeSurface).
      const celestialKind = isSummonNode ? undefined : isVoidNode(node) ? 'void' : nodeCelestialKind(node.type)
      const surface = celestialKind ? getNodeCelestialSurface(node, celestialKind) : undefined
      const summonSurface = isSummonNode ? getSummonNodeSurface() : undefined
      const materialParams: THREE.MeshStandardMaterialParameters = isSummonNode
        ? {
            color: 0xffffff, map: summonSurface?.map, bumpMap: summonSurface?.bumpMap, bumpScale: 0.45,
            roughnessMap: summonSurface?.roughnessMap,
            emissive: applyThemeToEmissiveHex(summonNodeColors.core, getActiveCelestialTheme()), emissiveMap: summonSurface?.map, emissiveIntensity: 1.05,
            roughness: 0.95, metalness: 0,
          }
        : celestialKind === 'void'
        ? {
            // Deep void body: the swirl texture carries a faint
            // violet emissive (its own hue, not the type color - the
            // type tint survives only inside the surface's accent
            // arms), low enough to stay mysterious, high enough that
            // the vortex reads at gameplay distance.
            color: 0xffffff, map: surface?.map, bumpMap: surface?.bumpMap, bumpScale: 0.55,
            roughnessMap: surface?.roughnessMap,
            emissive: applyThemeToEmissiveHex(0x5a4fd0, getActiveCelestialTheme()), emissiveMap: surface?.map, emissiveIntensity: 0.62,
            roughness: 0.88, metalness: 0,
          }
        : celestialKind === 'star'
        ? {
            color: 0xffffff, map: surface?.map, bumpMap: surface?.bumpMap, bumpScale: 0.45,
            roughnessMap: surface?.roughnessMap,
            emissive: bodyEmissiveColor, emissiveMap: surface?.map, emissiveIntensity: isCluster ? 1.1 : 1.0,
            roughness: 1, metalness: 0,
          }
        : celestialKind === 'planet'
          ? {
              color: 0xffffff, map: surface?.map, bumpMap: surface?.bumpMap, bumpScale: 0.95,
              roughnessMap: surface?.roughnessMap,
              emissive: bodyEmissiveColor, emissiveMap: surface?.map, emissiveIntensity: 0.55, roughness: 0.95, metalness: 0,
            }
          : celestialKind === 'moon'
            ? {
                // Moons read as dead grey at full roughness: the palette
                // now desaturates most of the way to luminous silver (0.78),
                // the emissive runs in silver-ice, and the material
                // drops to 0.45 roughness so the key light throws a
                // crystalline / metallic sheen across the lit face
                // instead of a matte chalk finish.
                color: 0xffffff, map: surface?.map, bumpMap: surface?.bumpMap, bumpScale: 1.1,
                roughnessMap: surface?.roughnessMap,
                emissive: moonEmissiveColor, emissiveMap: surface?.map, emissiveIntensity: 0.47, roughness: 0.45, metalness: 0,
              }
            : celestialKind === 'gas'
              ? {
                  color: 0xffffff, map: surface?.map, bumpMap: surface?.bumpMap, bumpScale: 0.5,
                  roughnessMap: surface?.roughnessMap,
                  emissive: bodyEmissiveColor, emissiveMap: surface?.map, emissiveIntensity: 0.58, roughness: 0.85, metalness: 0,
                }
              : celestialKind === 'ice'
                ? {
                    color: 0xffffff, map: surface?.map, bumpMap: surface?.bumpMap, bumpScale: 0.65,
                    roughnessMap: surface?.roughnessMap,
                    emissive: bodyEmissiveColor, emissiveMap: surface?.map, emissiveIntensity: 0.5, roughness: 0.55, metalness: 0,
                  }
                : {
                    color: bodyEmissiveColor, emissive: bodyEmissiveColor,
                    emissiveIntensity: isCluster ? 0.85 : hasContent ? 0.6 : 0.48,
                    roughness: hasContent ? 0.38 : 0.5,
                  }
      const material = new THREE.MeshStandardMaterial({
        ...materialParams,
        transparent: false,
        opacity: 1,
        depthTest: true,
        depthWrite: true,
        // Bodies opt OUT of the exp2 fog: at the default camera
        // distance the fog was mixing ~30% of every disc toward the
        // dark background color - a direct, mechanical cause of the
        // "murky, sunk into the backdrop" read. Depth cueing stays
        // with the starfields / nebula, which keep the fog.
        fog: false,
      })
      // Per-kind sheen for the reflection patch below. The body itself is
      // a fully opaque, depth-writing solid: a rear node's label must
      // never bleed through a front body, so solidity comes from real
      // occlusion (opaque pass + depth), not from a near-1 alpha. Only
      // the light layers around the body (atmosphere, corona, halos)
      // stay transparent.
      const reflectionStrength = isSummonNode ? 0.07 : celestialKind === 'star' ? 0.06 : celestialKind === 'ice' ? 0.1 : celestialKind === 'void' ? 0.04 : celestialKind ? 0.08 : 0.2
      const nodeReflectionTime = { value: 0 }
      material.userData.nodeReflectionTime = nodeReflectionTime
      material.onBeforeCompile = (shader) => {
        shader.uniforms.uNodeReflectionTime = nodeReflectionTime
        shader.fragmentShader = shader.fragmentShader.replace(
          'void main() {',
          'uniform float uNodeReflectionTime;\n\nvoid main() {',
        )
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <opaque_fragment>',
          `vec3 nodeSurfaceNormal = normalize( geometryNormal );
            vec3 nodeViewDirection = normalize( geometryViewDir );
            float nodeReflectionTimeValue = uNodeReflectionTime * 0.18;
            vec3 nodeReflectionDirection = normalize( vec3(
              -0.55 + sin( nodeReflectionTimeValue ) * 0.16,
               0.74 + cos( nodeReflectionTimeValue * 0.83 ) * 0.12,
               1.0
            ) );
            float nodeReflectionDot = max( dot( nodeSurfaceNormal, nodeReflectionDirection ), 0.0 );
            float nodeReflectionMask = smoothstep( 0.58, 0.86, nodeReflectionDot );
            nodeReflectionMask = pow( nodeReflectionMask, 1.15 );
            float nodeViewResponse = 0.75 + pow( 1.0 - max( dot( nodeSurfaceNormal, nodeViewDirection ), 0.0 ), 1.6 ) * 0.25;
            // Label-zone dip: the reflection blob lives in the opaque
            // pass, so no renderOrder can lift the label above it - the
            // blob itself must keep out of the disc centre where the
            // label sits. Its centre is also pushed higher (direction
            // above) so the bright pool and its circular edge rest
            // toward the upper limb instead of crossing the text band.
            // Layer contract (docs/layer-contract.md): the dip is FULL
            // (1.0) - inside the label band the light layer is zero by
            // construction, not merely dimmed, so no future reskin can
            // wash the text by retuning this pool.
            float nodeCenterDip = 1.0 - 1.0 * smoothstep( 0.7, 0.97, max( dot( nodeSurfaceNormal, nodeViewDirection ), 0.0 ) );
            float nodeGlassReflection = nodeReflectionMask * nodeViewResponse * nodeCenterDip;
            vec3 nodeReflectionTint = vec3( 0.86, 0.94, 1.0 );
            outgoingLight += nodeReflectionTint * nodeGlassReflection * ${reflectionStrength.toFixed(3)};

            #include <opaque_fragment>`,
        )
      }
      material.customProgramCacheKey = () => `node-body-v5-${isSummonNode ? 'summon' : celestialKind ?? 'legacy'}`
      const mesh = new THREE.Mesh(geometry, material)
      mesh.position.copy(layout.get(node.id) ?? new THREE.Vector3())
      const spinSeed = seedFromString(`${node.id}:spin`)
      mesh.userData = {
        node,
        basePosition: mesh.position.clone(),
        baseVisualScale: 1,
        spinSpeed: isSummonNode ? 0.016 : (0.02 + spinSeed * 0.035) * (spinSeed > 0.5 ? 1 : -1),
        spinPhase: spinSeed * Math.PI * 2,
      }
      mesh.rotation.y = spinSeed * Math.PI * 2
      group.add(mesh)
      nodeMeshesRef.current.set(node.id, mesh)
      // Stardust halo: a clumped cloud of soft motes in the node's own
      // colour rides along with the body (position follows via the
      // core-effects loop; all mote motion is shader-side). Under the
      // stardust theme the motes switch to the J-Pet recipe: colours
      // drawn from the weighted pool (accent / light / white / warm
      // gold) and the white-hot-core sprite gradient.
      const activeTheme = getActiveCelestialTheme()
      const bodyDust = createBodyDust(
        nodeRadius,
        // Theme presets may warm/cool the dust hue (body-layer
        // retint); identity for the default preset. Under stardust
        // the base tint is the node's pastel particle colour.
        activeTheme.stardust
          ? applyStardustToHex(nodeColor, 'particle')
          : shiftColorHue(new THREE.Color(nodeColor), activeTheme.dustHueShift).getHex(),
        `${node.id}:dust`,
        (material) => graphDustMaterialsRef.current.push(material),
        (geometry) => graphDustGeometriesRef.current.push(geometry),
        activeTheme.stardust
          ? stardustDustPool(applyStardustToHex(nodeColor, 'core'), applyStardustToHex(nodeColor, 'particle'))
          : undefined,
      )
      bodyDust.position.copy(mesh.position)
      bodyDust.userData = { nodeId: node.id, markerKind: 'body-dust' }
      coreEffectsRef.current.push(bodyDust)
      group.add(bodyDust)
      // A seeded third of website (gas giant) nodes carry a tilted
      // physical ring instead of the flat content ring - deterministic
      // per node id, identical on every load.
      const hasPlanetRing = node.type === 'website' && Math.floor(seedFromString(`${node.id}:ring`) * 3) === 0
      if (hasContent && hasPlanetRing) {
        const ringWidthSeed = seedFromString(`${node.id}:ring-width`)
        const ringInner = nodeRadius * (1.34 + ringWidthSeed * 0.3)
        const planetRing = new THREE.Mesh(
          new THREE.RingGeometry(ringInner, ringInner + nodeRadius * (0.5 + ringWidthSeed * 0.5), 72),
          makeBackArcOnly(new THREE.MeshBasicMaterial({
            map: gasGiantRingTexture,
            color: new THREE.Color(typeColors[node.type]).lerp(new THREE.Color(0xffffff), 0.25),
            transparent: true,
            opacity: 0.55,
            side: THREE.DoubleSide,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          })),
        )
        planetRing.position.copy(mesh.position)
        const ringSeed = seedFromString(`${node.id}:ring-tilt`)
        planetRing.rotation.set(1.05 + ringSeed * 0.5, ringSeed * 0.8 - 0.4, 0.2)
        planetRing.userData = { nodeId: node.id, markerKind: 'planet-ring', baseOpacity: 0.42, opacityRange: 0.07, speed: 0.3, spin: 0.0011 * (ringSeed > 0.5 ? 1 : -1), followNodeScale: true }
        coreEffectsRef.current.push(planetRing)
        group.add(planetRing)
      }
      if (hasContent) {
        if (!hasPlanetRing) {
          // De-lollipop: the old always-on, camera-facing outline ring
          // around every content ball was the single biggest "candy on a
          // stick" cue - a perfect uniform circle stamped on each body.
          // The ring now exists ONLY as hover / selection feedback
          // (idleHidden: the selection-state effect keeps its opacity at
          // 0 until the node is hovered, focused or selected).
          const ring = new THREE.Mesh(
            new THREE.RingGeometry(nodeRadius + 0.12, nodeRadius + 0.17, 48),
            makeHaloMaterial(typeColors[node.type], 0),
          )
          ring.position.copy(mesh.position)
          ring.userData = { nodeId: node.id, markerKind: 'content-ring', idleHidden: true, baseOpacity: 0, opacityRange: 0, baseScale: 1, scaleRange: 0.035, faceCamera: true }
          contentMarkersRef.current.push(ring)
          group.add(ring)
        }
        const flare = new THREE.Sprite(new THREE.SpriteMaterial({
          map: starFlareTexture,
          color: typeColors[node.type],
          opacity: 0.16,
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }))
        flare.position.copy(mesh.position)
        // The glow hugs the body (scales with the node's own radius and
        // falls off softly) instead of the old fixed 1.02-unit disc that
        // dwarfed small bodies and read as a stamped halo.
        flare.scale.setScalar(nodeRadius * 2.3)
        flare.userData = { nodeId: node.id, markerKind: 'content-flare', baseOpacity: 0.09, opacityRange: 0.04, baseScale: nodeRadius * 2.3, scaleRange: nodeRadius * 0.16, faceCamera: true }
        contentMarkersRef.current.push(flare)
        group.add(flare)
      } else if (isCluster) {
        // Halo slimming: the old three stacked glow spheres
        // (clusterGlow / innerGlow / outerGlow) plus a second orbit ring
        // and a flare are replaced by ONE corona sprite; a single orbit
        // ring with its satellite dots remains as the cluster's ring.
        const corona = new THREE.Sprite(new THREE.SpriteMaterial({
          map: softDiscTexture,
          color: typeColors[node.type],
          opacity: 0.16,
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }))
        corona.position.copy(mesh.position)
        corona.scale.setScalar(nodeRadius * 3.6)
        corona.userData = { nodeId: node.id, markerKind: 'star-corona', baseOpacity: 0.15, opacityRange: 0.05, speed: 0.33, faceCamera: true, distanceAware: true }
        coreEffectsRef.current.push(corona)
        group.add(corona)
        // De-lollipop: the perfect tilted core ring plus four evenly
        // spaced dots on a fixed 1.24 orbit read as a ring stamped
        // around the star. Replaced by an irregular debris swarm -
        // seeded motes at varied radii, sizes, opacities and slight
        // out-of-plane offsets, so the cluster reads as a star with
        // orbiting rubble, not a candy on a ring.
        const orbit = new THREE.Object3D()
        orbit.position.copy(mesh.position)
        orbit.rotation.set(0.9, 0.18, 0.2)
        orbit.userData = { nodeId: node.id, orbit: true, speed: 0.0032, tiltDrift: 0.00015 }
        Array.from({ length: 9 }).forEach((_, dotIndex) => {
          const dotSeed = seedFromString(`${node.id}:orbit-dust:${dotIndex}`)
          const dot = new THREE.Mesh(
            new THREE.SphereGeometry(0.016 + dotSeed * 0.034, 8, 6),
            new THREE.MeshBasicMaterial({
              color: typeColors[node.type],
              transparent: true,
              opacity: 0.22 + dotSeed * 0.3,
              blending: THREE.AdditiveBlending,
              depthWrite: false,
            }),
          )
          const angle = dotSeed * Math.PI * 2 + (dotIndex / 9) * Math.PI * 2
          const orbitRadius = nodeRadius * (1.55 + dotSeed * 0.65)
          dot.position.set(
            Math.cos(angle) * orbitRadius,
            Math.sin(angle) * orbitRadius,
            (dotSeed - 0.5) * nodeRadius * 0.5,
          )
          orbit.add(dot)
        })
        coreEffectsRef.current.push(orbit)
        group.add(orbit)
      }
      if (!isSummonNode && celestialKind === 'moon' && seedFromString(`${node.id}:companion`) < 0.25) {
        // A seeded minority of moons get ONE small companion body -
        // an instant silhouette difference from across the graph.
        const companion = new THREE.Mesh(
          new THREE.SphereGeometry(nodeRadius * 0.3, 18, 12),
          new THREE.MeshStandardMaterial({
            color: 0xffffff, map: surface?.map, bumpMap: surface?.bumpMap, bumpScale: 0.75,
            roughnessMap: surface?.roughnessMap,
            emissive: bodyEmissiveColor, emissiveMap: surface?.map, emissiveIntensity: 0.42,
            roughness: 1, metalness: 0, transparent: false, opacity: 1, fog: false,
          }),
        )
        companion.position.copy(mesh.position)
        companion.userData = {
          nodeId: node.id, markerKind: 'moon-companion',
          offsetX: nodeRadius * 2.05, offsetY: nodeRadius * 0.85,
          baseOpacity: 1, opacityRange: 0, speed: 0.4,
        }
        coreEffectsRef.current.push(companion)
        group.add(companion)
      }
      if (!isSummonNode && celestialKind === 'planet') {
        // Project worlds get the same thin fresnel atmosphere family as
        // the summon planets (type color as the atmosphere color).
        const atmosphere = new THREE.Mesh(
          new THREE.SphereGeometry(nodeRadius * 1.04, 32, 20),
          createSummonAtmosphereMaterial(new THREE.Color(getActiveCelestialTheme().stardust ? applyStardustToHex(nodeColor, 'halo') : nodeColor), 0.28),
        )
        atmosphere.position.copy(mesh.position)
        atmosphere.userData = { nodeId: node.id, markerKind: 'node-atmosphere', baseOpacity: 0, opacityRange: 0, followNodeScale: true }
        coreEffectsRef.current.push(atmosphere)
        group.add(atmosphere)
      }
      if (!isSummonNode && celestialKind === 'star' && !isCluster) {
        const starGlow = new THREE.Sprite(new THREE.SpriteMaterial({
          map: softDiscTexture,
          color: typeColors[node.type],
          opacity: 0.13,
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }))
        starGlow.position.copy(mesh.position)
        starGlow.scale.setScalar(nodeRadius * 2.7)
        starGlow.userData = { nodeId: node.id, markerKind: 'star-glow', baseOpacity: 0.11, opacityRange: 0.04, speed: 0.4, faceCamera: true, distanceAware: true }
        coreEffectsRef.current.push(starGlow)
        group.add(starGlow)
      }
      if (isSummonNode) {
        // Layered corona: two soft-disc shells breathing at different
        // rates (inner faster/brighter, outer slower/wider) so the summon
        // star visibly pulses like nothing else on the graph.
        const summonCoronaInner = new THREE.Sprite(new THREE.SpriteMaterial({
          map: softDiscTexture,
          color: summonNodeColors.core,
          opacity: 0.16,
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }))
        summonCoronaInner.position.copy(mesh.position)
        summonCoronaInner.scale.setScalar(nodeRadius * 3.4)
        summonCoronaInner.userData = { nodeId: node.id, baseOpacity: 0.15, opacityRange: 0.055, speed: 0.55, faceCamera: true, distanceAware: true }
        coreEffectsRef.current.push(summonCoronaInner)
        group.add(summonCoronaInner)
        const summonCoronaOuter = new THREE.Sprite(new THREE.SpriteMaterial({
          map: softDiscTexture,
          color: summonNodeColors.outerGlow,
          opacity: 0.08,
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }))
        summonCoronaOuter.position.copy(mesh.position)
        summonCoronaOuter.scale.setScalar(nodeRadius * 5.4)
        summonCoronaOuter.userData = { nodeId: node.id, baseOpacity: 0.07, opacityRange: 0.03, speed: 0.21, faceCamera: true, distanceAware: true }
        coreEffectsRef.current.push(summonCoronaOuter)
        group.add(summonCoronaOuter)
        // One fine orbit dust ring - speckled motes, not a solid band.
        const summonDustRing = new THREE.Mesh(
          new THREE.RingGeometry(0.78, 1.06, 96),
          makeBackArcOnly(new THREE.MeshBasicMaterial({
            map: summonDustRingTexture,
            color: summonNodeColors.core,
            transparent: true,
            opacity: 0.4,
            side: THREE.DoubleSide,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          })),
        )
        summonDustRing.position.copy(mesh.position)
        summonDustRing.rotation.set(0.92, 0.24, 0.18)
        summonDustRing.userData = { nodeId: node.id, baseOpacity: 0.3, opacityRange: 0.05, speed: 0.34, spin: 0.0016 }
        coreEffectsRef.current.push(summonDustRing)
        group.add(summonDustRing)
        ;[
          { radius: 0.74, width: 0.022, rotation: [0.92, 0.24, 0.18], speed: 0.0012, opacity: 0.2 },
          { radius: 0.88, width: 0.014, rotation: [1.18, -0.42, 0.62], speed: -0.0008, opacity: 0.13 },
        ].forEach((ringConfig) => {
          const summonRing = new THREE.Mesh(
            new THREE.RingGeometry(ringConfig.radius, ringConfig.radius + ringConfig.width, 80),
            makeBackArcOnly(makeHaloMaterial(summonNodeColors.core, ringConfig.opacity)),
          )
          summonRing.position.copy(mesh.position)
          summonRing.rotation.set(ringConfig.rotation[0], ringConfig.rotation[1], ringConfig.rotation[2])
          summonRing.userData = { nodeId: node.id, baseOpacity: ringConfig.opacity * 0.62, opacityRange: ringConfig.opacity * 0.16, speed: 0.34, spin: ringConfig.speed }
          coreEffectsRef.current.push(summonRing)
          group.add(summonRing)
        })
      }
      const label = new THREE.Sprite(new THREE.SpriteMaterial({
        map: createNodeLabelTexture(node.title),
        transparent: true,
        opacity: 0,
        depthTest: true,
        depthWrite: false,
      }))
      label.position.copy(mesh.position)
      label.renderOrder = 44
      const labelWidth = nodeRadius * (isCluster ? 2.55 : 2.22)
      const labelHeight = nodeRadius * (isCluster ? 1.26 : 1.08)
      label.scale.set(labelWidth, labelHeight, 1)
      label.visible = false
      label.userData = {
        nodeId: node.id,
        nodeRadius,
        isCluster,
        baseWidth: labelWidth,
        baseHeight: labelHeight,
        nodeMesh: mesh,
        anchorPosition: mesh.position.clone(),
      }
      labelSpritesRef.current.push(label)
      group.add(label)
    })
    nodeMeshArrayRef.current = [...nodeMeshesRef.current.values()]
  }, [data, layout, softDiscTexture, gasGiantRingTexture])

  // Selection layer: everything that depends on selectedId lives
  // here, NOT in the structure build above. The structure (bodies,
  // surfaces, labels, dust, markers) is selection-independent and
  // builds once per data/layout change; a selection change used to
  // re-run that whole build (seconds of JS per click). This effect
  // owns the small selection-only set: related link highlights, the
  // selected node's halo / wake flare / ring, related halos, and the
  // content-flare texture swap. It is declared after the structure
  // effect so a data change rebuilds the structure first, then this
  // layer re-applies on top.
  // Item A (v1.2.1): the set is built at most once per node per
  // data/layout and cached; switching selection only detaches the old
  // set into the cache and attaches the new one — no geometry or
  // material construction remains on the click path.
  useEffect(() => {
    const group = groupRef.current
    if (!group) return
    const detachObject = (object: THREE.Object3D) => {
      const dots = object.userData.energyDots as THREE.Mesh[] | undefined
      dots?.forEach((dot) => group.remove(dot))
      group.remove(object)
    }
    linkObjectsRef.current.forEach(detachObject)
    linkObjectsRef.current = []
    selectedEffectsRef.current.forEach(detachObject)
    selectedEffectsRef.current = []
    relatedHalosRef.current.forEach(detachObject)
    relatedHalosRef.current = []
    // Content-flare texture: the selected node's flare wears the soft
    // disc, every other node's the star flare (the structure build
    // creates them all with the star flare; opacity is state-driven
    // per frame by the loops, only the texture is selection-owned).
    contentMarkersRef.current.forEach((object) => {
      if (object.userData.markerKind !== 'content-flare') return
      const material = (object as THREE.Sprite).material as THREE.SpriteMaterial
      const target = selectedId && object.userData.nodeId === selectedId ? softDiscTexture : starFlareTexture
      if (material.map !== target) material.map = target
    })
    if (!selectedId) return
    const cachedSelection = selectionCacheRef.current.get(selectedId)
    if (cachedSelection) {
      // Re-attach verbatim; only the link intro clocks restart, so
      // the draw-in / energy-dot animation replays exactly as it did
      // on the set's first build.
      const nowSeconds = performance.now() * 0.001
      cachedSelection.links.forEach((object) => {
        object.userData.createdAt = nowSeconds
        const dots = object.userData.energyDots as THREE.Mesh[] | undefined
        dots?.forEach((dot) => group.add(dot))
        group.add(object)
      })
      cachedSelection.effects.forEach((object) => group.add(object))
      cachedSelection.halos.forEach((object) => group.add(object))
      linkObjectsRef.current = cachedSelection.links
      selectedEffectsRef.current = cachedSelection.effects
      relatedHalosRef.current = cachedSelection.halos
      return
    }
    const buildingSelection = {
      links: [] as THREE.Object3D[],
      effects: [] as THREE.Object3D[],
      halos: [] as THREE.Object3D[],
    }
    linkObjectsRef.current = buildingSelection.links
    selectedEffectsRef.current = buildingSelection.effects
    relatedHalosRef.current = buildingSelection.halos
    selectionCacheRef.current.set(selectedId, buildingSelection)
    const blackHoleNode = data.nodes.find(isBlackHoleNode)
    const blackHoleCenter = blackHoleNode ? layout.get(blackHoleNode.id) : undefined
    const relatedIds = getRelatedIds(data, selectedId)
    data.links.forEach((link) => {
      const source = layout.get(link.source)
      const target = layout.get(link.target)
      if (!source || !target) return
      const related = selectedId && (link.source === selectedId || link.target === selectedId)
      if (!related) return
      const start = link.source === selectedId ? source : target
      const end = link.source === selectedId ? target : source
      const curve = createBlackHoleLinkCurve(start, end, blackHoleCenter)
      const points = curve.getPoints(34)
      const geometry = new THREE.BufferGeometry().setFromPoints(points)
      if (blackHoleCenter && blackHoleEffectFlags.enableBlackHoleFade) {
        const colors = new Float32Array(points.length * 3)
        const lineColor = new THREE.Color(0xaed2ff)
        points.forEach((point, index) => {
          const fade = getBlackHoleFade(point, blackHoleCenter)
          colors.set([lineColor.r * fade, lineColor.g * fade, lineColor.b * fade], index * 3)
        })
        geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
      }
      const materialLine = new THREE.LineBasicMaterial({
        color: 0xaed2ff,
        vertexColors: !!(blackHoleCenter && blackHoleEffectFlags.enableBlackHoleFade),
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
      const line = new THREE.Line(geometry, materialLine)
      line.geometry.setDrawRange(0, 2)
      line.userData = {
        baseOpacity: 0.48,
        createdAt: performance.now() * 0.001,
        drawRange: true,
        pointCount: points.length,
        blackHoleCenter,
      }
      linkObjectsRef.current.push(line)
      group.add(line)
      const glow = new THREE.Mesh(
        new THREE.TubeGeometry(curve, 22, 0.034, 8, false),
        new THREE.MeshBasicMaterial({
          color: 0x9ec8ff,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      )
      glow.userData = {
        baseOpacity: 0.22,
        createdAt: line.userData.createdAt,
      }
      linkObjectsRef.current.push(glow)
      group.add(glow)
      const dots = [0.09, 0.052].map((radius, dotIndex) => {
        const dot = new THREE.Mesh(
          new THREE.SphereGeometry(radius, 10, 8),
          new THREE.MeshBasicMaterial({
            color: dotIndex === 0 ? 0xf2f8ff : 0xbad8ff,
            transparent: true,
            opacity: 0,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          }),
        )
        dot.visible = false
        group.add(dot)
        return dot
      })
      const carrier = new THREE.Object3D()
      carrier.userData = {
        baseOpacity: 0,
        createdAt: line.userData.createdAt,
        curve,
        blackHoleCenter,
        energyDots: dots,
        energyOffset: Math.random() * 0.16,
      }
      linkObjectsRef.current.push(carrier)
      group.add(carrier)
    })
    data.nodes.forEach((node) => {
      if (node.id !== selectedId && !relatedIds.has(node.id)) return
      const mesh = nodeMeshesRef.current.get(node.id)
      if (!mesh) return
      const nodeRadius = getKnowledgeNodeRadius(node)
      if (node.id === selectedId) {
        const color = getNodeColor(node)
        // Selection feedback, sized RELATIVE to the node body. The old
        // set used absolute radii (a 1.02 halo sphere and two rings at
        // 0.76-1.13 with a 0.72 pulse range) around bodies of radius
        // 0.28-0.74: the two fat concentric rings swept out to ~4x the
        // body radius and washed straight over neighbouring nodes and
        // their labels - the "block that covers the text" on device.
        // Now: a modest halo shell hugging the body, a soft flare at
        // body scale, and ONE thin ring sitting on the silhouette.
        // Contract shell (makeHaloShellMaterial): rim-only fresnel,
        // so the selection glow can never become a filled plate over
        // a neighbour's label. baseOpacity drives the rim peak.
        const halo = new THREE.Mesh(new THREE.SphereGeometry(nodeRadius * 1.3, 28, 18), makeHaloShellMaterial(color, 0.5))
        halo.position.copy(mesh.position)
        halo.userData = { nodeId: node.id, baseOpacity: 0.5, baseScale: 1, scaleRange: 0.05, speed: 0.75, fade: 0.25 }
        selectedEffectsRef.current.push(halo)
        group.add(halo)
        const wakeFlare = new THREE.Sprite(new THREE.SpriteMaterial({
          map: softDiscTexture,
          color,
          opacity: 0.22,
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }))
        wakeFlare.position.copy(mesh.position)
        wakeFlare.scale.setScalar(nodeRadius * 2.5)
        wakeFlare.userData = { nodeId: node.id, baseOpacity: 0.2, baseScale: nodeRadius * 2.4, scaleRange: nodeRadius * 0.14, speed: 0.62, fade: 0.42, faceCamera: true }
        selectedEffectsRef.current.push(wakeFlare)
        group.add(wakeFlare)
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(nodeRadius * 1.09, nodeRadius * 1.17, 64),
          makeHaloMaterial(color, 0.5),
        )
        ring.position.copy(mesh.position)
        ring.userData = {
          nodeId: node.id,
          baseOpacity: 0.5,
          baseScale: 1,
          scaleRange: 0.03,
          speed: 0.6,
          fade: 0.18,
          faceCamera: true,
        }
        selectedEffectsRef.current.push(ring)
        group.add(ring)
      } else {
        // Contract shell at a PROPORTIONAL radius: the fixed 0.56 /
        // 0.72 / 0.96 world radii were the isolated culprit - a small
        // node wore a translucent plate 1.6x its own diameter, and the
        // plate washed any label it drifted behind. Rim-only fresnel
        // at 1.45x the body keeps the "related" read as a soft limb
        // ring and contributes ~0 across every label band.
        const relatedHalo = new THREE.Mesh(new THREE.SphereGeometry(nodeRadius * 1.3, 24, 16), makeHaloShellMaterial(typeColors[node.type], 0.5))
        relatedHalo.position.copy(mesh.position)
        relatedHalo.userData = { nodeId: node.id }
        relatedHalosRef.current.push(relatedHalo)
        group.add(relatedHalo)
      }
    })
  }, [data, layout, selectedId, softDiscTexture, starFlareTexture])

  type SummonStarStateFlags = {
    resolved: boolean
    clearing: boolean
    inactive: boolean
    holding: boolean
    armed: boolean
    isSelected: boolean
  }
  type SummonStarRecord = {
    id: string
    root: THREE.Group
    core: THREE.Mesh
    atmosphereMaterial: THREE.ShaderMaterial
    aura: THREE.Sprite
    dust: THREE.Points
    dustColor: number
    auraMaterial: THREE.SpriteMaterial
    motes: THREE.Sprite[]
    palette: (typeof summonStarPalettes)[number]
    paletteIndex: number
    phase: number
    size: number
    visualSeed: number
    stateKey: string
    selectedChildren?: THREE.Object3D[]
    ripple?: THREE.Sprite
    holdChildren?: THREE.Object3D[]
    glowFlare?: THREE.Sprite
    resolvedChildren?: THREE.Object3D[]
    resolvedFor?: number
  }
  const summonStarRecordsRef = useRef(new Map<string, SummonStarRecord>())

  const applySummonRenderOrder = (object: THREE.Object3D) => {
    object.traverse((child) => {
      if (!(child instanceof THREE.Mesh || child instanceof THREE.Sprite || child instanceof THREE.Line)) return
      child.renderOrder = child.userData.role === 'core'
        ? 20
        : child.userData.role === 'resolvedLabel'
          ? 38
          : child.userData.role === 'summonSelectedCorona'
            ? 32
            : child.userData.role === 'summonSelectedStarburst'
              ? 33
              : child.userData.role === 'summonSelectedDust'
                ? 34
                : child.userData.role === 'summonSelectionRipple'
                  ? 35
                  : 30
    })
  }

  const summonStateColors = (flags: SummonStarStateFlags, palette: (typeof summonStarPalettes)[number]) => ({
    glowColor: flags.inactive ? 0xc0b59c : flags.holding ? 0xffd48a : flags.armed ? 0xffba5d : palette.glow,
    haloColor: flags.inactive ? 0xd8ceb3 : flags.holding ? 0xffe9bc : flags.armed ? 0xffd48a : palette.halo,
    coreEmissiveIntensity: flags.inactive ? 0.45 : flags.holding ? 0.88 : flags.armed ? 1.18 : flags.isSelected ? 1.22 : 1.16,
  })

  const createSummonCoreMaterial = (
    surfaceTexture: (typeof summonCelestialTextures)[number],
    flags: SummonStarStateFlags,
    palette: (typeof summonStarPalettes)[number],
  ) => {
    const { glowColor, haloColor, coreEmissiveIntensity } = summonStateColors(flags, palette)
    const coreColor = flags.inactive ? 0x7f7f88 : flags.holding ? 0xfff1bf : flags.armed ? 0xffe0a3 : palette.core
    // Matte planet, not a glass marble: no transmission / clearcoat /
    // iridescence, high roughness, and relief from the seeded bump map.
    // The day/night split is done in the shader patch below (crisper
    // terminator, no more pow25 mirror highlight); the limb glow moved
    // out into the atmosphere shell added after the core.
    const coreMaterial = new THREE.MeshStandardMaterial({
      map: surfaceTexture.map,
      bumpMap: surfaceTexture.bumpMap,
      bumpScale: 1.7,
      roughnessMap: surfaceTexture.roughnessMap,
      color: flags.inactive ? coreColor : 0xffffff,
      emissive: glowColor,
      // Terrain-mapped emissive, same as the main-graph bodies: the
      // state glow follows the surface relief instead of veiling the
      // whole disc in one flat luminous wash. A flat emissive (no
      // emissiveMap) is what made these opaque, depth-writing solids
      // READ as translucent glass bubbles on device - the body
      // itself never had an alpha source (transparent: false,
      // opacity 1, depthWrite on, no alpha in the shader patch),
      // and rear stars / numerals already occluded against it.
      emissiveMap: surfaceTexture.map,
      emissiveIntensity: coreEmissiveIntensity,
      roughness: 0.94,
      metalness: 0,
      transparent: false,
      opacity: 1,
      depthWrite: true,
      fog: false,
    })
    const rimColor = new THREE.Color(haloColor)
    coreMaterial.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
          // Strong day/night shaping: a narrow terminator band and a deep
          // night side give the sphere readable volume at any distance,
          // not just up close.
          float summonLight = dot(normalize(normal), normalize(vec3(-0.46, 0.58, 0.72)));
          float summonDay = smoothstep(-0.22, 0.42, summonLight);
          diffuseColor.rgb *= mix(vec3(0.33, 0.35, 0.46), vec3(1.66, 1.62, 1.52), summonDay);`,
      )
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
          // The state emissive is modulated by the terrain albedo so the
          // surface relief stays readable instead of being veiled by a
          // flat glow (state colors and intensities themselves unchanged),
          // and by the day factor so the night side sinks instead of
          // glowing as a flat disc. Redesign floors: the old modulation
          // (0.5 + 0.62 * luma, night 0.62) multiplied an already dark
          // texture down to a fraction of itself - the body vanished
          // and only the rim shell remained. Floors are raised so the
          // terrain carries the disc at every distance.
          totalEmissiveRadiance *= 0.74 + 0.38 * dot(diffuseColor.rgb, vec3(0.3333));
          totalEmissiveRadiance *= mix(0.72, 1.14, summonDay);
          float summonRim = pow(1.0 - clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0), 3.6);
          float summonTranslucency = pow(1.0 - abs(summonLight), 2.4);
          totalEmissiveRadiance += vec3(${rimColor.r.toFixed(4)}, ${rimColor.g.toFixed(4)}, ${rimColor.b.toFixed(4)}) * (summonRim * 0.17 + summonTranslucency * 0.045);`,
      )
    }
    return { material: coreMaterial, coreEmissiveIntensity }
  }

  const buildSummonSelectedChildren = (record: SummonStarRecord, haloColor: number): THREE.Object3D[] => {
    const { palette, phase, size } = record
    const children: THREE.Object3D[] = []
    const energyCorona = new THREE.Sprite(new THREE.SpriteMaterial({
      map: selectedCoronaTexture,
      color: haloColor,
      opacity: 0.59,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
    }))
    const energyCoronaScaleX = size * 5.18
    const energyCoronaScaleY = size * 4.82
    energyCorona.scale.set(energyCoronaScaleX, energyCoronaScaleY, 1)
    energyCorona.userData = {
      role: 'summonSelectedCorona',
      baseScaleX: energyCoronaScaleX,
      baseScaleY: energyCoronaScaleY,
      baseOpacity: 0.59,
      rotationOffset: phase * 0.08,
      rotationSpeed: 0.014,
    }
    children.push(energyCorona)

    const starburst = new THREE.Sprite(new THREE.SpriteMaterial({
      map: selectedStarburstTexture,
      color: palette.particle,
      opacity: 0.45,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
    }))
    const starburstScaleX = size * 4.35
    const starburstScaleY = size * 4.08
    starburst.scale.set(starburstScaleX, starburstScaleY, 1)
    starburst.userData = {
      role: 'summonSelectedStarburst',
      baseScaleX: starburstScaleX,
      baseScaleY: starburstScaleY,
      baseOpacity: 0.45,
      rotationOffset: phase * 0.12,
    }
    children.push(starburst)

    Array.from({ length: 11 }).forEach((_, dustIndex) => {
      const dust = new THREE.Sprite(new THREE.SpriteMaterial({
        map: softDiscTexture,
        color: dustIndex % 3 === 0 ? palette.particle : haloColor,
        opacity: 0.22 + (dustIndex % 2) * 0.04,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthTest: false,
        depthWrite: false,
      }))
      const angle = phase * 0.17 + dustIndex * 1.83 + Math.sin(dustIndex * 1.9) * 0.32
      const baseScale = size * (0.057 + (dustIndex % 3) * 0.015)
      const outerRadius = size * (2.05 + (dustIndex % 4) * 0.18)
      const innerRadius = size * (1.16 + (dustIndex % 3) * 0.12)
      dust.position.set(Math.cos(angle) * outerRadius, Math.sin(angle) * outerRadius * (0.82 + (dustIndex % 2) * 0.08), 0.42)
      dust.scale.setScalar(baseScale)
      dust.userData = {
        role: 'summonSelectedDust',
        angle,
        ellipse: 0.78 + (dustIndex % 2) * 0.08,
        outerRadius,
        innerRadius,
        depth: dustIndex % 2 === 0 ? 0.5 : -0.2,
        baseScale,
        baseOpacity: 0.22 + (dustIndex % 2) * 0.04,
        speed: 0.12 + (dustIndex % 3) * 0.035,
        duration: 5.6 + (dustIndex % 4) * 0.65,
        offset: dustIndex * 0.79,
      }
      children.push(dust)
    })
    return children
  }

  const buildSummonRipple = (record: SummonStarRecord, haloColor: number): THREE.Sprite => {
    const ripple = new THREE.Sprite(new THREE.SpriteMaterial({
      map: selectedCoronaTexture,
      color: haloColor,
      opacity: 0.48,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
    }))
    const rippleScale = record.size * 2.1
    ripple.scale.setScalar(rippleScale)
    ripple.userData = {
      role: 'summonSelectionRipple',
      baseScale: rippleScale,
      baseOpacity: 0.48,
      duration: 0.62,
      createdAt: performance.now() * 0.001,
    }
    return ripple
  }

  const buildSummonHoldChildren = (record: SummonStarRecord): THREE.Object3D[] => {
    const { palette, phase, size } = record
    const children: THREE.Object3D[] = []
    const companion = new THREE.Sprite(new THREE.SpriteMaterial({
      map: softDiscTexture,
      color: palette.particle,
      opacity: 0.24,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }))
    companion.position.set(Math.sin(phase) * 0.58, Math.cos(phase * 1.7) * 0.42, 0)
    companion.scale.setScalar(0.42)
    companion.userData = { role: 'holdingParticle' }
    children.push(companion)

    const holdOrbit = new THREE.Object3D()
    holdOrbit.userData = { role: 'holdParticles', speed: 0.022 }
    Array.from({ length: 24 }).forEach((_, particleIndex) => {
      const particle = new THREE.Sprite(new THREE.SpriteMaterial({
        map: softDiscTexture,
        color: particleIndex % 3 === 0 ? 0xfff3ce : palette.particle,
        opacity: 0.66,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }))
      const angle = phase + particleIndex * 2.399 + Math.sin(particleIndex * 1.7) * 0.32
      const radius = size + 0.8 + (particleIndex % 6) * 0.13
      const baseScale = 0.115 + (particleIndex % 5) * 0.018
      particle.position.set(Math.cos(angle) * radius, Math.sin(angle) * radius * (0.68 + (particleIndex % 4) * 0.08), 0.04)
      particle.scale.setScalar(baseScale)
      particle.userData = {
        role: 'holdParticle',
        angle,
        radius,
        baseScale,
        speed: 1.15 + (particleIndex % 7) * 0.18,
        squeeze: 0.74 + (particleIndex % 5) * 0.035,
        ellipse: 0.68 + (particleIndex % 4) * 0.08,
        offset: phase + particleIndex * 0.61,
      }
      holdOrbit.add(particle)
    })
    children.push(holdOrbit)

    Array.from({ length: 7 }).forEach((_, gleamIndex) => {
      const gleam = new THREE.Sprite(new THREE.SpriteMaterial({
        map: starFlareTexture,
        color: gleamIndex % 2 === 0 ? 0xfff0bd : 0xcfeeff,
        opacity: 0.26,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }))
      const angle = phase + gleamIndex * 0.91
      const radius = size + 0.62 + (gleamIndex % 3) * 0.16
      gleam.position.set(Math.cos(angle) * radius, Math.sin(angle) * radius * 0.72, 0.16)
      gleam.scale.setScalar(0.28 + (gleamIndex % 3) * 0.07)
      gleam.userData = {
        role: 'holdGleam',
        angle,
        radius,
        baseScale: 0.28 + (gleamIndex % 3) * 0.07,
        speed: 1.4 + gleamIndex * 0.12,
      }
      children.push(gleam)
    })

    Array.from({ length: 8 }).forEach((_, tendrilIndex) => {
      const angle = phase + tendrilIndex * 0.785 + Math.sin(tendrilIndex) * 0.18
      const outer = size + 1.25 + (tendrilIndex % 3) * 0.18
      const inner = size * 0.28
      const tendrilGeometry = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(Math.cos(angle) * outer, Math.sin(angle) * outer * 0.76, 0.03),
        new THREE.Vector3(Math.cos(angle + 0.22) * (outer * 0.55), Math.sin(angle + 0.22) * (outer * 0.42), 0.06),
        new THREE.Vector3(Math.cos(angle + 0.5) * inner, Math.sin(angle + 0.5) * inner, 0.1),
      ])
      const tendril = new THREE.Line(tendrilGeometry, new THREE.LineBasicMaterial({
        color: tendrilIndex % 2 === 0 ? 0xffe7b0 : palette.particle,
        transparent: true,
        opacity: 0.28,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }))
      tendril.userData = { role: 'holdTendril', speed: 0.006 + tendrilIndex * 0.0015, offset: tendrilIndex * 0.73 }
      children.push(tendril)
    })
    return children
  }

  const buildSummonGlowFlare = (record: SummonStarRecord, haloColor: number, flags: SummonStarStateFlags): THREE.Sprite => {
    const baseOpacity = flags.inactive ? 0.12 : flags.holding ? 0.78 : 0.68
    const baseScale = (flags.inactive ? 1.15 : flags.holding ? 2.35 : 2.5) + record.visualSeed * 0.18
    const flare = new THREE.Sprite(new THREE.SpriteMaterial({
      map: softDiscTexture,
      color: haloColor,
      opacity: baseOpacity,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }))
    flare.scale.setScalar(baseScale)
    flare.userData = {
      role: 'coreGlow',
      baseOpacity,
      baseScaleX: baseScale,
      baseScaleY: baseScale,
      speed: 0.84,
    }
    return flare
  }

  const buildSummonResolvedChildren = (record: SummonStarRecord, star: SummonStar, haloColor: number): THREE.Object3D[] => {
    const { palette, phase, size } = record
    const children: THREE.Object3D[] = []
    const resolved = star.status === 'resolved'
    const clearing = star.status === 'clearing'
    const resolvedAge = star.resolvedAt ? Math.max(0, (performance.now() - star.resolvedAt) / 1000) : 99
    const ringRadius = size + 0.18
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(ringRadius, ringRadius + 0.025, 64),
      makeHaloMaterial(haloColor, 0.16),
    )
    ring.userData = {
      role: 'resolvedRing',
      baseOpacity: 0.16,
    }
    ring.rotation.z = phase
    children.push(ring)

    const emberRing = new THREE.Mesh(
      new THREE.RingGeometry(size + 0.32, size + 0.345, 48),
      makeHaloMaterial(0xd6c49d, 0.12),
    )
    emberRing.userData = { role: 'resolvedRing' }
    emberRing.rotation.z = -phase * 0.4
    children.push(emberRing)
    if (resolved && resolvedAge < 0.82) {
      ;[0, 0.12].forEach((delay, waveIndex) => {
        const shockwave = new THREE.Mesh(
          new THREE.RingGeometry(0.58 + waveIndex * 0.18, 0.82 + waveIndex * 0.24, 88),
          makeHaloMaterial(waveIndex === 0 ? 0xffdc92 : 0x9be8ff, waveIndex === 0 ? 0.64 : 0.38),
        )
        shockwave.userData = { role: 'shockwave', createdAt: star.resolvedAt, delay }
        children.push(shockwave)
      })
      Array.from({ length: 16 }).forEach((_, burstIndex) => {
        const angle = phase + burstIndex * 2.399 + Math.sin(burstIndex * 1.3) * 0.18
        const distance = size * (0.95 + (burstIndex % 7) * 0.16)
        const spark = new THREE.Sprite(new THREE.SpriteMaterial({
          map: softDiscTexture,
          color: burstIndex % 4 === 0 ? 0xffe2aa : palette.particle,
          opacity: 0.7,
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }))
        const baseX = Math.cos(angle) * distance
        const baseY = Math.sin(angle) * distance
        spark.position.set(baseX, baseY, 0.08)
        spark.scale.setScalar(0.13 + (burstIndex % 6) * 0.026)
        spark.userData = { role: 'burstSpark', createdAt: star.resolvedAt, angle, speed: 2.1 + (burstIndex % 7) * 0.28, baseX, baseY }
        children.push(spark)
        if (burstIndex % 4 === 0) {
          const streakGeometry = new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(Math.cos(angle) * distance * 0.72, Math.sin(angle) * distance * 0.72, 0.06),
            new THREE.Vector3(Math.cos(angle) * distance * 1.72, Math.sin(angle) * distance * 1.72, 0.06),
          ])
          const streak = new THREE.Line(streakGeometry, new THREE.LineBasicMaterial({
            color: burstIndex % 4 === 0 ? 0xffe2aa : palette.particle,
            transparent: true,
            opacity: 0.42,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          }))
          streak.userData = { role: 'burstStreak', createdAt: star.resolvedAt }
          children.push(streak)
        }
      })
    }
    const label = new THREE.Sprite(new THREE.SpriteMaterial({
      map: createSummonNumeralTexture(String(star.number)),
      transparent: true,
      opacity: clearing ? 0.44 : resolvedAge < 1.45 ? 0 : 1,
      depthWrite: false,
      // The drawn number sits just in front of its own (opaque) core,
      // so it stays readable on its own star, but a star in front of
      // it now occludes it like any other label - no more numbers
      // shining through a nearer planet.
      depthTest: true,
    }))
    // Same proportions as the main-graph node labels (width 2.22R,
    // height 1.08R): the number reads at the same scale as a node
    // title instead of shrinking into a small tag. The animation
    // loop anchors it on the sphere's face, exactly like node
    // labels - see the resolvedLabel branch.
    const labelWidth = Math.max(0.78, size * 2.22)
    const labelHeight = Math.max(0.39, size * 1.08)
    label.position.set(0, 0, size * 1.12 + 0.02)
    label.scale.set(labelWidth, labelHeight, 1)
    label.userData = { role: 'resolvedLabel', createdAt: star.resolvedAt, baseWidth: labelWidth, baseHeight: labelHeight, starSize: size }
    children.push(label)
    return children
  }

  const detachSummonChildren = (record: SummonStarRecord, children: THREE.Object3D[] | undefined) => {
    if (!children) return
    children.forEach((child) => {
      record.root.remove(child)
      disposeObject(child)
    })
  }

  // Applies one star's interactive state to its already-built body.
  // Everything the old full rebuild produced for a state is reproduced
  // here: the core material is the only piece recreated (its shader
  // patch bakes the state rim tint), and only for the star whose state
  // actually changed; every other star is untouched.
  const applySummonStarState = (
    record: SummonStarRecord,
    star: SummonStar,
    selectedId: string | undefined,
    armedId: string | undefined,
    holdingId: string | undefined,
  ) => {
    const resolved = star.status === 'resolved'
    const clearing = star.status === 'clearing'
    const flags: SummonStarStateFlags = {
      resolved,
      clearing,
      inactive: resolved || clearing,
      holding: star.id === holdingId,
      armed: star.id === armedId || star.status === 'armed',
      isSelected: star.id === selectedId,
    }
    const { palette, size, visualSeed } = record
    const { haloColor } = summonStateColors(flags, palette)
    const stateKey = flags.inactive
      ? (flags.clearing ? 'clearing' : 'resolved')
      : flags.holding ? 'holding' : flags.armed ? 'armed' : flags.isSelected ? 'selected' : 'idle'

    record.root.userData.holding = flags.holding
    record.root.userData.resolved = flags.resolved
    record.root.userData.resolvedAge = star.resolvedAt ? Math.max(0, (performance.now() - star.resolvedAt) / 1000) : 99
    record.root.userData.clearing = flags.clearing
    record.root.userData.clearingAt = star.clearingAt ? star.clearingAt / 1000 : undefined
    record.root.userData.clearingAge = star.clearingAt ? Math.max(0, (performance.now() - star.clearingAt) / 1000) : 0

    if (record.stateKey !== stateKey) {
      record.stateKey = stateKey
      const surfaceTexture = summonCelestialTextures[record.paletteIndex]
      const { material, coreEmissiveIntensity } = createSummonCoreMaterial(surfaceTexture, flags, palette)
      const oldMaterial = record.core.material as THREE.Material
      record.core.material = material
      record.core.userData.baseEmissiveIntensity = coreEmissiveIntensity
      oldMaterial.dispose()
      // The stardust halo bakes its colour into vertex colours, so it
      // is recreated in the new halo colour (one small Points object);
      // the old material/geometry are disposed here and stay harmless
      // entries in the structural disposal lists (dispose is
      // idempotent in three.js).
      if (record.dustColor !== haloColor) {
        const oldDust = record.dust
        const newDust = createBodyDust(
          record.size,
          haloColor,
          `${record.id}:dust`,
          (material) => summonDustMaterialsRef.current.push(material),
          (geometry) => summonDustGeometriesRef.current.push(geometry),
          getActiveCelestialTheme().stardust ? stardustDustPool(palette.core, haloColor) : undefined,
        )
        const dustParent = oldDust.parent
        if (dustParent) {
          dustParent.remove(oldDust)
          dustParent.add(newDust)
        }
        oldDust.geometry.dispose()
        ;(oldDust.material as THREE.Material).dispose()
        record.dust = newDust
        record.dustColor = haloColor
      }
      if (flags.inactive) {
        summonMeshesRef.current.delete(record.id)
        resolvedSummonMeshesRef.current.set(record.id, record.core)
      } else {
        resolvedSummonMeshesRef.current.delete(record.id)
        summonMeshesRef.current.set(record.id, record.core)
      }
    }

    record.atmosphereMaterial.uniforms.uColor.value.setHex(haloColor)
    record.atmosphereMaterial.uniforms.uStrength.value = flags.inactive ? 0.1 : flags.holding ? 0.6 : flags.armed ? 0.5 : flags.isSelected ? 0.45 : 0.2

    // Idle stars keep a much fainter, tighter aura so the solid body
    // leads; selected / armed / holding keep their established presence.
    const auraOpacity = flags.inactive ? 0.1 : flags.holding ? 0.46 : flags.armed ? 0.38 : flags.isSelected ? 0.24 : 0.2
    const auraScale = size * (flags.inactive ? 1.9 : flags.holding ? 3.4 : flags.armed ? 3.15 : flags.isSelected ? 2.32 : 2.05)
    record.auraMaterial.color.setHex(haloColor)
    record.auraMaterial.opacity = auraOpacity
    record.aura.scale.setScalar(auraScale)
    record.aura.userData.baseScale = auraScale
    record.aura.userData.baseOpacity = auraOpacity

    // Motes are built at the maximum count (12); lower-count states
    // simply hide the tail, exactly the sprites a rebuild would omit.
    const moteCount = flags.inactive ? 2 : flags.holding ? 12 : flags.armed ? 10 : 3
    const moteOpacity = flags.inactive ? 0.18 : flags.holding ? 0.78 : flags.armed ? 0.64 : 0.32
    record.motes.forEach((mote, moteIndex) => {
      mote.visible = moteIndex < moteCount
      mote.userData.baseOpacity = moteOpacity
      ;(mote.material as THREE.SpriteMaterial).opacity = moteOpacity
    })

    if (flags.isSelected) {
      if (!record.selectedChildren) {
        record.selectedChildren = buildSummonSelectedChildren(record, haloColor)
        record.selectedChildren.forEach((child) => {
          record.root.add(child)
          applySummonRenderOrder(child)
        })
      }
      if (selectedSummonRippleIdRef.current !== record.id) {
        selectedSummonRippleIdRef.current = record.id
        if (record.ripple) {
          record.root.remove(record.ripple)
          disposeObject(record.ripple)
        }
        record.ripple = buildSummonRipple(record, haloColor)
        record.root.add(record.ripple)
        applySummonRenderOrder(record.ripple)
      }
    } else if (record.selectedChildren || record.ripple) {
      detachSummonChildren(record, record.selectedChildren)
      record.selectedChildren = undefined
      if (record.ripple) {
        record.root.remove(record.ripple)
        disposeObject(record.ripple)
        record.ripple = undefined
      }
    }

    if (flags.holding) {
      if (!record.holdChildren) {
        record.holdChildren = buildSummonHoldChildren(record)
        record.holdChildren.forEach((child) => {
          record.root.add(child)
          applySummonRenderOrder(child)
        })
      }
    } else if (record.holdChildren) {
      detachSummonChildren(record, record.holdChildren)
      record.holdChildren = undefined
    }

    if (flags.inactive || flags.armed || flags.holding) {
      if (!record.glowFlare) {
        record.glowFlare = buildSummonGlowFlare(record, haloColor, flags)
        record.root.add(record.glowFlare)
        applySummonRenderOrder(record.glowFlare)
      } else {
        const flareOpacity = flags.inactive ? 0.12 : flags.holding ? 0.78 : 0.68
        const flareScale = (flags.inactive ? 1.15 : flags.holding ? 2.35 : 2.5) + visualSeed * 0.18
        const flareMaterial = record.glowFlare.material as THREE.SpriteMaterial
        flareMaterial.color.setHex(haloColor)
        flareMaterial.opacity = flareOpacity
        record.glowFlare.scale.setScalar(flareScale)
        record.glowFlare.userData.baseOpacity = flareOpacity
        record.glowFlare.userData.baseScaleX = flareScale
        record.glowFlare.userData.baseScaleY = flareScale
      }
    } else if (record.glowFlare) {
      record.root.remove(record.glowFlare)
      disposeObject(record.glowFlare)
      record.glowFlare = undefined
    }

    if (flags.inactive) {
      const resolvedFor = star.resolvedAt ?? 0
      if (!record.resolvedChildren || record.resolvedFor !== resolvedFor) {
        detachSummonChildren(record, record.resolvedChildren)
        record.resolvedChildren = buildSummonResolvedChildren(record, star, haloColor)
        record.resolvedFor = resolvedFor
        record.resolvedChildren.forEach((child) => {
          record.root.add(child)
          applySummonRenderOrder(child)
        })
      }
    } else if (record.resolvedChildren) {
      detachSummonChildren(record, record.resolvedChildren)
      record.resolvedChildren = undefined
      record.resolvedFor = undefined
    }
  }

  // Structural identity of the summon field: everything that requires
  // real geometry work. Status / selection changes are NOT structural.
  const summonStructureKey = useMemo(
    () => summonStars.map((star) => `${star.id}:${star.number}:${star.position.join(',')}:${star.visualSeed ?? ''}`).join('|'),
    [summonStars],
  )

  useEffect(() => {
    const group = summonGroupRef.current
    if (!group) return
    group.clear()
    summonMeshesRef.current.clear()
    resolvedSummonMeshesRef.current.clear()
    summonEffectsRef.current.forEach(disposeObject)
    summonEffectsRef.current = []
    summonDustGeometriesRef.current.forEach((geometry) => geometry.dispose())
    summonDustGeometriesRef.current = []
    summonDustMaterialsRef.current.forEach((material) => material.dispose())
    summonDustMaterialsRef.current = []
    summonStarRecordsRef.current.clear()
    if (appMode === 'universe' || summonStage === 'setup') {
      group.visible = false
      return
    }
    group.visible = true
    const deploying = summonStage === 'deploying'
    const createdAt = performance.now() * 0.001
    summonStars.forEach((star) => {
      const root = new THREE.Group()
      const targetPosition = toVector3(star.position)
      const startPosition = new THREE.Vector3(targetPosition.x * 0.12, targetPosition.y * 0.12, -9)
      root.position.copy(deploying ? startPosition : targetPosition)
      const visualSeed = star.visualSeed ?? 0.5
      const paletteIndex = Math.floor(visualSeed * summonStarPalettes.length) % summonStarPalettes.length
      const palette = themedSummonPalettes[paletteIndex]
      const phase = visualSeed * Math.PI * 12.8
      const sizeTier = Math.floor(visualSeed * 17) % 3
      const size = [0.44, 0.62, 0.82][sizeTier] + (visualSeed - 0.5) * 0.05
      root.userData = { id: star.id, number: star.number, phase, startPosition, targetPosition, createdAt, deploying, holding: false, resolved: false, resolvedAge: 99, clearing: false, clearingAt: undefined, clearingAge: 0 }
      const idleFlags: SummonStarStateFlags = { resolved: false, clearing: false, inactive: false, holding: false, armed: false, isSelected: false }
      const { haloColor } = summonStateColors(idleFlags, palette)
      const surfaceTexture = summonCelestialTextures[paletteIndex]
      const { material: coreMaterial, coreEmissiveIntensity } = createSummonCoreMaterial(surfaceTexture, idleFlags, palette)
      const core = new THREE.Mesh(
        createSummonCelestialGeometry(size),
        coreMaterial,
      )
      core.userData = { summonId: star.id, role: 'core', baseEmissiveIntensity: coreEmissiveIntensity }
      core.scale.setScalar(1)
      core.rotation.set(phase * 0.11, phase * 0.17, phase * 0.06)
      root.add(core)
      // Stardust halo in the star's halo colour, child of the root so
      // it follows deployment / drift for free. Under the stardust
      // theme the motes use the J-Pet pool + white-core sprite.
      const starDust = createBodyDust(
        size,
        haloColor,
        `${star.id}:dust`,
        (material) => summonDustMaterialsRef.current.push(material),
        (geometry) => summonDustGeometriesRef.current.push(geometry),
        getActiveCelestialTheme().stardust ? stardustDustPool(palette.core, palette.particle) : undefined,
      )
      root.add(starDust)
      const atmosphereMaterial = createSummonAtmosphereMaterial(
        new THREE.Color(haloColor),
        0.2,
      )
      const atmosphere = new THREE.Mesh(
        new THREE.SphereGeometry(size * 1.035, 40, 28),
        atmosphereMaterial,
      )
      atmosphere.userData = { role: 'atmosphereShell' }
      root.add(atmosphere)
      const auraMaterial = new THREE.SpriteMaterial({
        map: softDiscTexture,
        color: haloColor,
        opacity: 0.2,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
      const aura = new THREE.Sprite(auraMaterial)
      const auraScale = size * 2.05
      aura.scale.setScalar(auraScale)
      aura.userData = { role: 'celestialAura', baseScale: auraScale, baseOpacity: 0.2 }
      root.add(aura)
      const motes: THREE.Sprite[] = []
      Array.from({ length: 12 }).forEach((_, moteIndex) => {
        const mote = new THREE.Sprite(new THREE.SpriteMaterial({
          map: softDiscTexture,
          color: moteIndex % 3 === 0 ? palette.particle : haloColor,
          opacity: 0.32,
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }))
        const angle = phase + moteIndex * 2.399 + Math.sin(moteIndex * 1.7) * 0.28
        const radius = size * (1.45 + (moteIndex % 3) * 0.23)
        mote.position.set(Math.cos(angle) * radius, Math.sin(angle) * radius * (0.72 + (moteIndex % 2) * 0.12), size * 0.34)
        mote.scale.setScalar(size * (0.12 + (moteIndex % 3) * 0.045))
        mote.userData = { role: 'celestialMote', angle, radius, baseScale: mote.scale.x, baseOpacity: 0.32, speed: 0.32 + (moteIndex % 4) * 0.09, ellipse: 0.72 + (moteIndex % 2) * 0.12 }
        mote.visible = moteIndex < 3
        root.add(mote)
        motes.push(mote)
      })
      if (deploying) {
        const direction = targetPosition.clone().sub(startPosition).normalize()
        const trailGeometry = new THREE.BufferGeometry().setFromPoints([
          direction.clone().multiplyScalar(-0.18),
          direction.clone().multiplyScalar(-2.5 - visualSeed * 1.7),
        ])
        const trail = new THREE.Line(trailGeometry, new THREE.LineBasicMaterial({
          color: haloColor,
          transparent: true,
          opacity: 0.46,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }))
        trail.userData = { role: 'deployTrail' }
        root.add(trail)
      }
      root.renderOrder = 20
      applySummonRenderOrder(root)
      group.add(root)
      summonEffectsRef.current.push(root)
      summonMeshesRef.current.set(star.id, core)
      summonStarRecordsRef.current.set(star.id, {
        id: star.id,
        root,
        core,
        dust: starDust,
        dustColor: haloColor,
        atmosphereMaterial,
        aura,
        auraMaterial,
        motes,
        palette,
        paletteIndex,
        phase,
        size,
        visualSeed,
        stateKey: 'idle',
      })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appMode, summonStage, summonStructureKey, softDiscTexture, selectedCoronaTexture, selectedStarburstTexture, starFlareTexture, summonCelestialTextures])

  // State sync: runs after the structural build in the same commit and
  // on every selection / arm / hold / status change. Mutates the
  // existing star bodies only - no geometry is rebuilt here.
  useEffect(() => {
    if (!summonStarRecordsRef.current.size) return
    const starById = new Map(summonStars.map((star) => [star.id, star]))
    summonStarRecordsRef.current.forEach((record) => {
      const star = starById.get(record.id)
      if (star) applySummonStarState(record, star, selectedSummonStarId, armedSummonStarId, holdingSummonStarId)
    })
  }, [appMode, summonStage, summonStructureKey, summonStars, selectedSummonStarId, armedSummonStarId, holdingSummonStarId])



  useEffect(() => {
    if (appMode !== 'summon' || summonStage !== 'drawing' || !selectedSummonStarId) return
    const mesh = summonMeshesRef.current.get(selectedSummonStarId)
    const camera = cameraRef.current
    const mount = mountRef.current
    if (!mesh || !camera || !mount) return
    const world = new THREE.Vector3()
    mesh.getWorldPosition(world)
    const travelDistance = cameraTargetRef.current.distanceTo(world)
    viewResetRef.current = null
    focusTransitionRef.current = {
      startedAt: performance.now(),
      duration: SUMMON_FOCUS_TRANSITION_DURATION_MS,
      fromPosition: camera.position.clone(),
      toPosition: new THREE.Vector3(world.x, world.y + 0.62, world.z + 5.8),
      fromTarget: cameraTargetRef.current.clone(),
      toTarget: world,
      fromRotation: summonGroupRef.current?.rotation.clone() ?? new THREE.Euler(),
      resetRotation: false,
      blurMax: THREE.MathUtils.clamp(1.8 + travelDistance * 0.18, 2.4, 4.8),
      scaleMax: THREE.MathUtils.clamp(1.01 + travelDistance * 0.0008, 1.01, 1.026),
    }
  }, [appMode, summonStage, selectedSummonStarId])

  useEffect(() => {
    const related = new Set<string>()
    if (selectedId) {
      related.add(selectedId)
      data.links.forEach((link) => {
        if (link.source === selectedId) related.add(link.target)
        if (link.target === selectedId) related.add(link.source)
      })
    }
    nodeMeshesRef.current.forEach((mesh, id) => {
      const mat = mesh.material as THREE.MeshStandardMaterial
      const node = mesh.userData.node as KnowledgeNode
      const hasContent = isContentNode(node)
      const active = id === selectedId || id === hoveredId || id === focusId
      mat.opacity = 1
      // Kind-aware idle floors (brightness pass): the old flat values
      // (0.6 / 0.72 / 0.38 regardless of body type) flattened the whole
      // graph to one dim level. Stars now sit clearly above worlds,
      // worlds above moons, moons above ice shards. SKIN pass: the
      // world floors came DOWN a step again (planet .72->.55, gas
      // .74->.58, moon .60->.47, ice .62->.50, void .72->.62) - at the
      // brightness-pass levels the light-independent emissive term
      // swamped the diffuse + bump terms and every world read as a
      // smooth billiard ball; the albedo contrast restored in the
      // painter plus a smaller emissive share lets the terrain shade
      // again. Palette lightness itself is untouched, and stars keep
      // their high floors (they ARE light sources).
      const idleEmissive = id === SUMMON_NODE_ID
        ? 0.85
        : isClusterNode(node)
          ? 1.0
          : isVoidNode(node)
            ? 0.62
            : { star: 0.9, planet: 0.55, gas: 0.58, moon: 0.47, ice: 0.5, void: 0.62 }[nodeCelestialKind(node.type)] ?? 0.5
      mat.emissiveIntensity = active ? 1.55 : related.has(id) ? (hasContent ? 0.82 : 0.66) : selectedId ? 0.05 : idleEmissive
      const baseVisualScale = active ? MAX_NODE_VISUAL_SCALE : related.has(id) ? (hasContent ? 1.25 : 1.16) : 1
      mesh.userData.baseVisualScale = baseVisualScale
      mesh.scale.setScalar(baseVisualScale)
    })
    contentMarkersRef.current.forEach((object) => {
      const nodeId = object.userData.nodeId as string | undefined
      if (!nodeId) return
      const active = nodeId === selectedId || nodeId === hoveredId || nodeId === focusId
      const relatedActive = !selectedId || related.has(nodeId)
      const isClusterMarker = object.userData.markerKind === 'cluster-glow'
      if (object.userData.idleHidden) {
        // Hover/selection-only outline ring: invisible at idle so the
        // graph no longer wears a uniform circle on every ball.
        object.userData.baseOpacity = active ? 0.3 : 0
        object.userData.opacityRange = active ? 0.05 : 0
        return
      }
      const base = active ? 0.22 : related.has(nodeId) ? 0.16 : selectedId ? 0.025 : isClusterMarker ? 0.045 : 0.12
      object.userData.baseOpacity = base
      object.userData.opacityRange = active ? 0.08 : relatedActive ? 0.045 : 0.014
    })
  }, [selectedId, hoveredId, focusId, data.links])

  useEffect(() => {
    if (viewerNode) return
    const mesh = focusId ? nodeMeshesRef.current.get(focusId) : undefined
    const camera = cameraRef.current
    const mount = mountRef.current
    if (!mesh || !camera || !mount) return
    const world = new THREE.Vector3()
    mesh.getWorldPosition(world)
    const node = mesh.userData.node as KnowledgeNode
    const nodeRadius = getKnowledgeNodeRadius(node)
    const focusDistance = THREE.MathUtils.clamp(6.25 + (nodeRadius - 0.4) * 2.2, 6.1, 6.9)
    const focusDirection = camera.position.clone().sub(world)
    if (focusDirection.lengthSq() < 0.000001) focusDirection.set(0, 0.12, 1)
    focusDirection.y += 0.12
    focusDirection.normalize()
    const travelDistance = cameraTargetRef.current.distanceTo(world)
    viewResetRef.current = null
    focusTransitionRef.current = {
      startedAt: performance.now(),
      duration: FOCUS_TRANSITION_DURATION_MS,
      fromPosition: camera.position.clone(),
      toPosition: world.clone().addScaledVector(focusDirection, focusDistance),
      fromTarget: cameraTargetRef.current.clone(),
      toTarget: world,
      fromRotation: groupRef.current?.rotation.clone() ?? new THREE.Euler(),
      resetRotation: false,
      blurMax: THREE.MathUtils.clamp(1.2 + travelDistance * 0.16, 1.8, 4.6),
      scaleMax: THREE.MathUtils.clamp(1.004 + travelDistance * 0.00045, 1.004, 1.014),
    }
  }, [focusId, viewerNode])

  const updatePointer = (event: React.PointerEvent) => {
    const rect = event.currentTarget.getBoundingClientRect()
    pointerRef.current.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -(((event.clientY - rect.top) / rect.height) * 2 - 1))
  }

  const cancelPointerSummonHold = () => {
    const hold = pointerSummonHoldRef.current
    if (hold.timeout !== undefined) {
      window.clearTimeout(hold.timeout)
    }
    if (hold.active) summonCallbacksRef.current.onSummonStarHoldChange?.(undefined)
    pointerSummonHoldRef.current = {
      active: false,
      pointerId: -1,
      summonId: undefined,
      startedAt: 0,
      startX: 0,
      startY: 0,
      timeout: undefined,
    }
  }

  // Hover raycasts are coalesced to at most one per frame with a
  // trailing call at the resting position, and skipped entirely
  // outside the universe graph: in summon mode the raycast swept all
  // 28 graph spheres on every pointermove even though summon picking
  // uses its own hit tests - pure waste while aiming at a star.
  const lastHoverRaycastRef = useRef(0)
  const hoverTrailingRef = useRef<number | undefined>(undefined)
  const requestHover = () => {
    if (appModeRef.current !== 'universe') return
    const now = performance.now()
    const elapsed = now - lastHoverRaycastRef.current
    if (elapsed >= 16) {
      lastHoverRaycastRef.current = now
      hoverAtPointer()
    } else if (hoverTrailingRef.current === undefined) {
      hoverTrailingRef.current = window.setTimeout(() => {
        hoverTrailingRef.current = undefined
        lastHoverRaycastRef.current = performance.now()
        if (appModeRef.current === 'universe') hoverAtPointer()
      }, 16 - elapsed)
    }
  }

  const getPointerHitNode = () => {
    const camera = cameraRef.current
    if (!camera) return undefined
    raycasterRef.current.setFromCamera(pointerRef.current, camera)
    return raycasterRef.current.intersectObjects(nodeMeshArrayRef.current)[0]
  }

  const getPointerHitSummonStar = () => {
    const camera = cameraRef.current
    if (!camera) return undefined
    raycasterRef.current.setFromCamera(pointerRef.current, camera)
    return raycasterRef.current.intersectObjects([...summonMeshesRef.current.values()])[0]
  }

  const getPointerHitResolvedSummonStar = () => {
    const camera = cameraRef.current
    if (!camera) return undefined
    raycasterRef.current.setFromCamera(pointerRef.current, camera)
    return raycasterRef.current.intersectObjects([...resolvedSummonMeshesRef.current.values()])[0]
  }

  const startSummonZoomOutTransition = () => {
    const camera = cameraRef.current
    const summonGroup = summonGroupRef.current
    if (!camera || !summonGroup || focusTransitionRef.current || viewResetRef.current) return
    summonParkedStarIdRef.current = undefined
    const travelDistance = cameraTargetRef.current.distanceTo(DEFAULT_CAMERA_TARGET) + camera.position.distanceTo(DEFAULT_CAMERA_POSITION)
    focusTransitionRef.current = {
      startedAt: performance.now(),
      duration: VIEW_RESET_DURATION_MS,
      fromPosition: camera.position.clone(),
      toPosition: DEFAULT_CAMERA_POSITION.clone(),
      fromTarget: cameraTargetRef.current.clone(),
      toTarget: DEFAULT_CAMERA_TARGET.clone(),
      fromRotation: summonGroup.rotation.clone(),
      resetRotation: false,
      blurMax: THREE.MathUtils.clamp(1.8 + travelDistance * 0.12, 2.4, 4.8),
      scaleMax: THREE.MathUtils.clamp(1.008 + travelDistance * 0.0005, 1.008, 1.026),
    }
  }

  const startUniverseZoomOutTransition = () => {
    const camera = cameraRef.current
    const group = groupRef.current
    const initialView = initialViewRef.current
    if (!camera || !group || !initialView || focusTransitionRef.current || viewResetRef.current) return
    const travelDistance = cameraTargetRef.current.distanceTo(initialView.target) + camera.position.distanceTo(initialView.position)
    focusTransitionRef.current = {
      startedAt: performance.now(),
      duration: VIEW_RESET_DURATION_MS,
      fromPosition: camera.position.clone(),
      toPosition: initialView.position.clone(),
      fromTarget: cameraTargetRef.current.clone(),
      toTarget: initialView.target.clone(),
      fromRotation: group.rotation.clone(),
      resetRotation: false,
      blurMax: THREE.MathUtils.clamp(1.8 + travelDistance * 0.12, 2.4, 4.8),
      scaleMax: THREE.MathUtils.clamp(1.008 + travelDistance * 0.0005, 1.008, 1.026),
    }
  }

  const resetView = () => {
    if (imageViewerRef.current?.ready) {
      imageViewerRef.current.reset()
      return
    }
    if (appModeRef.current === 'summon') {
      const camera = cameraRef.current
      const summonGroup = summonGroupRef.current
      if (!camera || !summonGroup) return
      focusTransitionRef.current = null
      viewResetRef.current = {
        startedAt: performance.now(),
        duration: VIEW_RESET_DURATION_MS,
        fromPosition: camera.position.clone(),
        toPosition: DEFAULT_CAMERA_POSITION.clone(),
        fromTarget: cameraTargetRef.current.clone(),
        toTarget: DEFAULT_CAMERA_TARGET.clone(),
        fromRotation: summonGroup.rotation.clone(),
        resetRotation: true,
        blurMax: THREE.MathUtils.clamp(1.8 + camera.position.distanceTo(DEFAULT_CAMERA_POSITION) * 0.12, 2.4, 4.8),
        scaleMax: THREE.MathUtils.clamp(1.008 + camera.position.distanceTo(DEFAULT_CAMERA_POSITION) * 0.0005, 1.008, 1.026),
      }
      touchRef.current.mode = 'none'
      dragRef.current.active = false
      dragRef.current.dragging = false
      dragRef.current.pendingTap = false
      return
    }
    const camera = cameraRef.current
    const group = groupRef.current
    const initialView = initialViewRef.current
    if (!camera || !group || !initialView) return
    focusTransitionRef.current = null
    clearFocusMotionBlur(mountRef.current)
    viewResetRef.current = {
      startedAt: performance.now(),
      duration: VIEW_RESET_DURATION_MS,
      fromPosition: camera.position.clone(),
      toPosition: initialView.position.clone(),
      fromTarget: cameraTargetRef.current.clone(),
      toTarget: initialView.target.clone(),
      fromRotation: group.rotation.clone(),
      resetRotation: true,
    }
    backgroundResetRef.current = {
      starfieldRotationY: starfieldsRef.current.map((field) => field.rotation.y),
      nebulaPositions: nebulaRef.current.map((sprite) => sprite.position.clone()),
      nebulaMaterialRotations: nebulaRef.current.map((sprite) => sprite.material.rotation),
      atmospherePositions: atmosphereNebulaRef.current.map((sprite) => sprite.position.clone()),
      atmosphereMaterialRotations: atmosphereNebulaRef.current.map((sprite) => sprite.material.rotation),
      flareMaterialRotations: backgroundFlaresRef.current.map((sprite) => sprite.material.rotation),
      flareScales: backgroundFlaresRef.current.map((sprite) => sprite.scale.clone()),
    }
    cometsRef.current.forEach((comet) => {
      sceneRef.current?.remove(comet)
      disposeComet(comet)
    })
    cometsRef.current = []
    nextCometAtRef.current = immersiveRef.current ? performance.now() * 0.001 + randomCometDelay() : 0
    selectBurstRef.current.forEach((burst) => sceneRef.current?.remove(burst))
    selectBurstRef.current = []
    dwellRef.current = { since: 0, triggeredAt: dwellRef.current.triggeredAt, armed: true }
    if (dwellFeedbackRef.current) dwellFeedbackRef.current.visible = false
    touchRef.current.mode = 'none'
    touchRef.current.startDistance = 0
    touchRef.current.startZoom = initialView.position.z
    touchRef.current.startMidpoint.set(0, 0)
    touchRef.current.lastMidpoint.set(0, 0)
    touchRef.current.startTarget.copy(initialView.target)
    touchRef.current.startCameraPosition.copy(initialView.position)
    dragRef.current.active = false
    dragRef.current.dragging = false
    dragRef.current.pendingTap = false
  }

  useEffect(() => {
    if (controlResetKey > 0) resetView()
  }, [controlResetKey])

  const cancelViewReset = () => {
    imageViewerRef.current?.cancelReset()
    viewResetRef.current = null
    backgroundResetRef.current = null
    focusTransitionRef.current = null
    clearFocusMotionBlur(mountRef.current)
  }

  const hoverAtPointer = () => {
    if (imageViewerRef.current?.ready) {
      onHover(undefined)
      return
    }
    const camera = cameraRef.current
    if (!camera) return
    raycasterRef.current.setFromCamera(pointerRef.current, camera)
    const hit = raycasterRef.current.intersectObjects(nodeMeshArrayRef.current)[0]
    onHover(hit ? (hit.object.userData.node as KnowledgeNode).id : undefined)
  }

  const beginMousePan = (clientX: number, clientY: number) => {
    cancelViewReset()
    mousePanRef.current.active = true
    mousePanRef.current.consumed = true
    mousePanRef.current.lastX = clientX
    mousePanRef.current.lastY = clientY
    suppressContextMenuRef.current = true
    dragRef.current.active = false
    dragRef.current.dragging = false
    dragRef.current.pendingTap = false
    lastTapRef.current = { time: 0, x: 0, y: 0, pointerType: '', blank: false, nodeId: undefined }
  }

  const endMousePan = (buttons: number) => {
    mousePanRef.current.active = false
    mousePanRef.current.consumed = buttons !== 0
    dragRef.current.active = false
    dragRef.current.dragging = false
    dragRef.current.pendingTap = false
    if (buttons === 0) {
      window.setTimeout(() => {
        suppressContextMenuRef.current = false
      }, 0)
    }
  }

  return (
    <div
      className="graph-canvas"
      ref={mountRef}
      onPointerMove={(event) => {
        if (summonTransitionDirectionRef.current !== undefined || summonStageRef.current === 'deploying') return
        updatePointer(event)
        if (pointerSummonHoldRef.current.active && pointerSummonHoldRef.current.pointerId === event.pointerId) {
          const moved = Math.hypot(event.clientX - pointerSummonHoldRef.current.startX, event.clientY - pointerSummonHoldRef.current.startY)
          if (moved > 12) cancelPointerSummonHold()
        }
        if (event.pointerType === 'mouse') {
          const isMousePanChord = (event.buttons & 3) === 3
          if (isMousePanChord) {
            if (!mousePanRef.current.active) {
              beginMousePan(event.clientX, event.clientY)
            } else if (cameraRef.current) {
              const dx = event.clientX - mousePanRef.current.lastX
              const dy = event.clientY - mousePanRef.current.lastY
              const viewer = imageViewerRef.current
              if (viewer?.ready) {
                viewer.panByPixels(dx, dy, event.currentTarget.clientWidth, event.currentTarget.clientHeight)
              } else {
                const targetDistance = cameraRef.current.position.distanceTo(cameraTargetRef.current)
                panCameraView(cameraRef.current, cameraTargetRef.current, dx, dy, targetDistance * 0.00175)
              }
              mousePanRef.current.lastX = event.clientX
              mousePanRef.current.lastY = event.clientY
            }
            return
          }
          if (mousePanRef.current.consumed) {
            endMousePan(event.buttons)
            return
          }
        }
        if (event.pointerType === 'touch' && event.currentTarget.hasPointerCapture(event.pointerId)) {
          const activeTouches = Number(event.currentTarget.dataset.activeTouches ?? '0')
          if (activeTouches > 1) {
            dragRef.current.pendingTap = false
            return
          }
        }
        if (dragRef.current.active) {
          const dx = event.clientX - dragRef.current.startX
          const dy = event.clientY - dragRef.current.startY
          const distance = Math.hypot(dx, dy)
          if (!dragRef.current.dragging && distance >= 14) {
            dragRef.current.dragging = true
            dragRef.current.pendingTap = false
          }
          const dragGroup = appModeRef.current === 'summon' ? summonGroupRef.current : groupRef.current
          if (dragRef.current.dragging && dragGroup) {
            const viewer = imageViewerRef.current
            if (viewer?.ready) {
              viewer.rotateBy(event.clientX - dragRef.current.lastX, event.clientY - dragRef.current.lastY)
              dragRef.current.lastX = event.clientX
              dragRef.current.lastY = event.clientY
            } else {
              dragGroup.rotation.y = dragRef.current.rotY + dx * 0.006
              dragGroup.rotation.x = dragRef.current.rotX + dy * 0.004
            }
          }
        } else requestHover()
      }}
      onPointerDown={(event) => {
        if (summonTransitionDirectionRef.current !== undefined || summonStageRef.current === 'deploying') return
        if (event.pointerType === 'mouse' && (event.buttons & 3) === 3) {
          event.preventDefault()
          beginMousePan(event.clientX, event.clientY)
          return
        }
        if (event.pointerType === 'mouse' && mousePanRef.current.consumed) return
        cancelViewReset()
        event.currentTarget.setPointerCapture(event.pointerId)
        const activeTouches = Number(event.currentTarget.dataset.activeTouches ?? '0') + 1
        event.currentTarget.dataset.activeTouches = String(activeTouches)
        const dragGroup = appModeRef.current === 'summon' ? summonGroupRef.current : groupRef.current
        dragRef.current = {
          active: true,
          dragging: false,
          pendingTap: activeTouches === 1,
          pointerType: event.pointerType,
          pointerDownTime: performance.now(),
          startX: event.clientX,
          startY: event.clientY,
          lastX: event.clientX,
          lastY: event.clientY,
          rotX: dragGroup?.rotation.x ?? 0,
          rotY: dragGroup?.rotation.y ?? 0,
        }
        if (appModeRef.current === 'summon' && summonStageRef.current === 'drawing') {
          updatePointer(event)
          const hitSummon = getPointerHitSummonStar()
          const summonId = hitSummon?.object.userData.summonId as string | undefined
          const selectedSummonId = selectedSummonStarIdRef.current
          if (summonId && summonId === selectedSummonId) {
            cancelPointerSummonHold()
            pointerSummonHoldRef.current = {
              active: true,
              pointerId: event.pointerId,
              summonId,
              startedAt: performance.now() * 0.001,
              startX: event.clientX,
              startY: event.clientY,
              timeout: undefined,
            }
            summonCallbacksRef.current.onSummonStarArm?.(summonId)
            summonCallbacksRef.current.onSummonStarHoldChange?.(summonId)
          }
        }
      }}
      onPointerUp={(event) => {
        if (summonTransitionDirectionRef.current !== undefined || summonStageRef.current === 'deploying') return
        if (event.pointerType === 'mouse' && mousePanRef.current.consumed) {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId)
          }
          if (mountRef.current) mountRef.current.dataset.activeTouches = '0'
          endMousePan(event.buttons)
          return
        }
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId)
        }
        if (pointerSummonHoldRef.current.pointerId === event.pointerId) {
          const hold = pointerSummonHoldRef.current
          const releasedId = hold.active ? hold.summonId : undefined
          cancelPointerSummonHold()
          if (releasedId) {
            const beforeRelease = Number(mountRef.current?.dataset.activeTouches ?? '1')
            const activeTouches = Math.max(0, beforeRelease - 1)
            if (mountRef.current) mountRef.current.dataset.activeTouches = String(activeTouches)
            dragRef.current.pendingTap = false
            summonCallbacksRef.current.onSummonStarTrigger?.(releasedId)
            dragRef.current.active = false
            dragRef.current.dragging = false
            dragRef.current.pointerType = ''
            lastTapRef.current = { time: 0, x: 0, y: 0, pointerType: '', blank: false, nodeId: undefined }
            return
          }
        }
        const beforeRelease = Number(mountRef.current?.dataset.activeTouches ?? '1')
        const activeTouches = Math.max(0, beforeRelease - 1)
        if (mountRef.current) mountRef.current.dataset.activeTouches = String(activeTouches)
        const dx = event.clientX - dragRef.current.startX
        const dy = event.clientY - dragRef.current.startY
        const distance = Math.hypot(dx, dy)
        const elapsed = performance.now() - dragRef.current.pointerDownTime
        const touchTap = dragRef.current.pointerType === 'touch' && elapsed <= 300
        const pointerTap = dragRef.current.pointerType !== 'touch'
        if (dragRef.current.pendingTap && !dragRef.current.dragging && beforeRelease <= 1 && distance < 14 && (touchTap || pointerTap)) {
          updatePointer(event)
          if (appModeRef.current === 'summon' && summonStageRef.current === 'drawing') {
            const hitSummon = getPointerHitSummonStar()
            const hitResolvedSummon = getPointerHitResolvedSummonStar()
            const summonId = hitSummon?.object.userData.summonId as string | undefined
            const now = performance.now()
            if (summonId) {
              summonCallbacksRef.current.onSummonStarSelect?.(summonId)
              lastTapRef.current = {
                time: now,
                x: event.clientX,
                y: event.clientY,
                pointerType: dragRef.current.pointerType,
                blank: false,
                nodeId: summonId,
              }
            } else if (hitResolvedSummon) {
              lastTapRef.current = {
                time: now,
                x: event.clientX,
                y: event.clientY,
                pointerType: dragRef.current.pointerType,
                blank: false,
                nodeId: hitResolvedSummon.object.userData.summonId as string | undefined,
              }
            } else {
              if (selectedSummonStarIdRef.current) {
                summonCallbacksRef.current.onSummonStarClearSelection?.()
              }
              const previousTap = lastTapRef.current
              const doubleBlankTap = previousTap.blank &&
                previousTap.pointerType === dragRef.current.pointerType &&
                now - previousTap.time <= DOUBLE_TAP_MS &&
                Math.hypot(event.clientX - previousTap.x, event.clientY - previousTap.y) <= DOUBLE_TAP_DISTANCE
              if (doubleBlankTap) {
                resetView()
                lastTapRef.current = { time: 0, x: 0, y: 0, pointerType: '', blank: false, nodeId: undefined }
              } else {
                lastTapRef.current = {
                  time: now,
                  x: event.clientX,
                  y: event.clientY,
                  pointerType: dragRef.current.pointerType,
                  blank: true,
                  nodeId: undefined,
                }
              }
            }
            dragRef.current.active = false
            dragRef.current.dragging = false
            dragRef.current.pendingTap = false
            return
          }
          const viewerActive = !!imageViewerRef.current?.ready
          const hit = viewerActive ? undefined : getPointerHitNode()
          const now = performance.now()
          const blankTap = !hit
          const hitNode = hit?.object.userData.node as KnowledgeNode | undefined
          const previousTap = lastTapRef.current
          const doubleBlankTap = blankTap &&
            previousTap.blank &&
            previousTap.pointerType === dragRef.current.pointerType &&
            now - previousTap.time <= DOUBLE_TAP_MS &&
            Math.hypot(event.clientX - previousTap.x, event.clientY - previousTap.y) <= DOUBLE_TAP_DISTANCE
          const repeatedNodeTap = !!hitNode &&
            previousTap.nodeId === hitNode.id &&
            previousTap.pointerType === dragRef.current.pointerType &&
            now - previousTap.time <= DOUBLE_TAP_MS &&
            Math.hypot(event.clientX - previousTap.x, event.clientY - previousTap.y) <= DOUBLE_TAP_DISTANCE
          if (doubleBlankTap) {
            resetView()
            onHover(undefined)
            lastTapRef.current = { time: 0, x: 0, y: 0, pointerType: '', blank: false, nodeId: undefined }
          } else {
            if (viewerActive) {
              onHover(undefined)
            } else if (hitNode) {
              if (!repeatedNodeTap || hitNode.id === SUMMON_NODE_ID) onSelect(hitNode, dragRef.current.pointerType === 'touch' ? 'touch' : 'mouse')
              onHover(hitNode.id)
            } else {
              onHover(undefined)
              onClearSelection()
            }
            lastTapRef.current = {
              time: now,
              x: event.clientX,
              y: event.clientY,
              pointerType: dragRef.current.pointerType,
              blank: blankTap,
              nodeId: hitNode?.id,
            }
          }
        }
        dragRef.current.active = false
        dragRef.current.dragging = false
        dragRef.current.pendingTap = false
      }}
      onPointerCancel={(event) => {
        if (pointerSummonHoldRef.current.pointerId === event.pointerId) cancelPointerSummonHold()
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId)
        }
        if (mountRef.current) mountRef.current.dataset.activeTouches = '0'
        dragRef.current.active = false
        dragRef.current.dragging = false
        dragRef.current.pendingTap = false
        mousePanRef.current.active = false
        mousePanRef.current.consumed = false
        suppressContextMenuRef.current = false
        touchRef.current.mode = 'none'
        lastTapRef.current = { time: 0, x: 0, y: 0, pointerType: '', blank: false, nodeId: undefined }
      }}
      onMouseDown={(event) => {
        if ((event.buttons & 3) === 3) {
          event.preventDefault()
          beginMousePan(event.clientX, event.clientY)
        }
      }}
      onMouseUp={(event) => {
        if (mousePanRef.current.consumed && (event.buttons & 3) !== 3) {
          endMousePan(event.buttons)
        }
      }}
      onContextMenu={(event) => {
        if (mousePanRef.current.active || mousePanRef.current.consumed || suppressContextMenuRef.current) {
          event.preventDefault()
          suppressContextMenuRef.current = false
        }
      }}
      onTouchStart={(event) => {
        if (summonTransitionDirectionRef.current !== undefined || summonStageRef.current === 'deploying') return
        cancelViewReset()
        if (event.touches.length === 2 && cameraRef.current) {
          const { distance, midpoint } = getTouchMetrics(event.touches)
          touchRef.current = {
            mode: 'gesturePending',
            startDistance: distance,
            startZoom: cameraRef.current.position.z,
            startMidpoint: midpoint.clone(),
            lastMidpoint: midpoint.clone(),
            startTarget: cameraTargetRef.current.clone(),
            startCameraPosition: cameraRef.current.position.clone(),
            startViewerScale: imageViewerRef.current?.scale ?? 1,
          }
          dragRef.current.pendingTap = false
          dragRef.current.dragging = false
        } else if (event.touches.length === 1) {
          touchRef.current.mode = 'rotate'
          touchRef.current.lastMidpoint.set(event.touches[0].clientX, event.touches[0].clientY)
        }
      }}
      onTouchMove={(event) => {
        if (summonTransitionDirectionRef.current !== undefined || summonStageRef.current === 'deploying') return
        if (event.touches.length === 1 && touchRef.current.mode === 'rotate') {
          const touch = event.touches[0]
          const dx = touch.clientX - touchRef.current.lastMidpoint.x
          const dy = touch.clientY - touchRef.current.lastMidpoint.y
          const viewer = imageViewerRef.current
          if (viewer?.ready) {
            event.preventDefault()
            viewer.rotateBy(dx, dy)
          } else if (appModeRef.current === 'summon' && summonGroupRef.current) {
            event.preventDefault()
            summonGroupRef.current.rotation.y += dx * 0.006
            summonGroupRef.current.rotation.x += dy * 0.004
          } else {
            return
          }
          touchRef.current.lastMidpoint.set(touch.clientX, touch.clientY)
          return
        }
        if (event.touches.length === 2 && cameraRef.current) {
          event.preventDefault()
          const camera = cameraRef.current
          const { distance, midpoint } = getTouchMetrics(event.touches)
          const distanceDelta = Math.abs(distance - touchRef.current.startDistance)
          const midpointDelta = midpoint.distanceTo(touchRef.current.startMidpoint)
          if (touchRef.current.mode === 'gesturePending') {
            if (distanceDelta > 9) touchRef.current.mode = 'pinchZoom'
            else if (midpointDelta > 7) touchRef.current.mode = 'twoFingerPan'
          }
          if (touchRef.current.mode === 'pinchZoom') {
            const viewer = imageViewerRef.current
            if (viewer?.ready) {
              viewer.setScale(touchRef.current.startViewerScale * (distance / Math.max(1, touchRef.current.startDistance)))
            } else {
              const scale = touchRef.current.startDistance / Math.max(1, distance)
              if (appModeRef.current === 'summon' && (selectedSummonStarIdRef.current || summonParkedStarIdRef.current) && scale > 1.04) {
                startSummonZoomOutTransition()
              } else if (appModeRef.current === 'summon' && selectedSummonStarIdRef.current && scale < 1) {
                const startFocusDistance = touchRef.current.startCameraPosition.distanceTo(touchRef.current.startTarget)
                setSelectedSummonFocusDistance(camera, startFocusDistance * scale)
              } else if (appModeRef.current === 'universe' && focusIdRef.current && scale > 1.04) {
                startUniverseZoomOutTransition()
              } else if (appModeRef.current === 'universe' && focusIdRef.current && scale < 1) {
                const startFocusDistance = touchRef.current.startCameraPosition.distanceTo(touchRef.current.startTarget)
                setFocusedUniverseDistance(camera, startFocusDistance * scale)
              } else {
                camera.position.z = Math.max(11, Math.min(70, touchRef.current.startZoom * scale))
              }
            }
          } else if (touchRef.current.mode === 'twoFingerPan') {
            const viewer = imageViewerRef.current
            if (viewer?.ready) {
              viewer.panByPixels(
                midpoint.x - touchRef.current.lastMidpoint.x,
                midpoint.y - touchRef.current.lastMidpoint.y,
                event.currentTarget.clientWidth,
                event.currentTarget.clientHeight,
              )
            } else {
              const dx = midpoint.x - touchRef.current.startMidpoint.x
              const dy = midpoint.y - touchRef.current.startMidpoint.y
              const targetDistance = camera.position.distanceTo(cameraTargetRef.current)
              const panScale = targetDistance * 0.00175
              const right = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 0)
              const up = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 1)
              const offset = new THREE.Vector3()
                .addScaledVector(right, -dx * panScale)
                .addScaledVector(up, dy * panScale)
              cameraTargetRef.current.copy(touchRef.current.startTarget).add(offset)
              camera.position.copy(touchRef.current.startCameraPosition).add(offset)
            }
          }
          touchRef.current.lastMidpoint.copy(midpoint)
          dragRef.current.pendingTap = false
          dragRef.current.dragging = false
        }
      }}
      onTouchEnd={(event) => {
        if (event.touches.length < 2) touchRef.current.mode = 'none'
      }}
      onWheel={(event) => {
        if (summonTransitionDirectionRef.current !== undefined || summonStageRef.current === 'deploying') return
        if (!cameraRef.current) return
        cancelViewReset()
        const viewer = imageViewerRef.current
        if (viewer?.ready) {
          viewer.zoomBy(Math.exp(-event.deltaY * 0.0015))
        } else {
          if (appModeRef.current === 'summon' && (selectedSummonStarIdRef.current || summonParkedStarIdRef.current) && event.deltaY > 0) {
            startSummonZoomOutTransition()
          } else if (appModeRef.current === 'summon' && selectedSummonStarIdRef.current && event.deltaY < 0) {
            moveSelectedSummonFocusCloser(cameraRef.current, -event.deltaY * 0.025)
          } else if (appModeRef.current === 'universe' && focusIdRef.current && event.deltaY > 0) {
            startUniverseZoomOutTransition()
          } else if (appModeRef.current === 'universe' && focusIdRef.current && event.deltaY < 0) {
            moveFocusedUniverseCloser(cameraRef.current, -event.deltaY * 0.025)
          } else {
            cameraRef.current.position.z = Math.max(11, Math.min(70, cameraRef.current.position.z + event.deltaY * 0.025))
          }
        }
      }}
    />
  )
}
