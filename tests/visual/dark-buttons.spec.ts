import { expect, test } from '@playwright/test'

test('filled buttons stay readable in every dark palette, hovered or not', async ({ page }, info) => {
  test.skip(info.project.name === 'mobile', 'Export JSON is desktop only, and phones share these colors')
  const softly = expect.configure({ soft: true })
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await page.goto('/')
  await page.locator('button[data-nav-view="settings"]').click()
  const button = page.getByRole('button', { name: 'Export JSON' })
  const contrast = () => button.evaluate((element) => {
    const style = getComputedStyle(element)
    const luminance = (color: string) => {
      const [r, g, b] = color.match(/[\d.]+/g)!.slice(0, 3).map((value) => Number(value) / 255)
        .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const [low, high] = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => a - b)
    return (high + 0.05) / (low + 0.05)
  })
  // The other themes paint their own button faces.
  for (const theme of ['Iridescent', 'Graphite', 'Crimson', 'Pink', 'Orange', 'Earth', 'Banana', 'Forest', 'Ocean', 'Midnight', 'Violet']) {
    await page.locator('.theme-option-select', { has: page.getByText(theme, { exact: true }) }).first().click()
    await page.mouse.move(0, 0)
    await softly.poll(contrast, { message: theme, timeout: 2000 }).toBeGreaterThan(4.5)
    await button.hover()
    await softly.poll(contrast, { message: `${theme} hovered`, timeout: 2000 }).toBeGreaterThan(4.5)
  }
})
