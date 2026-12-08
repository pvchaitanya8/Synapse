import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page, type TestInfo } from '@playwright/test'

export async function databankProvenanceJourney(page: Page, info: TestInfo) {
  const [, , vault] = new URL(page.url()).pathname.split('/')
  const root = `/api/v1/vaults/${vault}/databank`
  const api = page.context().request
  const timeout = 12_000
  const session = await test.step('Check the browser session before filing',
    () => api.get('/api/v1/auth/web/session', { timeout }))
  expect(session.ok()).toBe(true)
  const { csrf_token: csrf } = await session.json() as { csrf_token: string }
  const headers = { origin: new URL(page.url()).origin, 'x-csrf-token': csrf }
  const captureTitle = 'Original detector observation'
  const capture = await test.step('Prepare the original Capture', () => api.post('/api/v1/captures', { headers, timeout, data: {
    vault_id: vault, title: captureTitle, body: 'Synthetic observation kept at its source.',
  } }))
  expect(capture.status()).toBe(201)
  const original = await capture.json() as { id: string; hlc_timestamp: string }
  const file = async (name: string, title: string, disposition: 'keep' | 'archive') => {
    const collection = crypto.randomUUID(), record = crypto.randomUUID()
    const path = `${root}/collections/${collection}`
    const created = await api.put(path, { headers, timeout, data: { operation_id: crypto.randomUUID(), name } })
    expect(created.ok()).toBe(true)
    const filed = await api.put(`${path}/records/${record}/from-capture`, { headers, timeout, data: {
      operation_id: crypto.randomUUID(), capture_id: original.id, expected_capture_revision: original.hlc_timestamp,
      expected_schema_revision: 1, title, disposition,
    } })
    expect(filed.ok()).toBe(true)
    return { path, collection, record, name, title }
  }
  const stillLive = await test.step('File a record and keep its source', () => file('Field studies', 'Canonical field record', 'keep'))
  const retiring = await test.step('File a second record and archive the source from the Inbox',
    () => file('Lab archive', 'Reviewed lab record', 'archive'))
  const nav = page.getByRole('complementary', { name: 'Workspace navigation', exact: true })
  await nav.getByRole('button', { name: 'Capture', exact: true }).click()
  // Fixture writes used a separate API client and bypassed workspace invalidation.
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  const filedTab = page.getByRole('tab', { name: /^Filed\s*1$/ })
  await expect(filedTab).toBeVisible()
  await filedTab.click()
  await page.getByRole('button', { name: `Open ${captureTitle}`, exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Capture details' })
  const filedRecords = editor.getByRole('region', { name: 'Filed Databank records' })
  const related = page.getByRole('button', { name: /^Related context/ })
  const context = page.getByRole('region', { name: 'Collection context' })
  const showContext = async () => {
    await expect(related).toBeVisible()
    if (await related.getAttribute('aria-expanded') !== 'true') await related.click()
    await expect(context).toBeVisible()
  }
  await expect(filedRecords.getByRole('button', { name: `Open ${retiring.title}`, exact: true })).toBeVisible()
  await filedRecords.getByRole('button', { name: `Open ${stillLive.title}`, exact: true }).press('Enter')
  await expect(page).toHaveURL(new RegExp('/page/' + stillLive.record + '$'))
  await expect(page.getByRole('textbox', { name: 'Page title' })).toHaveValue(stillLive.title)
  await showContext()
  await expect(context).toContainText(stillLive.name)
  await expect(context).toContainText(captureTitle)
  await expect(context).toContainText('Kept when filed')
  await context.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('filing-provenance-page-1280x832.png') })
  await context.getByRole('button', { name: 'Open Collection', exact: true }).click()
  await expect(page).toHaveURL(new RegExp('/databank/' + stillLive.collection + '$'))
  await page.getByRole('button', { name: stillLive.title, exact: true }).click()
  await expect(page).toHaveURL(new RegExp('/page/' + stillLive.record + '$'))
  await showContext()
  await context.getByRole('button', { name: 'Open source Capture', exact: true }).press('Enter')
  await expect(page).toHaveURL(new RegExp('capture=' + original.id))
  await expect(editor.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(captureTitle)

  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  const unavailable = filedRecords.getByRole('button', { name: `Open ${retiring.title}`, exact: true })
  await expect(unavailable).toBeVisible()
  await filedRecords.scrollIntoViewIfNeeded()
  expect((await new AxeBuilder({ page }).include('.databank-provenance')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await page.screenshot({ path: info.outputPath('filing-provenance-capture-390x844.png') })
  const retired = await api.post(`${retiring.path}/lifecycle`, { headers, timeout, data: {
    operation_id: crypto.randomUUID(), expected_revision: 1, is_deleted: true,
  } })
  expect(retired.ok()).toBe(true)
  await unavailable.click()
  await expect(filedRecords.getByRole('alert')).toContainText('This filed record is no longer available.')
  await expect(unavailable).toHaveCount(0)
  await expect(editor).toBeVisible()

  await filedRecords.getByRole('button', { name: `Open ${stillLive.title}`, exact: true }).click()
  await expect(page).toHaveURL(new RegExp('/page/' + stillLive.record + '$'))
  await showContext()
  const sourceLink = context.getByRole('button', { name: 'Open source Capture', exact: true })
  await expect(sourceLink).toBeVisible()
  expect((await api.delete(`/api/v1/captures/${original.id}`, { headers, timeout })).status()).toBe(204)
  await sourceLink.click()
  await expect(context.getByRole('alert')).toContainText('This filing link is no longer available.')
  await expect(sourceLink).toHaveCount(0)
  await expect(context).toContainText(stillLive.name)
  await expect(page.getByRole('textbox', { name: 'Page title' })).toHaveValue(stillLive.title)
}
