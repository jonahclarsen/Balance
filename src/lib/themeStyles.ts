import { suppressNativeTooltips } from './nativeTooltips'

let restoreNativeTooltips: (() => void) | undefined

// Keep every historical theme renderable, but do not make unrelated themes
// match thousands of inactive chrome selectors on every focus or DOM move.
const groups = [
  { id: 'retro', themes: ['windows98', 'system1'] },
  { id: 'aero-luna', themes: ['windowsxp', 'windowsvista'] },
  { id: 'windows-shell', themes: ['windowsxp', 'windowsvista'] },
  { id: 'wii-sports', themes: ['wiisports'] },
]

export function applyThemeStyles(themeId: string) {
  const oldOSTheme = ['system1', 'windows98', 'windowsxp', 'windowsvista'].includes(themeId)
  if (oldOSTheme && !restoreNativeTooltips) restoreNativeTooltips = suppressNativeTooltips()
  if (!oldOSTheme && restoreNativeTooltips) {
    restoreNativeTooltips()
    restoreNativeTooltips = undefined
  }
  for (const group of groups) {
    const enabled = group.themes.includes(themeId)
    const style = document.getElementById(`balance-theme-${group.id}`) as HTMLLinkElement
    const media = enabled ? 'all' : 'not all'
    if (style.media !== media) style.media = media
  }
  if (document.documentElement.dataset.theme !== themeId) document.documentElement.dataset.theme = themeId
}
