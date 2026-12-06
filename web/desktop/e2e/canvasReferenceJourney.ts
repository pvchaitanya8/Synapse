import { expect, type Page, type TestInfo } from '@playwright/test'

export async function canvasReferenceJourney(page: Page, info: TestInfo) {
  const sidebar = page.getByRole('complementary', { name: 'Workspace navigation' })
  await sidebar.getByRole('button', { name: 'Pages', exact: true }).click()
  await page.getByRole('button', { name: 'New page', exact: true }).click()
  const title = page.getByRole('textbox', { name: 'Page title', exact: true })
  await expect(title).toHaveValue('Untitled')
  const pageUrl = page.url()
  const pageId = new URL(pageUrl).pathname.split('/').at(-1)
  if (!pageId) throw new Error('The synthetic Page URL is missing its identity.')

  const rename = async (name: string) => {
    await title.fill(name)
    const saved = page.waitForResponse(response => response.url().endsWith('/api/v1/sync/push') && response.ok())
    await title.blur()
    await saved
  }
  await rename('Canonical field notes')
  await sidebar.getByRole('button', { name: 'Canvas', exact: true }).click()
  await page.getByRole('button', { name: 'New canvas', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Untitled canvas', exact: true })).toBeVisible()
  const canvasUrl = page.url()
  await page.getByRole('button', { name: 'Link page', exact: true }).focus()
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem', { name: 'Canonical field notes', exact: true }).click()
  const area = page.getByRole('application', { name: /^Canvas editor/ })
  await expect(area.getByText('Canonical field notes', { exact: true })).toBeVisible()
  const open = area.getByRole('button', { name: 'Open linked Page', exact: true })
  const canvasWrite = page.waitForResponse(response =>
    response.url().endsWith('/api/v1/sync/push') && response.request().postData()?.includes('"entity_type":"canvas_node"') === true,
  )
  await area.focus()
  await page.keyboard.press('ControlOrMeta+z')
  expect((await canvasWrite).ok()).toBe(true)
  await expect(open).toHaveCount(0)

  // Allow a real projection to complete while the optimistic redo is waiting on PostgreSQL.
  let releaseWrite: () => void = () => undefined
  const held = new Promise<void>(resolve => { releaseWrite = resolve })
  const syncPush = '**/api/v1/sync/push'
  await page.route(syncPush, async route => {
    if (route.request().postData()?.includes('"entity_type":"canvas_node"')) await held
    await route.continue()
  })
  try {
    const beforeCommit = page.waitForResponse(response => response.url().endsWith('/page-references') && response.ok())
    await area.focus()
    await page.keyboard.press('ControlOrMeta+Shift+z')
    expect(await (await beforeCommit).json()).toEqual({ items: [], partial: false })
    await expect(area.getByText('Page unavailable', { exact: true })).toBeVisible()
    releaseWrite()
    await expect(open).toBeEnabled()
    await expect(area.getByText('Canonical field notes', { exact: true })).toBeVisible()
  } finally {
    releaseWrite()
    await page.unroute(syncPush)
  }

  const updatedBlock = await page.evaluate(async id => {
    const session = await (await fetch('/api/v1/auth/web/session')).json() as { csrf_token: string }
    const { blocks } = await (await fetch(`/api/v1/pages/${id}`)).json() as { blocks: { id: string }[] }
    if (!blocks.length) throw new Error('No synthetic Page block was created.')
    const response = await fetch(`/api/v1/blocks/${blocks[0].id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrf_token },
      body: JSON.stringify({ content: JSON.stringify({ type: 'doc', content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'New observations saved elsewhere' }] },
      ] }) }),
    })
    return response.status
  }, pageId)
  expect(updatedBlock).toBe(200)
  await open.focus()
  await expect(open).toBeFocused()
  await page.screenshot({ path: info.outputPath('canvas-canonical-page-1280x832.png') })
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(pageUrl)
  await expect(title).toHaveValue('Canonical field notes')
  await expect(page.getByText('New observations saved elsewhere', { exact: true })).toBeVisible()
  await rename('Current field notes')
  await page.getByRole('button', { name: /^Related context/ }).click()
  await page.getByRole('button', { name: 'Canvas backlinks', exact: true }).click()
  const backlink = page.getByRole('button', { name: 'Untitled canvas', exact: true })
  await backlink.scrollIntoViewIfNeeded()
  await expect(backlink).toBeVisible()
  await page.screenshot({ path: info.outputPath('page-canvas-backlinks-1280x832.png') })
  await backlink.click()
  await expect(page).toHaveURL(canvasUrl)
  await expect(area.getByText('Current field notes', { exact: true })).toBeVisible()
  await expect(area.getByText('Canonical field notes', { exact: true })).toHaveCount(0)

  // Hold bytes from a real permitted read until the workspace observes Trash.
  let capturedRead: (title: string) => void = () => undefined
  const captured = new Promise<string>(resolve => { capturedRead = resolve })
  let releaseRead: () => void = () => undefined
  const pendingRead = new Promise<void>(resolve => { releaseRead = resolve })
  const linkPath = '**/canvases/*/page-references'
  let firstRead = true
  await page.route(linkPath, async route => {
    if (!firstRead) { await route.continue(); return }
    firstRead = false
    const response = await route.fetch()
    const envelope = await response.json() as { items: { page_title: string }[] }
    capturedRead(envelope.items[0]?.page_title ?? '')
    await pendingRead
    // The scoped request may already be aborted after the workspace refresh.
    await route.fulfill({ response }).catch(() => undefined)
  })
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    expect(await captured).toBe('Current field notes')
    const retired = await page.evaluate(async id => {
      const session = await (await fetch('/api/v1/auth/web/session')).json() as { csrf_token: string }
      const result = await fetch(`/api/v1/pages/${id}`, {
        method: 'DELETE', headers: { 'X-CSRF-Token': session.csrf_token },
      })
      return result.status
    }, pageId)
    expect(retired).toBe(204)
    await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
    await expect(area.getByText('Page unavailable', { exact: true })).toBeVisible()
    releaseRead()
    await expect(page).toHaveURL(canvasUrl)
    await expect(open).toBeDisabled()
    await expect(area.getByText('Current field notes', { exact: true })).toHaveCount(0)
  } finally {
    releaseRead()
    await page.unroute(linkPath)
  }
  await page.screenshot({ path: info.outputPath('canvas-page-retired-1280x832.png') })
}
