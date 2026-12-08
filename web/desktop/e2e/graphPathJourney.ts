import AxeBuilder from '@axe-core/playwright'
import { expect, type Page, type TestInfo } from '@playwright/test'

export async function graphPathJourney(page: Page, info: TestInfo) {
  const vault = new URL(page.url()).pathname.split('/')[2]
  const root = `/api/v1/vaults/${vault}`
  const api = page.context().request
  const session = await api.get('/api/v1/auth/web/session')
  expect(session.ok()).toBe(true)
  const { csrf_token: csrf } = await session.json() as { csrf_token: string }
  const headers = { origin: new URL(page.url()).origin, 'x-csrf-token': csrf }
  const createPage = async (title: string) => {
    const created = await api.post(`${root}/pages`, { headers, data: { title } })
    expect(created.status()).toBe(201)
    return (await created.json() as { id: string }).id
  }
  const titles = ['Spectral research overview', 'Detector calibration procedure', 'Field observation notes']
  const start = await createPage(titles[0])
  const intermediate = await createPage(titles[1])
  const destination = await createPage(titles[2])
  for (const [source, target] of [[start, intermediate], [destination, intermediate]]) {
    const relationship = await api.post(`${root}/graph-edges`, { headers, data: {
      source_entity_type: 'page', source_entity_id: source,
      target_entity_type: 'page', target_entity_id: target, edge_type: 'references',
    } })
    expect(relationship.status()).toBe(201)
  }

  const nav = page.getByRole('complementary', { name: 'Workspace navigation', exact: true })
  const openGraph = () => nav.getByRole('button', { name: 'Knowledge graph', exact: true }).click()
  await openGraph()
  const graph = page.getByRole('region', { name: 'Knowledge graph workspace' })
  const toggle = graph.getByRole('button', { name: 'Relationship path', exact: true })
  const panel = page.getByRole('dialog', { name: 'Relationship path', exact: true })
  const find = panel.getByRole('button', { name: 'Find path', exact: true })
  const steps = panel.getByRole('list', { name: 'Path steps', exact: true })
  const enterChoices = async () => {
    const source = panel.getByRole('combobox', { name: 'Path start', exact: true })
    await source.focus()
    await source.press('Enter')
    await page.getByRole('option', { name: `${titles[0]} · Pages`, exact: true }).click()
    await panel.getByRole('combobox', { name: 'Path destination', exact: true }).click()
    await page.getByRole('option', { name: `${titles[2]} · Pages`, exact: true }).click()
  }
  const stage = page.locator('.knowledge-graph-workspace .graph-stage')
  const initialHeight = await stage.evaluate(element => element.clientHeight)
  await toggle.press('Enter')
  await enterChoices()
  await find.press('Enter')
  const pathItems = steps.getByRole('listitem')
  await expect(pathItems).toHaveCount(titles.length)
  for (const [index, title] of titles.entries()) {
    await expect(pathItems.nth(index).getByRole('button', { name: `${title} Pages`, exact: true })).toBeVisible()
  }
  await expect(steps).toContainText('along the link')
  await expect(steps).toContainText('against the link')
  expect(initialHeight).toBeGreaterThan(0)
  await expect.poll(() => stage.evaluate(element => element.clientHeight)).toBe(initialHeight)
  await page.screenshot({ path: info.outputPath('graph-path-1280x832.png') })
  await steps.getByRole('button', { name: `${titles[2]} Pages`, exact: true }).press('Enter')
  await expect(page.getByRole('textbox', { name: 'Page title' })).toHaveValue(titles[2])

  await openGraph()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await toggle.click()
  await enterChoices()
  await find.click()
  await expect(steps.getByRole('listitem')).toHaveCount(3)
  expect((await new AxeBuilder({ page }).include('.graph-path-dialog')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await page.screenshot({ path: info.outputPath('graph-path-390x844.png') })
  await page.setViewportSize({ width: 390, height: 520 })
  const lastStep = steps.getByRole('button', { name: `${titles[2]} Pages`, exact: true })
  await lastStep.scrollIntoViewIfNeeded()
  await expect(lastStep).toBeInViewport()

  const endpoint = '**/connected-graph/path?*'
  let downloaded!: (titles: string[]) => void
  const received = new Promise<string[]>(resolve => { downloaded = resolve })
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  await page.route(endpoint, async route => {
    const response = await route.fetch()
    expect(response.ok()).toBe(true)
    const body = await response.json() as { nodes: { title: string }[] }
    downloaded(body.nodes.map(node => node.title))
    await hold
    await route.fulfill({ response }).catch(() => undefined)
  })
  try {
    await find.click()
    expect(await received).toEqual(titles)
    expect((await api.delete(`/api/v1/pages/${intermediate}`, { headers })).status()).toBe(204)
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await expect(toggle).toBeFocused()
  } finally {
    release()
    await page.unroute(endpoint)
  }
  const refreshed = page.waitForResponse(response => response.url().endsWith('/connected-graph') && response.ok())
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await refreshed
  await toggle.click()
  await enterChoices()
  await find.click()
  await expect(panel.getByRole('status')).toHaveText('No path available.')
  await expect(steps).toHaveCount(0)
  await expect(panel.getByText(titles[1], { exact: true })).toHaveCount(0)
}
