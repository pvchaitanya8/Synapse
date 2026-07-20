// Single source of truth for brand color hex values used in native mobile config
// and React Native StyleSheets (which cannot consume CSS custom properties).
// Any change here must be mirrored in desktop/src/index.css --bg-void / --accent-blue-bright.
export const BRAND_DEEP_NAVY = '#070E28'   // matches --bg-void in desktop tokens
export const BRAND_ACCENT_BLUE = '#1D7FD8' // matches --accent-blue-mid in desktop tokens
export const SURFACE_1 = '#1a1c23'         // mirrors --bg-surface-1 semantics
export const BORDER_PANEL = '#2a2d36'      // mirrors --border-panel semantics
export const TEXT_PRIMARY = '#e8eaed'      // mirrors --text-primary semantics
export const TEXT_MUTED = '#8b8f96'        // mirrors --text-muted semantics
export const BG_VOID = '#0d0f12'           // mirrors mobile app background surface
export const SURFACE_ACTIVE = '#1e2130'    // active/unread notification surface
export const BORDER_SUBTLE = '#1e2028'     // subtle divider and badge surface
export const ACCENT_PRIMARY = '#6f7cf7'    // primary mobile action accent
export const DANGER = '#ff4444'            // critical/error state
export const SURFACE_LOW = '#3a3d45'       // low-priority muted surface
export const WHITE = '#ffffff'             // native text-on-solid utility

export const MOBILE_THEME_ACCENTS = {
  blue: ACCENT_PRIMARY,
  purple: '#a855f7',
  pink: '#ec4899',
  teal: '#14b8a6',
} as const

export type MobileThemeAccentName = keyof typeof MOBILE_THEME_ACCENTS

export function getMobileThemeAccentColor(accent: MobileThemeAccentName): string {
  return MOBILE_THEME_ACCENTS[accent] ?? ACCENT_PRIMARY
}
