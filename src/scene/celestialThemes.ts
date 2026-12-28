import * as THREE from 'three'

/**
 * Celestial theme presets — the "skin" entry point defined by the
 * layer contract (docs/layer-contract.md).
 *
 * A theme may ONLY retint the BODY layer (surface palettes) and the
 * ambient dust hue. It must never touch the light layer's label-band
 * guarantee or the label layer itself: reskinning is a palette swap,
 * not a material change, so a festive skin can never reintroduce the
 * translucent plate that used to wash over labels.
 *
 * The active theme is read once from the `?theme=` URL parameter
 * (default: `default`, the identity preset). Surface textures are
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
}

export const CELESTIAL_THEMES: Record<string, CelestialThemePreset> = {
  // Identity preset: the shipped look, bit-for-bit.
  default: { id: 'default', hueShift: 0, saturationScale: 1, lightnessShift: 0, dustHueShift: 0 },
  // Festive example (New Year): every body warms toward gold/red and
  // the stardust follows. Deliberately gentle - it proves the reskin
  // pipeline end to end without redesigning the identity colours.
  newyear: { id: 'newyear', hueShift: -0.035, saturationScale: 1.06, lightnessShift: 0.015, dustHueShift: -0.045 },
}

let cachedTheme: CelestialThemePreset | undefined

export const getActiveCelestialTheme = (): CelestialThemePreset => {
  if (cachedTheme) return cachedTheme
  const requested = typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search).get('theme') ?? 'default'
    : 'default'
  cachedTheme = CELESTIAL_THEMES[requested] ?? CELESTIAL_THEMES.default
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
