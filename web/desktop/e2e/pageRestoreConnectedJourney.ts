import AxeBuilder from '@axe-core/playwright'
import { expect, type Page, type TestInfo } from '@playwright/test'
import { unlockBrowserDrafts } from './browserDraftProtection'

export async function pageRestoreConnectedJourney(page: Page, info: TestInfo, draftCode: string) {
  const title = 'Restore bench notebook'
  const version = 'Initial detector readings'
  const sidebar = page.getByRole('complementary', { name: 'Workspace navigation', exact: true })
  await sidebar.getByRole('button', { name: 'Pages', exact: true }).click()
  await page.getByRole('button', { name: 'New page', exact: true }).click()
  const titleField = page.getByRole('textbox', { name: 'Page title', exact: true })
  await expect(titleField).toHaveValue('Untitled')
  const recordUrl = page.url()
  const recordId = new URL(recordUrl).pathname.split('/').at(-1)
  const api = page.context().request
  const auth = await api.get('/api/v1/auth/web/session')
  expect(auth.status()).toBe(200)
  const { csrf_token: csrf } = await auth.json() as { csrf_token: string }
  const headers = { 'x-csrf-token': csrf, origin: new URL(recordUrl).origin }
  const read = async () => {
    const response = await api.get(`/api/v1/pages/${recordId}`)
    expect(response.status()).toBe(200)
    return await response.json() as { blocks: { id: string; content: string }[] }
  }
  const versions = async () => {
    const response = await api.get(`/api/v1/pages/${recordId}/versions`)
    expect(response.status()).toBe(200)
    return await response.json() as { title: string; created_by: string; content_snapshot: string }[]
  }
  await titleField.fill(title)
  await titleField.blur()
  const text = page.getByRole('textbox', { name: 'Page block: Text', exact: true }).first()
  await text.fill('First optical reading')
  await text.blur()
  await expect.poll(async () => (await read()).blocks[0].content).toContain('First optical reading')
  await page.getByRole('button', { name: 'Save version', exact: true }).click()
  const name = page.getByRole('dialog', { name: 'Save page version', exact: true })
  await name.getByRole('textbox', { name: 'Version title', exact: true }).fill(version)
  await name.getByRole('button', { name: 'Save version', exact: true }).click()
  await expect(name).toBeHidden()
  expect((await versions()).map(item => item.title)).toEqual([version])

  await text.fill('Second optical reading')
  await text.blur()
  await expect.poll(async () => (await read()).blocks[0].content).toContain('Second optical reading')
  await page.getByRole('button', { name: 'History', exact: true }).click()
  const history = page.getByRole('dialog', { name: title, exact: true })
  await history.getByRole('button', { name: 'Restore', exact: true }).click()
  await expect(history.getByRole('region', { name: 'Current saved Page', exact: true })).toContainText('Second optical reading')
  await expect(history.getByRole('region', { name: 'Selected snapshot', exact: true })).toContainText('First optical reading')
  expect((await versions()).map(item => item.title)).toEqual([version])
  await page.screenshot({ path: info.outputPath('named-page-restore-1280x832.png') })

  const original = (await read()).blocks[0].id
  const changed = await api.patch(`/api/v1/blocks/${original}`, { headers, data: { content: JSON.stringify({
    type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Intervening optical reading' }] }],
  }) } })
  expect(changed.status()).toBe(200)
  await history.getByRole('button', { name: 'Restore reviewed version', exact: true }).click()
  await expect(history.getByRole('alert')).toBeVisible()
  expect((await versions()).map(item => item.title)).toEqual([version])
  expect((await read()).blocks[0].content).toContain('Intervening optical reading')

  await page.reload()
  await unlockBrowserDrafts(page, draftCode)
  const openRecovery = async () => {
    await page.getByRole('button', { name: /recovery draft/i }).click()
    const recovery = page.getByRole('dialog', { name: 'Recovery drafts', exact: true })
    await recovery.getByRole('button', { name: new RegExp(title) }).click()
    return recovery
  }
  let recovery = await openRecovery()
  await expect(recovery.getByRole('alert')).toContainText('saved Page changed')
  await expect(recovery.getByRole('region', { name: 'Current saved Page', exact: true })).toContainText('Intervening optical reading')
  await recovery.getByRole('button', { name: 'Review replacement', exact: true }).click()
  const writes: string[] = []
  const path = '**/api/v1/sync/push'
  await page.route(path, async route => {
    const body = route.request().postData() ?? ''
    if (route.request().method() !== 'POST' || !body.includes('RESTORE_PAGE')) { await route.fallback(); return }
    writes.push(body)
    const real = await route.fetch()
    expect(real.status()).toBe(200)
    expect(await real.json()).toMatchObject({ rejected: [] })
    if (writes.length === 1) await route.abort('failed')
    else await route.fulfill({ response: real })
  })
  const lost = page.waitForEvent('requestfailed', request =>
    request.url().endsWith('/sync/push') && (request.postData() ?? '').includes('RESTORE_PAGE'))
  await recovery.getByRole('button', { name: 'Approve replacement', exact: true }).click()
  await lost
  await expect(recovery.getByRole('alert')).toContainText(/outcome|retry|network|fetch/i)
  expect(writes).toHaveLength(1)
  await page.reload()
  await unlockBrowserDrafts(page, draftCode)
  recovery = await openRecovery()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await expect(recovery.getByRole('button', { name: 'Verify acknowledgment', exact: true })).toBeEnabled()
  expect((await new AxeBuilder({ page }).include('.page-restore-review').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await page.screenshot({ path: info.outputPath('named-page-restore-recovery-390x844.png') })
  await recovery.getByRole('button', { name: 'Verify acknowledgment', exact: true }).click()
  await expect(recovery.getByText('Changes saved.', { exact: true })).toBeVisible()
  expect(writes).toHaveLength(1)
  await page.unroute(path)
  const restored = (await read()).blocks
  expect(restored).toHaveLength(1)
  expect(restored[0].id).toBe(original)
  expect(restored[0].content).toContain('First optical reading')
  const historyRows = await versions()
  expect(historyRows).toHaveLength(2)
  expect(historyRows.find(item => item.created_by === 'auto')?.content_snapshot).toContain('Intervening optical reading')
}
