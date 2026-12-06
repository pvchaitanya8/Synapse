import AxeBuilder from '@axe-core/playwright'
import { expect, type BrowserContext, type Page, type TestInfo } from '@playwright/test'
import { unlockBrowserDrafts } from './browserDraftProtection'

type Quest = { id: string; title: string; status: string; description: string; due_date: string; ordering_index: string; completed_at: string | null }

/** Real completion/reversal, original-operation retry, and retained successor identity. */
export async function questUndoJourney(page: Page, context: BrowserContext, info: TestInfo, draftCode: string) {
  const origin = new URL(page.url()), vault = origin.pathname.split('/')[2]
  const session = await (await context.request.get('/api/v1/auth/web/session')).json() as { csrf_token: string }
  const headers = { 'X-CSRF-Token': session.csrf_token, Origin: origin.origin }
  const today = await page.evaluate(() => {
    const now = new Date()
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  })
  const total = async () => {
    const response = await context.request.get('/api/v1/progression/summary')
    expect(response.status()).toBe(200)
    return Number((await response.json() as { total_xp: string }).total_xp)
  }
  const before = await total()
  const created = await context.request.post(`/api/v1/vaults/${vault}/quests`, { headers, data: {
    title: 'Calibrate recurrence reversal', description: 'Original observations', due_date: '2030-01-02T09:00:00Z',
    rrule: 'FREQ=DAILY;COUNT=3', my_day_date: today,
  } })
  expect(created.status()).toBe(201)
  const quest = await created.json() as Quest
  const current = async (id = quest.id) => {
    const response = await context.request.get(`/api/v1/quests/${id}`)
    expect(response.status()).toBe(200)
    return (await response.json() as { quest: Quest }).quest
  }
  const list = page.getByRole('list', { name: 'Quests', exact: true })
  const row = () => list.locator(`[data-quest-open="${quest.id}"]`).locator('..')
  const scope = async (name: string) => {
    await page.getByRole('button', { name: /^Filters/ }).click()
    await page.getByRole('menuitem', { name: new RegExp(`^${name}`) }).click()
  }
  const openUndo = async () => {
    await row().getByRole('button', { name: `Task options for ${quest.title}`, exact: true }).click()
    await page.getByRole('menuitem', { name: 'Mark as active', exact: true }).click()
  }
  await page.setViewportSize({ width: 1280, height: 832 })
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'dark' })
  await page.goto(`/workspace/${vault}/quests`); await unlockBrowserDrafts(page, draftCode)
  await expect(row()).toBeVisible()
  await row().getByRole('button', { name: 'Complete quest', exact: true }).click()
  await expect.poll(async () => (await current()).status).toBe('done')
  await expect.poll(total).toBe(before + 20)
  const originalReview = await (await context.request.get(`/api/v1/quests/${quest.id}/completion-undo/review`)).json() as {
    successor: { id: string }; transition_id: string
  }
  const successor = originalReview.successor.id
  expect((await context.request.patch(`/api/v1/quests/${quest.id}`, { headers,
    data: { description: 'Later observations survive undo', priority: 'high', ordering_index: '0|nzzzzz:' } })).status()).toBe(200)
  expect((await context.request.patch(`/api/v1/quests/${successor}`, { headers,
    data: { title: 'Keep later next-occurrence work' } })).status()).toBe(200)
  const later = await current(), laterSuccessor = await current(successor)
  await scope('Completed')
  await openUndo()
  const dialog = page.getByRole('dialog', { name: 'Undo Quest completion', exact: true })
  await expect(dialog.getByText(/reverse exactly 20 XP/)).toBeVisible()
  const keep = dialog.getByRole('checkbox', { name: 'Keep the next occurrence and all of its current work.', exact: true })
  await expect(keep).not.toBeChecked()
  await expect(dialog.getByRole('button', { name: 'Undo completion', exact: true })).toBeDisabled()
  await keep.focus(); await page.keyboard.press('Space')
  await expect(dialog.getByRole('button', { name: 'Undo completion', exact: true })).toBeEnabled()
  expect((await new AxeBuilder({ page }).include('.page-quest-dialog').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await page.screenshot({ path: info.outputPath('quest-undo-review-1280x832.png') })
  const bodies: string[] = []
  await page.route(`**/api/v1/quests/${quest.id}/completion-undo`, async route => {
    bodies.push(route.request().postData() ?? '')
    if (bodies.length === 1) {
      const saved = await route.fetch(); expect(saved.status()).toBe(200)
      await route.abort('failed')
    } else await route.continue()
  })
  await dialog.getByRole('button', { name: 'Undo completion', exact: true }).click()
  // Staging changes the label before dispatch settles. Wait for the retained
  // retry to become actionable after the committed response has been dropped.
  await expect(dialog.getByRole('button', { name: 'Retry original undo', exact: true })).toBeEnabled()
  expect(bodies).toHaveLength(1)
  expect(await total()).toBe(before)
  await dialog.getByRole('button', { name: 'Keep and close', exact: true }).click()
  await page.getByRole('button', { name: 'Lock', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Unlock Synapse', exact: true })).toBeVisible()
  await page.getByLabel('App Lock passphrase').fill('synthetic databank demonstration')
  await page.getByRole('button', { name: 'Unlock', exact: true }).click()
  await unlockBrowserDrafts(page, draftCode)
  await page.getByRole('button', { name: /Recovery.*draft|Recover.*draft/i }).click()
  const recovery = page.getByRole('dialog', { name: 'Recovery drafts', exact: true })
  await recovery.getByRole('button', { name: /Calibrate recurrence reversal.*Undo completion/ }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' })
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'light')
  await expect(recovery.getByRole('button', { name: 'Retry original undo', exact: true })).toBeVisible()
  expect((await new AxeBuilder({ page }).include('.recovery-dialog').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await page.screenshot({ path: info.outputPath('quest-undo-recovery-390x844.png') })
  await recovery.getByRole('button', { name: 'Retry original undo', exact: true }).click()
  await expect(recovery.getByText('Changes saved.', { exact: true })).toBeVisible()
  expect(bodies).toHaveLength(2); expect(bodies[0]).toBe(bodies[1])
  const undone = await current()
  expect(undone.status).toBe('todo'); expect(undone.completed_at).toBeNull()
  for (const field of ['description', 'due_date', 'ordering_index'] as const) expect(undone[field]).toBe(later[field])
  expect(await current(successor)).toEqual(laterSuccessor)
  expect(await total()).toBe(before)
  await recovery.getByRole('button', { name: 'Close recovery', exact: true }).click()
  await page.reload(); await unlockBrowserDrafts(page, draftCode)
  await scope('All')
  await row().getByRole('button', { name: 'Complete quest', exact: true }).click()
  await expect.poll(total).toBe(before + 20)
  const repeated = await (await context.request.get(`/api/v1/quests/${quest.id}/completion-undo/review`)).json() as { successor: { id: string; changed: boolean } }
  expect(repeated.successor.id).toBe(successor)
  expect(repeated.successor.changed).toBe(true)
}
