import * as THREE from 'three'

/**
 * Celestial theme presets — the "skin" entry point defined by the
 * layer contract (docs/layer-contract.md).
 *
 * A theme may ONLY retint the BODY layer (surface palettes, body
 * emissive tints, per-body stardust) — never the light layer's
 * label-band guarantee or the label layer itself: reskinning is a
 * palette swap, not a material change, so a festive skin can never
 * reintroduce the translucent plate that used to wash over labels.
 *
 * Two retint engines exist:
 *  - the generic HSL offset (hueShift / saturationScale /
 *    lightnessShift), used by `newyear`;
 *  - the STARDUST recipe (`stardust: true`), a role-based rebuild of
 *    every palette slot modelled on the J-Pet angel-stardust farewell
 *    (see applyStardustToHex): colours are lifted into bright pastel
 *    bands, highlights are weighted toward white and warm gold
 *    (#ffe9a8), and the dust pool / sprite follow the same recipe.
 *    `default` uses neither engine and stays bit-for-bit identical.
 *
 * The active theme is read once from the `?theme=` URL parameter.
 * Since 2026-12-28 the shipping default (no parameter) is `stardust`
 * — the look on the published site. `?theme=default` remains as an
 * opt-out back to the legacy identity preset. Surface textures are
 * cached per theme id, so switching presets never mixes skins.
 */
export interface CelestialThemePreset {
  id: string
  /** Hue rotation applied to body palettes, in turns (-0.5..0.5). */
  hueShift: number
  /** Saturation multiplier applied to body palettes. */
  saturationScale: number
  /** Lightness offset applied to body palettes (-1..1). */
  lightnessShift: number
  /** Hue rotation applied to per-body stardust, in turns. */
  dustHueShift: number
  /** When true, palettes / emissives / dust use the stardust recipe
   *  (role-based pastel rebuild) instead of the HSL offsets above. */
  stardust?: boolean
}

export const CELESTIAL_THEMES: Record<string, CelestialThemePreset> = {
  // Identity preset: the legacy look, bit-for-bit. No longer the
  // shipping default (stardust is); kept reachable via ?theme=default.
  default: { id: 'default', hueShift: 0, saturationScale: 1, lightnessShift: 0, dustHueShift: 0 },
  // Festive example (New Year): every body warms toward gold/red and
  // the stardust follows. Deliberately gentle - it proves the reskin
  // pipeline end to end without redesigning the identity colours.
  newyear: { id: 'newyear', hueShift: -0.035, saturationScale: 1.06, lightnessShift: 0.015, dustHueShift: -0.045 },
  // Stardust (J-Pet angel-stardust palette): bodies keep their shape
  // and surface relief, but every colour is rebuilt as a luminous
  // pastel with white-hot / warm-gold highlights, and the dust motes
  // become white-core sprites drawn from the J-Pet colour pool.
  stardust: { id: 'stardust', hueShift: 0, saturationScale: 1, lightnessShift: 0, dustHueShift: 0, stardust: true },
}

let cachedTheme: CelestialThemePreset | undefined

export const getActiveCelestialTheme = (): CelestialThemePreset => {
  if (cachedTheme) return cachedTheme
  const requested = typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search).get('theme') ?? 'stardust'
    : 'stardust'
  cachedTheme = CELESTIAL_THEMES[requested] ?? CELESTIAL_THEMES.stardust
  return cachedTheme
}

const isIdentity = (theme: CelestialThemePreset) =>
  theme.hueShift === 0 && theme.saturationScale === 1 && theme.lightnessShift === 0

/** Retint one palette hex through the active theme (no-op for `default`). */
export const applyThemeToHex = (hex: number, theme: CelestialThemePreset): number => {
  if (isIdentity(theme)) return hex
  const color = new THREE.Color(hex)
  const hsl = { h: 0, s: 0, l: 0 }
  color.getHSL(hsl)
  color.setHSL(
    (((hsl.h + theme.hueShift) % 1) + 1) % 1,
    THREE.MathUtils.clamp(hsl.s * theme.saturationScale, 0, 1),
    THREE.MathUtils.clamp(hsl.l + theme.lightnessShift, 0, 1),
  )
  return color.getHex()
}

/** Retint a THREE.Color in place by a raw hue rotation (dust, accents). */
export const shiftColorHue = (color: THREE.Color, hueShift: number): THREE.Color => {
  if (hueShift === 0) return color
  const hsl = { h: 0, s: 0, l: 0 }
  color.getHSL(hsl)
  color.setHSL((((hsl.h + hueShift) % 1) + 1) % 1, hsl.s, hsl.l)
  return color
}

/* ------------------------------------------------------------------ */
/* Stardust recipe (ported from J-Pet's angel-stardust farewell).      */
/*                                                                     */
/* J-Pet source (j-pet/index.html, themeStardustColors/stardustSprite):*/
/* the particle colour pool is weighted toward light — [accent,       */
/* light, light, #ffffff, #ffe9a8 warm gold, light, #ffffff] — and    */
/* every sprite is a radial gradient with a WHITE-HOT core: white at   */
/* stop 0, the colour at .9 alpha by 0.22, .28 by 0.55, transparent    */
/* at 1. If the accent colour is too dark to shine (weighted luminance */
/* < 26), gold #ffd966 takes its place. The "dazzling" read comes     */
/* from white cores and bright haloes, never from saturated blocks.    */
/*                                                                     */
/* Mapped onto J-Space palettes by ROLE: each slot's lightness is      */
/* compressed into a bright pastel band (relative order preserved, so  */
/* identities stay distinguishable), saturation is softened, and the  */
/* highlight slots mix toward white / warm gold. Because the surface   */
/* painters shade MULTIPLICATIVELY (dark terrain = core x 0.42 etc.), */
/* lifting the palette this way keeps the albedo contrast — the skin  */
/* survives; only the colour language changes. Deep colours (the      */
/* void bodies, HSL lightness < 0.30) keep a deep luminous register   */
/* instead of being pastelised away — the J-Pet dark guard, applied   */
/* to bodies: a mystery star stays a mystery star.                    */
/* ------------------------------------------------------------------ */

export const STARDUST_WARM_GOLD = 0xffe9a8
export const STARDUST_FALLBACK_GOLD = 0xffd966

export type StardustRole = 'core' | 'glow' | 'halo' | 'particle'

const STARDUST_ROLE_BANDS: Record<StardustRole, { l0: number; l1: number; satScale: number; mixHex: number; mixAmount: number }> = {
  // Core keeps the most saturation and the deepest band: it carries
  // both the hue identity (which star is which) and the mid-tone the
  // white labels sit on. The light slots (glow/halo/particle) are
  // where the white / warm-gold dazzle lives.
  core: { l0: 0.62, l1: 0.76, satScale: 0.78, mixHex: STARDUST_WARM_GOLD, mixAmount: 0.06 },
  glow: { l0: 0.72, l1: 0.82, satScale: 0.62, mixHex: STARDUST_WARM_GOLD, mixAmount: 0.2 },
  halo: { l0: 0.82, l1: 0.89, satScale: 0.52, mixHex: 0xfff6da, mixAmount: 0.34 },
  particle: { l0: 0.89, l1: 0.95, satScale: 0.45, mixHex: 0xffffff, mixAmount: 0.45 },
}

/** Rebuild one hex as its stardust-recipe version for the given role. */
export const applyStardustToHex = (hex: number, role: StardustRole): number => {
  const color = new THREE.Color(hex)
  const hsl = { h: 0, s: 0, l: 0 }
  color.getHSL(hsl)
  if (hsl.l < 0.3) {
    // Deep register (void bodies): lift just enough to glow in the
    // dark, keep the hue and most of the depth, warm it a touch.
    color.setHSL(hsl.h, hsl.s, 0.2 + hsl.l * 0.3)
    color.lerp(new THREE.Color(STARDUST_WARM_GOLD), 0.05)
    return color.getHex()
  }
  const band = STARDUST_ROLE_BANDS[role]
  // Compress the source lightness (palette slots live ~0.25..0.95)
  // into the role's pastel band, preserving relative order.
  const t = THREE.MathUtils.clamp((hsl.l - 0.25) / 0.65, 0, 1)
  color.setHSL(
    hsl.h,
    THREE.MathUtils.clamp(hsl.s * band.satScale, 0.14, 0.78),
    band.l0 + t * (band.l1 - band.l0),
  )
  color.lerp(new THREE.Color(band.mixHex), band.mixAmount)
  return color.getHex()
}

/** Minimal palette shape shared by node and summon palettes. */
export interface PaletteSlots {
  core: number
  glow: number
  halo: number
  particle: number
}

/**
 * Retint a whole palette through the active theme. For stardust
 * themes each slot is rebuilt by role; for offset themes this is
 * exactly the previous per-slot applyThemeToHex behaviour, and for
 * `default` it is the identity.
 */
export const applyThemeToPalette = <T extends PaletteSlots>(palette: T, theme: CelestialThemePreset): T => {
  if (theme.stardust) {
    return {
      ...palette,
      core: applyStardustToHex(palette.core, 'core'),
      glow: applyStardustToHex(palette.glow, 'glow'),
      halo: applyStardustToHex(palette.halo, 'halo'),
      particle: applyStardustToHex(palette.particle, 'particle'),
    }
  }
  return {
    ...palette,
    core: applyThemeToHex(palette.core, theme),
    glow: applyThemeToHex(palette.glow, theme),
    halo: applyThemeToHex(palette.halo, theme),
    particle: applyThemeToHex(palette.particle, theme),
  }
}

/**
 * Retint a body-layer emissive hex. Only the stardust recipe touches
 * emissives (glow role: softened saturation, warm-gold light); offset
 * themes historically never retinted emissives, so they keep the raw
 * hex to stay bit-identical.
 */
export const applyThemeToEmissiveHex = (hex: number, theme: CelestialThemePreset): number =>
  theme.stardust ? applyStardustToHex(hex, 'glow') : hex

/**
 * The J-Pet stardust colour pool, weighted toward light:
 * [accent, light, light, white, warm gold, light, white]. If the
 * accent is too dark to shine (weighted luminance < 26, J-Pet's own
 * threshold), gold #ffd966 takes its place.
 */
export const stardustDustPool = (accentHex: number, lightHex: number): number[] => {
  const accent = new THREE.Color(accentHex)
  const luminance = (accent.r * 0.3 + accent.g * 0.59 + accent.b * 0.11) * 255
  const safeAccent = luminance < 26 ? STARDUST_FALLBACK_GOLD : accentHex
  return [safeAccent, lightHex, lightHex, 0xffffff, STARDUST_WARM_GOLD, lightHex, 0xffffff]
}
