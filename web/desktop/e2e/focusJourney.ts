import AxeBuilder from '@axe-core/playwright'
import { expect, type BrowserContext, type Page, type TestInfo } from '@playwright/test'
import { unlockBrowserDrafts } from './browserDraftProtection'

/** Actual monotonic minute, private history, two tabs and unknown acknowledgment. */
export async function focusJourney(page: Page, context: BrowserContext, info: TestInfo, draftCode: string) {
  const vault = new URL(page.url()).pathname.split('/')[2]
  const start = new Date(Date.now() - 86_400_000).toISOString(), end = new Date(Date.now() + 86_400_000).toISOString()
  const endpoint = `/api/v1/vaults/${vault}/focus-sessions`
  const summary = async () => {
    const response = await context.request.get(`/api/v1/vaults/${vault}/focus-summary?${new URLSearchParams({ start, end })}`)
    expect(response.status()).toBe(200)
    return response.json() as Promise<{ completed_seconds: number; completed_sessions: number }>
  }
  const before = await summary()
  const progression = await (await context.request.get('/api/v1/progression/summary')).json() as { total_xp: string }
  await page.setViewportSize({ width: 1280, height: 832 })
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'dark' })
  await page.goto(`/workspace/${vault}/hub`); await unlockBrowserDrafts(page, draftCode)
  const trigger = page.getByRole('button', { name: 'Focus timer', exact: true })
  await trigger.focus(); await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Focus timer', exact: true })
  await expect(dialog.getByRole('button', { name: 'Start focus', exact: true })).toBeVisible()
  await expect(dialog.getByLabel('Work minutes', { exact: true })).toHaveValue('25')
  await expect(dialog.getByLabel('Break minutes', { exact: true })).toHaveValue('5')
  await dialog.getByLabel('Work minutes', { exact: true }).fill('1')
  await dialog.getByRole('button', { name: 'Start focus', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Pause timer', exact: true })).toBeEnabled()
  await dialog.getByRole('button', { name: 'Pause timer', exact: true }).click()
  await expect(dialog.getByText('Paused', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Reset unfinished timer', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Start focus', exact: true })).toBeEnabled()
  expect(await summary()).toEqual(before)
  expect((await new AxeBuilder({ page }).include('.focus-dialog').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await page.screenshot({ path: info.outputPath('focus-ready-1280x832.png') })

  const bodies: string[] = []
  await page.route(`**${endpoint}`, async route => {
    if (route.request().method() !== 'POST') { await route.continue(); return }
    bodies.push(route.request().postData() ?? '')
    if (bodies.length === 1) {
      const saved = await route.fetch(); expect(saved.status()).toBe(200)
      await route.abort('failed')
    } else await route.continue()
  })
  await dialog.getByRole('button', { name: 'Start focus', exact: true }).click()
  // Only Date.now shifts: performance.now and the real elapsed minute continue.
  await page.evaluate(() => { const original = Date.now; Date.now = () => original() - 3_600_000 })
  await dialog.getByRole('button', { name: 'Close focus', exact: true }).click()
  await expect(trigger).toBeFocused()

  const other = await context.newPage()
  try {
    await other.goto(`/workspace/${vault}/hub`); await unlockBrowserDrafts(other, draftCode)
    await other.getByRole('button', { name: 'Focus timer', exact: true }).click()
    await expect(other.getByRole('dialog', { name: 'Focus timer', exact: true }).getByRole('button', { name: 'Start focus', exact: true })).toBeEnabled()
    // This tab has no inherited live timer. It also cannot fabricate history.
    expect(await summary()).toEqual(before)
  } finally { await other.close() }
  await page.bringToFront()
  await trigger.click()
  await expect(dialog.getByRole('button', { name: 'Retry original history save', exact: true })).toBeEnabled({ timeout: 75_000 })
  await page.evaluate(() => { const shifted = Date.now; Date.now = () => shifted() + 3_600_000 })
  expect(bodies).toHaveLength(1)
  const recorded = JSON.parse(bodies[0]) as { started_at: string; completed_at: string; elapsed_seconds: number }
  expect(recorded.elapsed_seconds).toBe(60)
  expect(Date.parse(recorded.completed_at) - Date.parse(recorded.started_at)).toBeGreaterThanOrEqual(60_000)
  expect(Math.abs(Date.parse(recorded.completed_at) - Date.now())).toBeLessThan(5_000)
  expect((await summary()).completed_seconds).toBe(before.completed_seconds + 60)
  await dialog.getByRole('button', { name: 'Close focus', exact: true }).click()
  await page.getByRole('button', { name: 'Lock', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Unlock Synapse', exact: true })).toBeVisible()
  await page.getByLabel('App Lock passphrase').fill('synthetic databank demonstration')
  await page.getByRole('button', { name: 'Unlock', exact: true }).click()
  await unlockBrowserDrafts(page, draftCode)
  await page.getByRole('button', { name: /Recovery.*draft|Recover.*draft/i }).click()
  const recovery = page.getByRole('dialog', { name: 'Recovery drafts', exact: true })
  await recovery.getByRole('button', { name: /Focus.*1 minutes.*Completed Focus/ }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' })
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'light')
  await expect(recovery.getByRole('button', { name: 'Retry original history save', exact: true })).toBeEnabled()
  expect((await new AxeBuilder({ page }).include('.recovery-dialog').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await page.screenshot({ path: info.outputPath('focus-history-recovery-390x844.png') })
  await recovery.getByRole('button', { name: 'Retry original history save', exact: true }).click()
  await expect(recovery.getByText('Changes saved.', { exact: true })).toBeVisible()
  expect(bodies).toHaveLength(2); expect(bodies[0]).toBe(bodies[1])
  expect((await summary()).completed_sessions).toBe(before.completed_sessions + 1)
  expect((await (await context.request.get('/api/v1/progression/summary')).json() as { total_xp: string }).total_xp).toBe(progression.total_xp)
  await recovery.getByRole('button', { name: 'Close recovery', exact: true }).click()
  await page.reload(); await unlockBrowserDrafts(page, draftCode)
  const reading = page.locator('[data-reading="focus"]')
  await expect(reading).toContainText('Completed minutes today · this vault')
  await expect(reading.locator('strong')).toHaveText('1')
  await page.getByRole('button', { name: 'Focus timer', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Start focus', exact: true })).toBeEnabled()
  await expect(dialog.getByRole('region', { name: 'Completed timer history', exact: true })).toContainText('Focus · 1 min')
  await dialog.getByRole('button', { name: 'Start focus', exact: true }).click()
  await page.reload(); await unlockBrowserDrafts(page, draftCode)
  await page.getByRole('button', { name: 'Focus timer', exact: true }).click()
  await expect(dialog.getByText('An unfinished timer in this tab was reset. No completion was recorded.', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Start focus', exact: true })).toBeEnabled()
  expect((await summary()).completed_sessions).toBe(before.completed_sessions + 1)
  await dialog.getByRole('button', { name: 'Close focus', exact: true }).click()
}
