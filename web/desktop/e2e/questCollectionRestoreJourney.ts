import AxeBuilder from '@axe-core/playwright'
import { expect, type BrowserContext, type Page, type TestInfo } from '@playwright/test'
import { unlockBrowserDrafts } from './browserDraftProtection'

type Quest = { id: string; title: string; description: string | null; status: string; due_date: string | null; collection_id: string | null; ordering_index: string; is_deleted: boolean; hlc_timestamp: string; updated_at: string }

/** Current real records, protected review, and deliberate loss of an already saved reply. */
export async function questCollectionRestoreJourney(page: Page, context: BrowserContext, info: TestInfo, draftCode: string) {
  const origin = new URL(page.url()), vault = origin.pathname.split('/')[2]
  const session = await (await context.request.get('/api/v1/auth/web/session')).json() as { csrf_token: string }
  const headers = { 'X-CSRF-Token': session.csrf_token, Origin: origin.origin }
  const createCollection = async (name: string) => {
    const response = await context.request.post(`/api/v1/vaults/${vault}/quest-collections`, { headers, data: { name } })
    expect(response.status()).toBe(201)
    return response.json() as Promise<{ id: string; name: string }>
  }
  const collection = await createCollection('Spectral follow-ups'), destination = await createCollection('Reassigned work')
  const tasks: Quest[] = []
  for (const title of ['Untouched calibration', 'Edited in Inbox', 'Completed after deletion', 'Moved to another collection', 'Task remains in Trash']) {
    const response = await context.request.post(`/api/v1/vaults/${vault}/quests`, { headers, data: {
      title, description: 'Preserve original observations', collection_id: collection.id, due_date: '2030-01-02T09:00:00Z', priority: 'high',
    } })
    expect(response.status()).toBe(201)
    tasks.push(await response.json() as Quest)
  }
  expect((await context.request.delete(`/api/v1/quest-collections/${collection.id}`, { headers })).status()).toBe(204)
  for (const [task, fields] of [[tasks[1], { title: 'Edited in Inbox', description: 'Preserve the later notes', ordering_index: '0|nzzzzz:' }],
    [tasks[2], { status: 'done' }], [tasks[3], { collection_id: destination.id }]] as const) {
    expect((await context.request.patch(`/api/v1/quests/${task.id}`, { headers, data: fields })).status()).toBe(200)
  }
  expect((await context.request.delete(`/api/v1/quests/${tasks[4].id}`, { headers })).status()).toBe(204)
  const currentTask = async (id: string) => {
    const response = await context.request.get(`/api/v1/quests/${id}`)
    expect(response.status()).toBe(200)
    return (await response.json() as { quest: Quest }).quest
  }
  const before = new Map<string, Quest>()
  // Trash detail is read through the actual authorized pull projection.
  const snapshot = await (await context.request.get('/api/v1/sync/pull')).json() as { quests: Quest[] }
  for (const task of tasks) {
    const saved = snapshot.quests.find(row => row.id === task.id)
    expect(saved).toBeDefined(); before.set(task.id, saved!)
  }
  await page.setViewportSize({ width: 1280, height: 832 })
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'dark' })
  await page.goto(`/workspace/${vault}/quests`); await unlockBrowserDrafts(page, draftCode)
  const collections = page.locator('#quest-collections-trigger')
  await collections.focus(); await page.keyboard.press('Enter')
  await page.getByRole('menuitem', { name: /^Trash/ }).click()
  const trashCollection = page.getByRole('heading', { name: 'Deleted collections', exact: true }).locator('..').getByText(collection.name, { exact: true }).locator('..')
  const restore = trashCollection.getByRole('button', { name: 'Restore', exact: true })
  await restore.focus(); await page.keyboard.press('Enter')
  const preview = page.getByRole('dialog', { name: 'Restore Quest Collection', exact: true })
  await expect(preview).toBeVisible()
  const assertActionInViewport = async (scope: typeof preview, name: string) => {
    const action = scope.getByRole('button', { name, exact: true })
    const bounds = await action.boundingBox()
    expect(bounds).not.toBeNull()
    expect(bounds!.y).toBeGreaterThanOrEqual(0)
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(page.viewportSize()!.height)
  }
  const choice = (title: string) => preview.getByRole('checkbox', { name: `Move ${title} back to ${collection.name}`, exact: true })
  await expect(choice(tasks[0].title)).toBeChecked()
  await expect(choice(tasks[1].title)).not.toBeChecked()
  await expect(choice(tasks[3].title)).not.toBeChecked()
  await expect(choice(tasks[4].title)).toBeDisabled()
  await choice(tasks[1].title).check(); await choice(tasks[2].title).check()
  await expect(preview.getByText('Choices kept on this device; collection not restored yet.', { exact: true })).toBeVisible()
  expect((await new AxeBuilder({ page }).include('.page-quest-dialog').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await preview.locator('.collection-restore-body').evaluate(element => { element.scrollTop = 0 })
  await assertActionInViewport(preview, 'Restore collection')
  await page.screenshot({ path: info.outputPath('quest-collection-review-1280x832.png') })
  await preview.getByRole('button', { name: 'Keep and close', exact: true }).click()
  await expect(preview).toHaveCount(0)
  await expect(restore).toBeFocused()
  await page.getByRole('button', { name: 'Lock', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Unlock Synapse', exact: true })).toBeVisible()
  await page.getByLabel('App Lock passphrase').fill('synthetic databank demonstration')
  await page.getByRole('button', { name: 'Unlock', exact: true }).click()
  await unlockBrowserDrafts(page, draftCode)
  await page.getByRole('button', { name: /Recovery.*draft|Recover.*draft/i }).click()
  const recovery = page.getByRole('dialog', { name: 'Recovery drafts', exact: true })
  await recovery.getByRole('button', { name: /Spectral follow-ups.*Unsubmitted choices/ }).click()
  const retainedChoice = (title: string) => recovery.getByRole('checkbox', { name: `Move ${title} back to ${collection.name}`, exact: true })
  await expect(retainedChoice(tasks[1].title)).toBeChecked()
  await expect(retainedChoice(tasks[2].title)).toBeChecked()
  await expect(retainedChoice(tasks[3].title)).not.toBeChecked()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' })
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'light')
  await expect(recovery.locator('.collection-restore-body')).toHaveCSS('color', 'rgb(17, 30, 57)')
  expect((await new AxeBuilder({ page }).include('.recovery-dialog').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  for (const selector of ['.recovery-dialog', '.recovery-review', '.collection-restore-body']) {
    expect(await page.locator(selector).evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  }
  await recovery.getByRole('button', { name: 'Restore collection', exact: true }).scrollIntoViewIfNeeded()
  await assertActionInViewport(recovery, 'Restore collection')
  await page.screenshot({ path: info.outputPath('quest-collection-recovery-390x844.png') })
  const bodies: string[] = []
  await page.route(`**/api/v1/vaults/${vault}/quest-collection-restores/${collection.id}`, async route => {
    if (route.request().method() !== 'POST') { await route.continue(); return }
    bodies.push(route.request().postData() ?? '')
    if (bodies.length === 1) {
      const result = await route.fetch()
      expect(result.status()).toBe(200)
      await route.abort('failed')
    } else await route.continue()
  })
  await recovery.getByRole('button', { name: 'Restore collection', exact: true }).click()
  await expect(recovery.getByRole('button', { name: 'Check original restore', exact: true })).toBeVisible()
  await expect.poll(async () => (await currentTask(tasks[1].id)).collection_id).toBe(collection.id)
  await recovery.getByRole('button', { name: 'Check original restore', exact: true }).click()
  await expect(recovery.getByText('Changes saved.', { exact: true })).toBeVisible()
  expect(bodies).toHaveLength(2); expect(bodies[0]).toBe(bodies[1])
  const after = await (await context.request.get('/api/v1/sync/pull')).json() as { quests: Quest[] }
  for (const task of tasks) {
    const original = before.get(task.id)!, saved = after.quests.find(row => row.id === task.id)!
    expect(saved).toBeDefined()
    const changed = tasks.slice(0, 3).some(row => row.id === task.id)
    expect(saved.collection_id).toBe(changed ? collection.id : original.collection_id)
    for (const field of ['title', 'description', 'status', 'due_date', 'ordering_index', 'is_deleted'] as const) expect(saved[field]).toEqual(original[field])
    if (!changed) expect(saved.hlc_timestamp).toBe(original.hlc_timestamp)
  }
  await recovery.getByRole('button', { name: 'Close recovery', exact: true }).click()
  await page.reload(); await unlockBrowserDrafts(page, draftCode)
  expect((await currentTask(tasks[2].id)).status).toBe('done')

  // A direct Trash restore must refresh immediately, without Recovery's separate
  // parent refresh or waiting for the repository's five-second cache to expire.
  const direct = await createCollection('Direct restored collection')
  const created = await context.request.post(`/api/v1/vaults/${vault}/quests`, { headers,
    data: { title: 'Direct membership refresh', collection_id: direct.id } })
  expect(created.status()).toBe(201)
  const directQuest = await created.json() as Quest
  expect((await context.request.delete(`/api/v1/quest-collections/${direct.id}`, { headers })).status()).toBe(204)
  await page.reload(); await unlockBrowserDrafts(page, draftCode)
  await page.locator('#quest-collections-trigger').click()
  await page.getByRole('menuitem', { name: /^Trash/ }).click()
  const directTrash = page.getByRole('heading', { name: 'Deleted collections', exact: true }).locator('..')
  await directTrash.getByText(direct.name, { exact: true }).locator('..').getByRole('button', { name: 'Restore', exact: true }).click()
  const directPreview = page.getByRole('dialog', { name: 'Restore Quest Collection', exact: true })
  await expect(directPreview.getByRole('checkbox', { name: /Move Direct membership refresh back/ })).toBeChecked()
  await directPreview.getByRole('button', { name: 'Restore collection', exact: true }).click()
  await expect(directPreview).toHaveCount(0)
  await expect(directTrash.getByText(direct.name, { exact: true })).toHaveCount(0)
  await page.locator('#quest-collections-trigger').click()
  await page.getByRole('menuitem', { name: direct.name, exact: true }).click()
  await expect(page.getByRole('list', { name: 'Quests', exact: true }).locator(`[data-quest-open="${directQuest.id}"]`)).toBeVisible()
  expect((await currentTask(directQuest.id)).collection_id).toBe(direct.id)
}
