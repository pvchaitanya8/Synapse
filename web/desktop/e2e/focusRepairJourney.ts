import { expect, type BrowserContext, type Page, type TestInfo } from '@playwright/test'
import { unlockBrowserDrafts } from './browserDraftProtection'

export async function focusRepairJourney(page: Page, context: BrowserContext, info: TestInfo, draftCode: string) {
  const vault = new URL(page.url()).pathname.split('/')[2]
  const session = await (await context.request.get('/api/v1/auth/web/session')).json() as { csrf_token: string }
  const origin = new URL(page.url()).origin
  const headers = { 'X-CSRF-Token': session.csrf_token, Origin: origin }
  const questResponse = await context.request.post('/api/v1/vaults/' + vault + '/quests', {
    headers, data: { title: 'Temporary Focus context' },
  })
  expect(questResponse.status()).toBe(201)
  const { id: quest } = await questResponse.json() as { id: string }
  const focusPath = '/api/v1/vaults/' + vault + '/focus-sessions'
  const dates = new URLSearchParams({
    start: new Date(Date.now() - 86_400_000).toISOString(), end: new Date(Date.now() + 86_400_000).toISOString(),
  })
  const read = async () => {
    const response = await context.request.get(focusPath + '?' + dates)
    expect(response.status()).toBe(200)
    return (await response.json() as { items: { id: string; quest: unknown }[] }).items
  }
  const original = await read()
  const progression = await (await context.request.get('/api/v1/progression/summary')).json() as { total_xp: string }
  await page.goto('/workspace/' + vault + '/hub')
  await unlockBrowserDrafts(page, draftCode)
  const focus = page.getByRole('dialog', { name: 'Focus timer', exact: true })
  await page.getByRole('button', { name: 'Focus timer', exact: true }).click()
  await focus.getByLabel('Work minutes', { exact: true }).fill('1')
  await focus.getByRole('combobox', { name: 'Optional linked Quest', exact: true }).click()
  await page.getByRole('option', { name: 'Temporary Focus context', exact: true }).click()
  // This case drives the browser timer to its boundary. The earlier Focus
  // journey independently verifies an actual elapsed minute.
  await page.clock.install({ time: new Date(Date.now() - 60_000) })
  await focus.getByRole('button', { name: 'Start focus', exact: true }).click()
  expect((await context.request.delete('/api/v1/quests/' + quest, { headers })).status()).toBe(204)
  await page.clock.fastForward(60_250)
  await expect(focus.getByRole('alert')).toContainText('linked Quest is unavailable')
  await focus.getByRole('button', { name: 'Close focus', exact: true }).click()
  await page.getByRole('button', { name: /Recovery.*draft|Recover.*draft/i }).click()
  const recovery = page.getByRole('dialog', { name: 'Recovery drafts', exact: true })
  await recovery.getByRole('button', { name: /Focus.*1 minutes.*Completed Focus/ }).click()
  await recovery.getByRole('button', { name: 'Review saving without Quest', exact: true }).click()
  await expect(recovery.getByRole('button', { name: 'Save completed time without Quest', exact: true })).toBeEnabled()
  expect(await read()).toEqual(original)
  await page.screenshot({ path: info.outputPath('focus-unlinked-replacement-review.png') })

  const attempts: string[] = []
  const repairRoute = '**' + focusPath + '/repair'
  await page.route(repairRoute, async route => {
    attempts.push(route.request().postData() ?? '')
    const dispatched = await route.fetch()
    expect(dispatched.status()).toBe(200)
    if (attempts.length === 1) await route.abort('failed')
    else await route.fulfill({ response: dispatched })
  })
  await recovery.getByRole('button', { name: 'Save completed time without Quest', exact: true }).click()
  await expect(recovery.getByRole('button', { name: 'Check original replacement', exact: true })).toBeEnabled()
  await expect(recovery.getByRole('alert')).toBeVisible()
  await recovery.getByRole('button', { name: 'Check original replacement', exact: true }).click()
  await expect(recovery.getByText('Changes saved.', { exact: true })).toBeVisible()
  expect(attempts).toEqual([attempts[0], attempts[0]])
  const after = await read()
  expect(after).toHaveLength(original.length + 1)
  expect(after.find(row => !original.some(item => item.id === row.id))?.quest).toBeNull()
  expect((await (await context.request.get('/api/v1/progression/summary')).json()).total_xp).toBe(progression.total_xp)
  await page.unroute(repairRoute)
  await recovery.getByRole('button', { name: 'Close recovery', exact: true }).click()
}
