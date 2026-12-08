import AxeBuilder from '@axe-core/playwright'
import { expect, type Page, type TestInfo } from '@playwright/test'

export async function graphSavedViewsJourney(page: Page, info: TestInfo) {
  const vault = new URL(page.url()).pathname.split('/')[2]
  const root = `/api/v1/vaults/${vault}`
  const api = page.context().request
  const session = await api.get('/api/v1/auth/web/session')
  expect(session.ok()).toBe(true)
  const { csrf_token: csrf } = await session.json() as { csrf_token: string }
  const headers = { origin: new URL(page.url()).origin, 'x-csrf-token': csrf }
  const createPage = async (title: string) => {
    const response = await api.post(`${root}/pages`, { headers, data: { title } })
    expect(response.status()).toBe(201)
    return (await response.json() as { id: string }).id
  }
  const olderPage = await createPage('Original spectrum notes')
  const stablePage = 'Detector reference'
  await createPage(stablePage)
  const canvas = 'Research connection map'
  expect((await api.post(`${root}/canvases`, { headers, data: { title: canvas } })).status()).toBe(201)

  const nav = page.getByRole('complementary', { name: 'Workspace navigation', exact: true })
  const openGraph = () => nav.getByRole('button', { name: 'Knowledge graph', exact: true }).click()
  await openGraph()
  const graph = page.getByRole('region', { name: 'Knowledge graph workspace' })
  const filterTrigger = graph.getByRole('button', { name: 'Graph filters', exact: true })
  const filters = page.getByRole('dialog', { name: 'Graph filters', exact: true })
  const trigger = graph.getByRole('button', { name: 'Saved views', exact: true })
  const dialog = page.getByRole('dialog', { name: 'Saved Graph views', exact: true })
  const listMode = graph.getByRole('button', { name: 'List', exact: true })
  const rows = graph.getByLabel('Knowledge graph entities')
  await listMode.click()
  await expect(rows.getByRole('button', { name: new RegExp(canvas) })).toBeVisible()
  await filterTrigger.click()
  await filters.getByRole('checkbox', { name: 'Canvases', exact: true }).uncheck()
  await filters.getByRole('checkbox', { name: 'Blocks', exact: true }).uncheck()
  await filters.getByRole('button', { name: 'Apply', exact: true }).click()
  await expect(rows.getByRole('button', { name: new RegExp(canvas) })).toHaveCount(0)

  await trigger.press('Enter')
  await expect(dialog.getByText('No saved Graph views yet.')).toBeVisible()
  const name = 'Current bench notes'
  await dialog.getByRole('textbox', { name: 'View name', exact: true }).fill(name)
  const endpoint = '**/connected-graph/views/*'
  let original = ''
  await page.route(endpoint, async route => {
    expect(route.request().method()).toBe('PUT')
    original = new URL(route.request().url()).pathname.split('/').at(-1) ?? ''
    const receipt = await route.fetch()
    expect(receipt.ok()).toBe(true)
    await route.abort('failed')
  }, { times: 1 })
  await dialog.getByRole('button', { name: 'Save current view', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('Check the original Graph view save in Recovery.')
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await page.getByRole('button', { name: /recovery draft/i }).click()
  const recovery = page.getByRole('dialog', { name: 'Recovery drafts', exact: true })
  await recovery.getByRole('button', { name: /Original Graph view save/ }).click()
  const receipt = page.waitForResponse(response => response.url().endsWith('/views/' + original)
    && response.request().method() === 'GET')
  await recovery.getByRole('button', { name: 'Check original view save', exact: true }).click()
  expect((await receipt).status()).toBe(200)
  await expect(recovery.getByText('Changes saved.', { exact: true })).toBeVisible()
  await recovery.getByRole('button', { name: 'Close recovery', exact: true }).click()

  expect((await api.delete(`/api/v1/pages/${olderPage}`, { headers })).status()).toBe(204)
  const newTitle = 'Late calibration notes'
  await createPage(newTitle)
  await nav.getByRole('button', { name: 'Home', exact: true }).click()
  await openGraph()
  await trigger.click()
  const reopen = dialog.getByRole('button', { name: `Open ${name}`, exact: true })
  await expect(reopen).toBeVisible()
  await page.screenshot({ path: info.outputPath('graph-saved-views-1280x832.png') })
  await reopen.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(listMode).toHaveAttribute('aria-pressed', 'true')
  await expect(rows.getByRole('button', { name: new RegExp(newTitle) })).toBeVisible()
  await expect(rows.getByRole('button', { name: new RegExp(stablePage) })).toBeVisible()
  await expect(rows.getByRole('button', { name: /Original spectrum notes|Research connection map/ })).toHaveCount(0)
  await filterTrigger.click()
  await expect(filters.getByRole('checkbox', { name: 'Blocks', exact: true })).not.toBeChecked()
  await filters.getByRole('button', { name: 'Apply', exact: true }).click()

  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await trigger.click()
  await expect(reopen).toBeVisible()
  expect((await new AxeBuilder({ page }).include('.graph-saved-view-dialog')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await page.screenshot({ path: info.outputPath('graph-saved-views-390x844.png') })
  await dialog.getByRole('button', { name: `Remove ${name}`, exact: true }).click()
  await dialog.getByRole('button', { name: 'Remove saved view', exact: true }).click()
  await expect(dialog.getByRole('status')).toHaveText('Graph view removed.')
  await dialog.getByRole('button', { name: 'Refresh saved views', exact: true }).click()
  await expect(dialog.getByText('No saved Graph views yet.')).toBeVisible()
  expect(await (await api.get(`${root}/connected-graph/views`)).json()).toEqual([])

  await dialog.getByRole('textbox', { name: 'View name', exact: true }).fill('Unsent research view')
  await page.route(endpoint, route => route.abort('failed'), { times: 1 })
  await dialog.getByRole('button', { name: 'Save current view', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('Check the original Graph view save in Recovery.')
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('button', { name: /recovery draft/i }).click()
  await recovery.getByRole('button', { name: /Original Graph view save/ }).click()
  await recovery.getByRole('button', { name: 'Check original view save', exact: true }).click()
  await expect(recovery.getByText(/No view was saved with this identity/)).toBeVisible()
  await recovery.getByRole('button', { name: 'Discard local copy', exact: true }).click()
  const discard = page.getByRole('dialog', { name: 'Discard recovery draft?', exact: true })
  await expect(discard.getByText(/Any acknowledged view stays saved in its Vault/)).toBeVisible()
  await discard.getByRole('button', { name: 'Discard draft', exact: true }).click()
  await expect(recovery.getByText('Draft discarded.', { exact: true })).toBeVisible()
  expect(await (await api.get(`${root}/connected-graph/views`)).json()).toEqual([])
}
