import { expect, type Locator, type Page, type TestInfo } from '@playwright/test'

export async function graphAuthoringJourney(page: Page, info: TestInfo) {
  page.setDefaultTimeout(12_000)
  const vault = new URL(page.url()).pathname.split('/')[2]
  const root = `/api/v1/vaults/${vault}`
  const api = page.context().request
  const session = await api.get('/api/v1/auth/web/session')
  expect(session.ok()).toBe(true)
  const { csrf_token: csrf } = await session.json() as { csrf_token: string }
  const headers = { origin: new URL(page.url()).origin, 'x-csrf-token': csrf }
  const createPage = async (title: string) => {
    const result = await api.post(`${root}/pages`, { headers, data: { title } })
    expect(result.status()).toBe(201)
    return (await result.json() as { id: string }).id
  }
  const nav = page.getByRole('complementary', { name: 'Workspace navigation', exact: true })
  await nav.getByRole('button', { name: 'Pages', exact: true }).click()
  await page.getByRole('button', { name: 'New page', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Page title', exact: true })).toHaveValue('Untitled')
  const source = new URL(page.url()).pathname.split('/').at(-1)
  if (!source) throw new Error('The source Page is missing.')
  await createPage('Detector settings')
  await page.getByRole('button', { name: /^Related context/ }).click()
  const editor = page.locator('.entity-connections')
  const selectTarget = async (within: Locator, name: string) => {
    await within.getByRole('searchbox', { name: 'Find target', exact: true }).fill(name)
    await within.getByRole('combobox', { name: 'Connection target', exact: true }).click()
    await page.getByRole('option', { name, exact: true }).click()
    await within.getByRole('button', { name: 'Add connection', exact: true }).click()
  }
  await selectTarget(editor, 'Detector settings')
  await expect(editor.getByRole('button', { name: 'Remove connection to Detector settings', exact: true })).toBeVisible()
  await page.screenshot({ path: info.outputPath('graph-first-authored-link-1280x832.png') })

  const lateTarget = await createPage('Instrument protocol')
  const late = await api.post(`${root}/graph-edges`, { headers, data: {
    source_entity_type: 'page', source_entity_id: source, target_entity_type: 'page',
    target_entity_id: lateTarget, edge_type: 'references',
  } })
  expect(late.status()).toBe(201)
  const lateEdge = await late.json() as { id: string; hlc_timestamp: string }
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  const remove = editor.getByRole('button', { name: 'Remove connection to Instrument protocol', exact: true })
  await expect(remove).toBeVisible()
  await remove.click()
  const deleteReview = page.getByRole('dialog', { name: 'Remove connection to "Instrument protocol"?' })
  await expect(deleteReview).toBeVisible()
  const changed = await api.patch(`/api/v1/graph-edges/${lateEdge.id}`, {
    headers, params: { expected_hlc: lateEdge.hlc_timestamp }, data: { notes: 'Updated by another client' },
  })
  expect(changed.status()).toBe(200)
  await deleteReview.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(editor.getByRole('alert')).toContainText('The graph relationship changed.')
  await expect(remove).toBeVisible()
  await remove.click()
  await deleteReview.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(remove).toHaveCount(0)
  await expect(editor.getByRole('button', { name: 'Remove connection to Detector settings', exact: true })).toBeVisible()

  const retiringTitle = 'Retired target settings'
  const retiring = await createPage(retiringTitle)
  const targetPicker = editor.getByRole('combobox', { name: 'Connection target', exact: true })
  await editor.getByRole('searchbox', { name: 'Find target', exact: true }).fill(retiringTitle)
  await targetPicker.click()
  await page.getByRole('option', { name: retiringTitle, exact: true }).click()
  await expect(targetPicker).toContainText(retiringTitle)
  const deleted = await api.delete(`/api/v1/pages/${retiring}`, { headers })
  expect(deleted.status()).toBe(204)
  const targetRequest = /\/connected-graph\/targets\?/
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  let observed = () => {}
  const refreshed = new Promise<void>(resolve => { observed = resolve })
  let complete = () => {}
  const served = new Promise<void>(resolve => { complete = resolve })
  await page.route(targetRequest, async route => {
    try {
      const response = await route.fetch()
      expect(response.status()).toBe(200)
      expect(await response.json()).toMatchObject({ items: [] })
      observed()
      await held
      await route.fulfill({ response })
    } finally { complete() }
  }, { times: 1 })
  try {
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await refreshed
    await expect(targetPicker).not.toContainText(retiringTitle)
    await expect(editor.getByRole('button', { name: 'Add connection', exact: true })).toBeDisabled()
  } finally {
    release()
    await served
  }

  const capture = await api.post('/api/v1/captures', { headers, data: {
    title: 'Cold graph clip', body: 'Synthetic note', vault_id: vault,
  } })
  expect(capture.status()).toBe(201)
  const quest = await api.post(`${root}/quests`, { headers, data: { title: 'Check the calibration' } })
  expect(quest.status()).toBe(201)
  await nav.getByRole('button', { name: 'Quests', exact: true }).click()
  await page.getByRole('button', { name: 'Collections', exact: true }).click()
  await page.getByRole('menuitem', { name: /^Trash/ }).click()
  await expect(page.getByRole('heading', { name: 'Deleted quests', exact: true })).toBeVisible()
  await nav.getByRole('button', { name: 'Knowledge graph', exact: true }).click()
  const graph = page.getByRole('region', { name: 'Knowledge graph workspace', exact: true })
  const rows = graph.getByLabel('Knowledge graph entities')
  const details = graph.getByRole('complementary', { name: 'Selected entity details', exact: true })
  await graph.getByRole('button', { name: 'List', exact: true }).click()
  await rows.getByRole('button', { name: /Cold graph clip/ }).click()
  await selectTarget(details, 'Detector settings')
  await expect(details.getByRole('button', { name: 'Remove connection to Detector settings', exact: true })).toBeVisible()
  await rows.getByRole('button', { name: /Check the calibration/ }).click()
  await details.getByRole('button', { name: 'Open Quest', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/workspace/${vault}/quests[?]scope=all$`))
  await expect(page.getByRole('textbox', { name: 'Quest title', exact: true })).toHaveValue('Check the calibration')
}
