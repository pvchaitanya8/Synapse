import AxeBuilder from '@axe-core/playwright'
import { expect, type BrowserContext, type Page, type TestInfo } from '@playwright/test'
import { unlockBrowserDrafts } from './browserDraftProtection'

type SavedQuest = { id: string; title: string; priority: string; due_date: string | null; collection_id: string | null; my_day_date: string | null; status: string }

/** Actual ordinary-account production UI; only an acknowledged HTTP reply is deliberately lost. */
export async function pageQuestsJourney(page: Page, context: BrowserContext, info: TestInfo, draftCode: string) {
  const sourceUrl = page.url(), parts = new URL(sourceUrl).pathname.split('/'), vault = parts[2], pageId = parts.at(-1)!
  const session = await (await context.request.get('/api/v1/auth/web/session')).json() as { csrf_token: string }
  const headers = { 'X-CSRF-Token': session.csrf_token, Origin: new URL(sourceUrl).origin }
  const seeded = await context.request.post(`/api/v1/vaults/${vault}/quest-collections`, { headers, data: { name: 'Instrument follow-up' } })
  expect(seeded.status()).toBe(201)
  const collection = await seeded.json() as { id: string }
  const title = 'Investigate reference peak', preview = page.getByRole('dialog', { name: 'Private Quest preview', exact: true })
  const blocks = page.getByLabel('Page block: Text', { exact: true })
  await expect(blocks.first()).toBeVisible()
  const sourceBlocks = async () => {
    const response = await context.request.get(`/api/v1/pages/${pageId}`)
    expect(response.status()).toBe(200)
    const source = await response.json() as { blocks: { id: string; block_type: string; ordering_index: string; content_hash: string }[] }
    return source.blocks.filter(item => item.block_type === 'text')
  }
  // Exercise an existing synthetic Cloud rank, preserving its identity and body.
  const retained = (await sourceBlocks())[0]
  expect(retained).toBeDefined()
  const legacy = await context.request.patch(`/api/v1/blocks/${retained.id}`, { headers, data: { ordering_index: 'a0' } })
  expect(legacy.status()).toBe(200)
  await page.reload(); await unlockBrowserDrafts(page, draftCode)
  const originalBlockIds = (await sourceBlocks()).map(item => item.id)
  await expect(blocks).toHaveCount(originalBlockIds.length)
  const savedBlock = page.waitForResponse(response => {
    if (new URL(response.url()).pathname !== '/api/v1/sync/push' || response.request().method() !== 'POST') return false
    const body = response.request().postDataJSON() as { items?: { entity_type: string; entity_id: string; payload?: { page_id?: string } }[] }
    return body.items?.some(item => item.entity_type === 'block' && item.payload?.page_id === pageId
      && !originalBlockIds.includes(item.entity_id)) ?? false
  }, { timeout: 15_000 })
  await page.getByRole('button', { name: '+ Add Block', exact: true }).click()
  const acknowledgment = await savedBlock
  expect(acknowledgment.status()).toBe(200)
  expect(await acknowledgment.json()).toMatchObject({ accepted: 1, rejected: [] })
  await expect.poll(sourceBlocks).toHaveLength(originalBlockIds.length + 1)
  expect((await sourceBlocks()).find(item => item.id === retained.id)).toMatchObject({ ordering_index: 'a0', content_hash: retained.content_hash })
  await expect(blocks).toHaveCount(originalBlockIds.length + 1)
  const block = blocks.last()
  await block.click(); await page.keyboard.insertText('/[]')
  await expect(preview).toBeVisible()
  await expect(preview.getByLabel('Quest title', { exact: true })).toBeFocused()
  await preview.getByLabel('Quest title', { exact: true }).fill(title)
  await preview.getByLabel('Notes', { exact: true }).fill('Compare the authorized optical readings.')
  await preview.getByRole('button', { name: 'Add step', exact: true }).click()
  await preview.getByLabel('Step 1', { exact: true }).fill('Compare controls')
  await preview.getByRole('button', { name: 'Add step', exact: true }).click()
  await preview.getByLabel('Deadline date', { exact: true }).fill('2026-12-')
  expect((await new AxeBuilder({ page }).include('.page-quest-dialog').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await preview.locator('.page-quest-content').evaluate(element => { element.scrollTop = 0 })
  await page.screenshot({ path: info.outputPath('page-quest-preview-1280x832.png') })
  await preview.getByRole('button', { name: 'Keep and close', exact: true }).click()
  await expect(preview).toHaveCount(0)
  await expect(block).toBeFocused()
  await page.getByRole('button', { name: 'Lock', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Unlock Synapse', exact: true })).toBeVisible()
  await page.getByLabel('App Lock passphrase').fill('synthetic databank demonstration')
  await page.getByRole('button', { name: 'Unlock', exact: true }).click()
  await unlockBrowserDrafts(page, draftCode)
  await page.getByRole('button', { name: /Recovery.*draft|Recover.*draft/i }).click()
  const recovery = page.getByRole('dialog', { name: 'Recovery drafts', exact: true })
  await recovery.getByRole('button', { name: /Investigate reference peak.*Preview/ }).click()
  await expect(recovery.getByLabel('Deadline date', { exact: true })).toHaveValue('2026-12-')
  await expect(recovery.getByLabel('Step 1', { exact: true })).toHaveValue('Compare controls')
  await expect(recovery.getByLabel('Step 2', { exact: true })).toHaveValue('')
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' })
  await page.setViewportSize({ width: 390, height: 844 })
  await recovery.getByLabel('Step 2', { exact: true }).fill('Repeat readings')
  await recovery.getByLabel('Deadline date', { exact: true }).fill('2026-12-02')
  await recovery.getByLabel('Deadline time', { exact: true }).fill('09:00')
  await recovery.getByRole('combobox', { name: 'Priority', exact: true }).click()
  await page.getByRole('option', { name: 'High', exact: true }).click()
  await recovery.getByRole('combobox', { name: 'Quest Collection', exact: true }).click()
  await page.getByRole('option', { name: 'Instrument follow-up', exact: true }).click()
  await recovery.getByLabel('Add to My Day without changing the deadline').check()
  await recovery.getByRole('button', { name: 'Review Quest', exact: true }).click()
  await expect(recovery.getByText(/Reviewed: one private Quest, 2 steps/)).toBeVisible()
  expect((await new AxeBuilder({ page }).include('.recovery-dialog').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  expect(await recovery.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  for (const name of ['Create reviewed Quest', 'Keep and close', 'Discard private Quest draft']) {
    const button = recovery.getByRole('button', { name, exact: true })
    await button.scrollIntoViewIfNeeded()
    expect(await button.evaluate(element => element.scrollHeight <= element.clientHeight + 1 && element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  }
  await page.screenshot({ path: info.outputPath('page-quest-recovery-390x844.png') })
  const bodies: string[] = []
  const operationRoute = '**/api/v1/vaults/*/page-quests/*'
  await page.route(operationRoute, async route => {
    if (route.request().method() !== 'PUT') return route.continue()
    bodies.push(route.request().postData()!)
    const response = await route.fetch()
    expect(response.status()).toBe(200)
    if (bodies.length === 1) return route.abort('failed')
    return route.fulfill({ response })
  })
  await recovery.getByRole('button', { name: 'Create reviewed Quest', exact: true }).click()
  await expect(recovery.getByRole('button', { name: 'Check original save', exact: true })).toBeEnabled()
  await recovery.getByRole('button', { name: 'Check original save', exact: true }).click()
  await expect(recovery.getByText('Changes saved.', { exact: true })).toBeVisible()
  expect(bodies).toHaveLength(2); expect(bodies[0]).toBe(bodies[1])
  await page.unroute(operationRoute)
  await recovery.getByRole('button', { name: 'Close recovery', exact: true }).click()
  const list = await context.request.get(`/api/v1/vaults/${vault}/quests`)
  expect(list.status()).toBe(200)
  const matching = (await list.json() as SavedQuest[]).filter(item => item.title === title)
  expect(matching).toHaveLength(1)
  const quest = matching[0], originalDeadline = quest.due_date
  expect(quest).toMatchObject({ priority: 'high', collection_id: collection.id, status: 'todo' })
  expect(quest.my_day_date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  expect(originalDeadline).toBeTruthy()
  const details = await (await context.request.get(`/api/v1/quests/${quest.id}`)).json() as { subtasks: { title: string }[] }
  expect(details.subtasks.map(step => step.title)).toEqual(['Compare controls', 'Repeat readings'])
  const source = await (await context.request.get(`/api/v1/pages/${pageId}`)).json()
  expect(JSON.stringify(source)).not.toContain(title)
  const openQuest = async () => {
    await page.goto(`/workspace/${vault}/quests`); await unlockBrowserDrafts(page, draftCode)
    await page.locator(`[data-quest-open="${quest.id}"]`).first().click()
    await expect(page.getByRole('textbox', { name: 'Quest title', exact: true })).toHaveValue(title)
  }
  await page.setViewportSize({ width: 1280, height: 832 }); await page.emulateMedia({ colorScheme: 'dark' })
  await openQuest()
  await expect(page.getByRole('button', { name: 'Open Reference peak', exact: true })).toBeEnabled()
  const myDay = page.getByRole('checkbox', { name: 'My Day', exact: true })
  await myDay.click()
  await expect.poll(async () => ((await (await context.request.get(`/api/v1/quests/${quest.id}`)).json()) as { quest: SavedQuest }).quest.my_day_date).toBeNull()
  await expect(myDay).not.toBeChecked(); await expect(myDay).toBeEnabled()
  await myDay.click()
  await expect.poll(async () => ((await (await context.request.get(`/api/v1/quests/${quest.id}`)).json()) as { quest: SavedQuest }).quest.my_day_date).toBeTruthy()
  await expect(myDay).toBeChecked()
  expect(((await (await context.request.get(`/api/v1/quests/${quest.id}`)).json()) as { quest: SavedQuest }).quest.due_date).toBe(originalDeadline)
  await page.screenshot({ path: info.outputPath('page-quest-details-1280x832.png') })
  await page.getByRole('button', { name: 'Open Reference peak', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Page title', exact: true })).toHaveValue('Reference peak')
  expect((await context.request.delete(`/api/v1/pages/${pageId}`, { headers })).status()).toBe(204)
  await openQuest()
  await expect(page.getByRole('button', { name: 'Open Linked item unavailable', exact: true })).toBeDisabled()
  await page.goto(`/workspace/${vault}/trash`); await unlockBrowserDrafts(page, draftCode)
  await page.getByRole('button', { name: 'Restore Reference peak', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Restore Reference peak', exact: true })).toHaveCount(0)
  await openQuest()
  await expect(page.getByRole('button', { name: 'Open Reference peak', exact: true })).toBeEnabled()
}
