import { isDesktop } from './platform/runtime'
import { startApplication } from './platform/startup'
import { applyTheme, readThemePreferences } from './platform/themePreferences'

const { theme, appearance } = readThemePreferences()
applyTheme(theme, appearance)
if (isDesktop()) document.getElementById('startup')?.setAttribute('data-client', 'native')
const dispose = startApplication(() => import('./main'))
if (import.meta.hot) import.meta.hot.dispose(dispose)
