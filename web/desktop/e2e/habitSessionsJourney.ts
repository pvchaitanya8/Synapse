import AxeBuilder from '@axe-core/playwright'
import { writeFile } from 'node:fs/promises'
import { expect, type BrowserContext, type Page, type TestInfo } from '@playwright/test'
import { unlockBrowserDrafts } from './browserDraftProtection'

type History = { items: { id: string; amount: string; award: string; reversed_at: string | null; version: number; timezone: string }[]
  periods: { amount: string; unit: string; version: number }[] }
/** Real Habit schedule, distinct quantities, exact undo and lost-reply recovery. */
export async function habitSessionsJourney(page: Page, context: BrowserContext, info: TestInfo, draftCode: string) {
  const vault = new URL(page.url()).pathname.split('/')[2]
  const progression = async () => Number((await (await context.request.get('/api/v1/progression/summary')).json() as { total_xp: string }).total_xp)
  const before = await progression()
  await page.setViewportSize({ width: 1280, height: 832 })
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'dark')
  await page.getByRole('navigation').getByRole('button', { name: 'Quests', exact: true }).click()
  await page.getByRole('button', { name: 'Habits', exact: true }).click()
  const panel = page.getByRole('region', { name: 'Habits', exact: true })
  await panel.getByLabel('Habit name', { exact: true }).fill('Read spectra together')
  await panel.getByRole('button', { name: 'Create habit', exact: true }).click()
  const row = panel.getByRole('article', { name: 'Read spectra together', exact: true })
  await expect(row).toBeVisible()
  await row.getByRole('button', { name: 'Set up rich sessions', exact: true }).focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Habit sessions and history', exact: true })
  await expect(dialog.getByRole('button', { name: 'Preview schedule', exact: true })).toBeEnabled()
  await dialog.getByRole('combobox', { name: 'Habit unit', exact: true }).click()
  await page.getByRole('option', { name: 'Quantity', exact: true }).click()
  await dialog.getByLabel('Unit name', { exact: true }).fill('pages')
  await dialog.getByLabel('Period target', { exact: true }).fill('5')
  await dialog.getByLabel('Schedule timezone', { exact: true }).fill('UTC')
  await dialog.getByLabel('Schedule effective date', { exact: true }).fill(new Date().toISOString().slice(0, 10))
  await dialog.getByRole('button', { name: 'Preview schedule', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Apply reviewed schedule', exact: true })).toBeEnabled()
  expect((await new AxeBuilder({ page }).include('.habit-session-workbench').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await page.screenshot({ path: info.outputPath('habit-schedule-review-1280x832.png') })
  await dialog.getByRole('button', { name: 'Apply reviewed schedule', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Preview session and award', exact: true })).toBeEnabled()
  const list = await (await context.request.get('/api/v1/habits?vault_id=' + vault)).json() as { id: string; name: string }[]
  const habit = list.find(item => item.name === 'Read spectra together')
  if (!habit) throw new Error('The actual created Habit is missing.')
  const date = new Date().toISOString().slice(0, 10)
  const history = async () => {
    const response = await context.request.get('/api/v1/habits/' + habit.id + '/session-history?' + new URLSearchParams({ start: date, end: date }))
    expect(response.status()).toBe(200)
    return response.json() as Promise<History>
  }
  const record = async (amount: string) => {
    await dialog.getByLabel('Recorded amount', { exact: true }).fill(amount)
    await dialog.getByRole('button', { name: 'Preview session and award', exact: true }).click()
    await expect(dialog.getByRole('region', { name: 'Reviewed Habit change', exact: true })).toContainText('20 XP')
    await dialog.getByRole('button', { name: 'Record reviewed session', exact: true }).click()
    await expect(dialog.getByRole('button', { name: 'Preview session and award', exact: true })).toBeEnabled()
  }
  await record('2')
  expect(await progression()).toBe(before + 20) // A valid below-target session earns its own confirmed award.
  await record('3')
  expect(await progression()).toBe(before + 40)
  let rows = await history()
  expect(rows.items).toHaveLength(2)
  expect(rows.periods.some(item => Number(item.amount) === 5 && item.unit === 'quantity')).toBe(true)
  const first = rows.items.find(item => Number(item.amount) === 2)
  if (!first) throw new Error('Original two-page session is missing.')
  const entry = dialog.locator('.habit-session-log li').filter({ has: page.getByText('2 pages', { exact: true }) })
  await entry.getByRole('button', { name: 'Review undo session', exact: true }).click()
  await expect(dialog.getByRole('region', { name: 'Undo selected Habit session', exact: true })).toContainText('exactly 20 XP once')
  await dialog.getByRole('button', { name: 'Undo reviewed session', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Preview session and award', exact: true })).toBeEnabled()
  expect(await progression()).toBe(before + 20)
  expect((await history()).items.find(item => item.id === first.id)?.reversed_at).toBeTruthy()

  const bodies: string[] = []
  await page.route('**/api/v1/habits/' + habit.id + '/sessions', async route => {
    if (route.request().method() !== 'POST') { await route.continue(); return }
    bodies.push(route.request().postData() ?? '')
    if (bodies.length === 1) { const response = await route.fetch(); expect(response.status()).toBe(200); await route.abort('failed') }
    else await route.continue()
  })
  await dialog.getByLabel('Recorded amount', { exact: true }).fill('4')
  await dialog.getByRole('button', { name: 'Preview session and award', exact: true }).click()
  await dialog.getByRole('button', { name: 'Record reviewed session', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Retry original Habit request', exact: true })).toBeEnabled()
  expect(await progression()).toBe(before + 40)
  await dialog.getByRole('button', { name: 'Close Habit history', exact: true }).click()
  await page.getByRole('button', { name: 'Lock', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Unlock Synapse', exact: true })).toBeVisible()
  await page.getByLabel('App Lock passphrase').fill('synthetic databank demonstration')
  await page.getByRole('button', { name: 'Unlock', exact: true }).click()
  await unlockBrowserDrafts(page, draftCode)
  await page.getByRole('button', { name: /Recovery.*draft|Recover.*draft/i }).click()
  const recovery = page.getByRole('dialog', { name: 'Recovery drafts', exact: true })
  await recovery.getByRole('button', { name: /Read spectra together.*Habit change/ }).click()
  await expect(recovery.getByRole('button', { name: 'Retry original Habit request', exact: true })).toBeEnabled()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' })
  const appearanceBeforeReadiness = await page.locator('html').getAttribute('data-appearance')
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'light')
  const surface = page.locator('.habit-session-workbench')
  await expect(surface).toHaveCSS('background-color', 'rgb(234, 241, 253)')
  await expect(surface).toHaveCSS('color', 'rgb(17, 30, 57)')
  for (const detail of await surface.locator('h3, dd').all()) {
    await expect(detail).toHaveCSS('color', 'rgb(17, 30, 57)')
  }
  const renderedAppearance = await surface.evaluate(element => {
    const style = getComputedStyle(element)
    return { foreground: style.color, background: style.backgroundColor,
      details: Array.from(element.querySelectorAll('h3, dd')).map(detail => ({
        tag: detail.tagName, foreground: getComputedStyle(detail).color,
      })) }
  })
  const appearanceReceipt = info.outputPath('habit-recovery-appearance.json')
  await writeFile(appearanceReceipt, JSON.stringify({ appearanceBeforeReadiness, renderedAppearance }))
  await info.attach('habit-recovery-appearance.json', { contentType: 'application/json', path: appearanceReceipt })
  expect((await new AxeBuilder({ page }).include('.habit-session-workbench').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await page.screenshot({ path: info.outputPath('habit-original-recovery-390x844.png') })
  await recovery.getByRole('button', { name: 'Retry original Habit request', exact: true }).click()
  await expect(recovery.getByText('Changes saved.', { exact: true })).toBeVisible()
  expect(bodies).toHaveLength(2); expect(bodies[0]).toBe(bodies[1])
  expect(await progression()).toBe(before + 40)
  rows = await history()
  expect(rows.items).toHaveLength(3)
  expect(rows.items.filter(item => item.reversed_at)).toHaveLength(1)
  await recovery.getByRole('button', { name: 'Close recovery', exact: true }).click()
  await page.unroute('**/api/v1/habits/' + habit.id + '/sessions')
  await page.setViewportSize({ width: 1280, height: 832 })
  await page.reload(); await unlockBrowserDrafts(page, draftCode)
  await page.getByRole('button', { name: 'Habits', exact: true }).click()
  await row.getByRole('button', { name: 'Sessions and history', exact: true }).click()
  await expect(dialog.locator('.habit-session-log li')).toHaveCount(3)
  await dialog.getByRole('button', { name: 'Review schedule', exact: true }).click()
  await expect(dialog.getByRole('combobox', { name: 'Habit period', exact: true })).toContainText('Daily')
  await dialog.getByLabel('Schedule timezone', { exact: true }).fill('Asia/Kolkata')
  await dialog.getByLabel('Period target', { exact: true }).fill('10')
  await dialog.getByRole('button', { name: 'Add explicit interval', exact: true }).click()
  await dialog.getByRole('button', { name: 'Preview schedule', exact: true }).click()
  await expect(dialog.getByRole('region', { name: 'Reviewed Habit change', exact: true })).toContainText('3 recorded sessions')
  await dialog.getByRole('button', { name: 'Apply reviewed schedule', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Preview session and award', exact: true })).toBeEnabled()
  rows = await history()
  expect(rows.items.every(item => item.version === 1 && item.timezone === 'UTC')).toBe(true)
  expect(await progression()).toBe(before + 40)
  await page.screenshot({ path: info.outputPath('habit-history-1280x832.png') })
  await dialog.getByRole('button', { name: 'Keep input and close', exact: true }).click()
}
