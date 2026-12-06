import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import AxeBuilder from '@axe-core/playwright'
import { expect, type Page, type TestInfo } from '@playwright/test'
import { unlockBrowserDrafts } from './browserDraftProtection'

type Artifact = {
  selection: { scope: string; items: { kind: string; id: string }[] }
  content: { pages: { id: string; title: string }[]; canvases: { id: string; title: string }[]; collections: { id: string }[] }
}

export async function contextualExportJourney(page: Page, info: TestInfo, url: string, code: string) {
  const origin = new URL(url).origin
  const vault = new URL(url).pathname.split('/')[2]
  const api = '/api/v1/vaults/' + vault
  const session = await page.request.get('/api/v1/auth/web/session')
  expect(session.ok()).toBe(true)
  const { csrf_token: csrf } = await session.json() as { csrf_token: string }
  const headers = { origin, 'x-csrf-token': csrf }
  const title = 'Export sample alpha'
  const canvasTitle = 'Visible spectrum sketch'
  const pageResponse = await page.request.post(api + '/pages', { headers, data: { title } })
  const canvasResponse = await page.request.post(api + '/canvases', { headers, data: { title: canvasTitle } })
  expect(pageResponse.status()).toBe(201)
  expect(canvasResponse.status()).toBe(201)
  const document = await pageResponse.json() as { id: string }
  const canvas = await canvasResponse.json() as { id: string }
  const collection = crypto.randomUUID()
  const created = await page.request.put(api + '/databank/collections/' + collection, {
    headers, data: { name: 'Own export fixtures', operation_id: crypto.randomUUID() },
  })
  expect(created.ok()).toBe(true)

  const selection = page.getByRole('dialog', { name: 'Export Cloud content', exact: true })
  const review = page.getByRole('dialog', { name: 'Review Cloud export', exact: true })
  const preview = async () => {
    const reply = page.waitForResponse(response => response.url().endsWith('/exports/preview') && response.ok())
    await selection.getByRole('button', { name: 'Preview export', exact: true }).click()
    const result = await (await reply).json() as { content_sha256: string }
    expect(result.content_sha256).toMatch(/^[a-f0-9]{64}$/)
    await expect(review).toBeVisible()
    return result.content_sha256
  }
  const save = async (digest: string) => {
    const pending = page.waitForEvent('download')
    await review.getByRole('button', { name: 'Download JSON', exact: true }).click()
    const download = await pending
    try {
      const bytes = await readFile(await download.path())
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(digest)
      return JSON.parse(bytes.toString('utf8')) as Artifact
    } finally { await download.delete() }
  }
  const open = async (route: string) => {
    await page.goto(origin + '/workspace/' + vault + '/' + route)
    await unlockBrowserDrafts(page, code)
  }

  await open('page/' + document.id)
  const exportPage = page.getByRole('button', { name: 'Export Page', exact: true })
  await expect(exportPage).toBeVisible()
  await exportPage.press('Enter')
  await expect(selection).toContainText(title)
  await expect(selection.getByRole('radio')).toHaveCount(0)
  await preview()
  await review.getByRole('button', { name: 'Back to editor', exact: true }).press('Enter')
  await expect(review).toHaveCount(0)
  await expect(exportPage).toBeFocused()
  await exportPage.press('Enter')
  await preview()
  await page.screenshot({ path: info.outputPath('cloud-export-from-page-1280x832.png') })

  const transfer = '**/exports/download'
  let substituted = 0
  let downloads = 0
  const onDownload = () => { downloads += 1 }
  page.on('download', onDownload)
  await page.route(transfer, async route => {
    const response = await route.fetch()
    expect(response.status()).toBe(200)
    const original = await response.text()
    const altered = original.replace(title, 'Export sample omega')
    expect(altered).not.toBe(original)
    expect(Buffer.byteLength(altered)).toBe(Buffer.byteLength(original))
    substituted += 1
    await route.fulfill({ response, body: altered })
  })
  try {
    await review.getByRole('button', { name: 'Download JSON', exact: true }).click()
    await expect(selection.getByRole('alert')).toContainText('The file did not match the reviewed export.')
    expect(substituted).toBe(1)
    expect(downloads).toBe(0)
  } finally {
    page.off('download', onDownload)
    await page.unroute(transfer)
  }
  const approvedPage = await save(await preview())
  expect(approvedPage.selection).toEqual({ scope: 'items', items: [{ kind: 'page', id: document.id }] })
  expect(approvedPage.content.pages.map(item => item.title)).toEqual([title])
  expect(approvedPage.content.canvases).toEqual([])
  await expect(exportPage).toBeFocused()

  await open('canvas/' + canvas.id)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'light')
  const exportCanvas = page.getByRole('button', { name: 'Export Canvas', exact: true })
  await exportCanvas.click()
  await expect(selection).toContainText(canvasTitle)
  const digest = await preview()
  const accessibility = await new AxeBuilder({ page }).include('.cloud-export-dialog')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()
  expect(accessibility.violations).toEqual([])
  await page.screenshot({ path: info.outputPath('cloud-export-from-canvas-390x844.png') })
  const approvedCanvas = await save(digest)
  expect(approvedCanvas.selection).toEqual({ scope: 'items', items: [{ kind: 'canvas', id: canvas.id }] })
  expect(approvedCanvas.content.canvases.map(item => item.title)).toEqual([canvasTitle])
  expect(approvedCanvas.content.pages).toEqual([])
  await expect(exportCanvas).toBeFocused()

  await open('databank/' + collection)
  await page.getByRole('button', { name: 'Export Collection', exact: true }).click()
  await expect(selection.getByRole('radio', { name: 'Whole Cloud Vault' })).toBeVisible()
  const approvedCollection = await save(await preview())
  expect(approvedCollection.selection).toEqual({ scope: 'items', items: [{ kind: 'collection', id: collection }] })
  expect(approvedCollection.content.collections.map(item => item.id)).toEqual([collection])

  const heading = page.getByRole('heading', { name: 'Databank', exact: true })
  const toolbar = page.locator('.databank-heading')
  const bankExport = toolbar.getByRole('button', { name: 'Export', exact: true })
  const newCollection = toolbar.getByRole('button', { name: 'New Collection', exact: true })
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await expect.poll(() => heading.evaluate(element => {
      const text = element.ownerDocument.createRange()
      text.selectNodeContents(element)
      return text.getClientRects().length
    })).toBe(1)
    const bounds = await toolbar.boundingBox()
    if (!bounds) throw new Error('Databank header is hidden')
    for (const action of [bankExport, newCollection]) {
      const button = await action.boundingBox()
      if (!button) throw new Error('Databank action is hidden')
      expect(button.x).toBeGreaterThanOrEqual(bounds.x)
      expect(button.x + button.width).toBeLessThanOrEqual(bounds.x + bounds.width)
      expect(button.height).toBeGreaterThanOrEqual(44)
    }
  }
  await bankExport.focus()
  await bankExport.press('Enter')
  await expect(selection).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(bankExport).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(newCollection).toBeFocused()
  await newCollection.press('Enter')
  await expect(page.getByRole('dialog', { name: 'New Collection' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(newCollection).toBeFocused()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: info.outputPath('databank-header-390x844.png') })
}
