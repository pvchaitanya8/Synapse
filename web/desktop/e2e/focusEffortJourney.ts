import { expect, type BrowserContext, type Page, type TestInfo } from '@playwright/test'
import { unlockBrowserDrafts } from './browserDraftProtection'

export async function focusEffortJourney(page: Page, context: BrowserContext, info: TestInfo, draftCode: string) {
  const vault = new URL(page.url()).pathname.split('/')[2]
  const session = await (await context.request.get('/api/v1/auth/web/session')).json() as { csrf_token: string }
  const headers = { 'X-CSRF-Token': session.csrf_token, Origin: new URL(page.url()).origin }
  const path = '/api/v1/vaults/' + vault + '/focus-sessions'
  const seed = async (title: string) => {
    const quest = await context.request.post('/api/v1/vaults/' + vault + '/quests', { headers, data: { title } })
    expect(quest.status()).toBe(201)
    const { id: questId } = await quest.json() as { id: string }
    const end = Date.now()
    const completed = await context.request.post(path, { headers, data: {
      operation_id: crypto.randomUUID(), mode: 'work', planned_seconds: 120, elapsed_seconds: 120,
      started_at: new Date(end - 120_000).toISOString(), completed_at: new Date(end).toISOString(), quest_id: questId,
    } })
    expect(completed.status()).toBe(200)
    const { session_id: focusId } = await completed.json() as { session_id: string }
    return { questId, focusId }
  }
  const directTitle = 'Record direct alignment effort'
  await seed(directTitle)
  const { questId, focusId } = await seed('Calibrate reference spectrum')
  const before = await (await context.request.get('/api/v1/progression/summary')).json() as { total_xp: string }
  await page.goto('/workspace/' + vault + '/hub')
  await unlockBrowserDrafts(page, draftCode)
  // A resumed workspace can reopen its remembered destination after draft unlock.
  const navigation = page.getByRole('complementary', { name: 'Workspace navigation', exact: true })
  await navigation.getByRole('button', { name: 'Home', exact: true }).click()
  await expect(page).toHaveURL(new RegExp('/workspace/' + vault + '/hub$'))
  const timer = page.getByRole('dialog', { name: 'Focus timer', exact: true })
  await page.getByRole('button', { name: 'Focus timer', exact: true }).click()
  await expect(timer).toBeVisible()
  await expect.poll(async () => Math.abs(await page.evaluate(() => Date.now()) - Date.now())).toBeLessThan(5_000)
  const direct = timer.getByRole('listitem').filter({ hasText: directTitle })
  await direct.getByRole('button', { name: 'Review Quest effort', exact: true }).click()
  const directPicker = page.getByRole('dialog', { name: 'Review Focus effort', exact: true })
  await directPicker.getByRole('button', { name: 'Review minutes', exact: true }).click()
  const directReview = page.getByRole('dialog', { name: 'Confirm Quest effort', exact: true })
  await directReview.getByRole('button', { name: 'Confirm effort', exact: true }).click()
  const saved = page.getByRole('dialog', { name: 'Focus effort saved', exact: true })
  await expect(saved).toBeVisible()
  await saved.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(timer).toBeVisible()
  await expect(direct).toContainText('2 min confirmed as Quest effort')
  await expect(direct.getByRole('button', { name: 'Review Quest effort', exact: true })).toHaveCount(0)
  await expect(timer.getByRole('heading', { name: 'Completed history', exact: true })).toBeFocused()
  await page.screenshot({ path: info.outputPath('focus-effort-acknowledged-in-place.png') })
  const row = timer.getByRole('listitem').filter({ hasText: 'Calibrate reference spectrum' })
  await row.getByRole('button', { name: 'Review Quest effort', exact: true }).click()
  const picker = page.getByRole('dialog', { name: 'Review Focus effort', exact: true })
  await picker.getByLabel('Completed minutes (up to 2)').fill('1')
  await picker.getByRole('button', { name: 'Review minutes', exact: true }).click()
  const review = page.getByRole('dialog', { name: 'Confirm Quest effort', exact: true })
  await expect(review).toContainText('1 min on Calibrate reference spectrum')
  await page.screenshot({ path: info.outputPath('confirm-focus-quest-effort.png') })
  const attempts: string[] = []
  const routePath = '**' + path + '/' + focusId + '/quest-effort/confirm'
  await page.route(routePath, async route => {
    attempts.push(route.request().postData() ?? '')
    const response = await route.fetch()
    expect(response.status()).toBe(200)
    if (attempts.length === 1) await route.abort('failed')
    else await route.fulfill({ response })
  })
  await review.getByRole('button', { name: 'Confirm effort', exact: true }).click()
  await expect(review.getByRole('alert')).toBeVisible()
  await review.getByRole('button', { name: 'Close', exact: true }).click()
  await timer.getByRole('button', { name: 'Close focus', exact: true }).click()
  await page.getByRole('button', { name: 'Lock', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Unlock Synapse', exact: true })).toBeVisible()
  await page.getByLabel('App Lock passphrase').fill('synthetic databank demonstration')
  await page.getByRole('button', { name: 'Unlock', exact: true }).click()
  await unlockBrowserDrafts(page, draftCode)
  await page.getByRole('button', { name: /Recovery.*draft|Recover.*draft/i }).click()
  const recovery = page.getByRole('dialog', { name: 'Recovery drafts', exact: true })
  await recovery.getByRole('button', { name: /Calibrate reference spectrum.*Quest effort/ }).click()
  await expect(recovery.getByRole('status').filter({ hasText: 'Outcome unknown.' })).toBeVisible()
  await expect(recovery.getByRole('button', { name: 'Remove verified local copy', exact: true })).toHaveCount(0)
  await expect(recovery.getByRole('button', { name: 'Discard local effort request', exact: true })).toHaveCount(0)
  await expect(recovery.getByRole('button', { name: 'Export draft', exact: true })).toBeEnabled()
  await recovery.getByRole('button', { name: 'Check original effort save', exact: true }).click()
  await expect(recovery.getByText('Changes saved.', { exact: true })).toBeVisible()
  expect(attempts).toEqual([attempts[0], attempts[0]])
  const after = await (await context.request.get('/api/v1/progression/summary')).json() as { total_xp: string }
  expect(after.total_xp).toBe(before.total_xp)
  const task = await (await context.request.get('/api/v1/quests/' + questId)).json() as { quest: { status: string } }
  expect(task.quest.status).toBe('todo')
  await page.unroute(routePath)
  await recovery.getByRole('button', { name: 'Close recovery', exact: true }).click()
  await page.getByRole('button', { name: 'Focus timer', exact: true }).click()
  await expect(row).toContainText('1 min confirmed as Quest effort')
  await timer.getByRole('button', { name: 'Close focus', exact: true }).click()
}
