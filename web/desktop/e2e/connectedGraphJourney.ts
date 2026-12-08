import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { unlockBrowserDrafts } from './browserDraftProtection'

export async function connectedGraphJourney(page: Page, info: TestInfo, draftCode: string) {
  const nav = page.getByRole('complementary', { name: 'Workspace navigation' })
  const label = 'Diffraction reference notes'
  await nav.getByRole('button', { name: 'Pages', exact: true }).click()
  await page.getByRole('button', { name: 'New page', exact: true }).click()
  const title = page.getByRole('textbox', { name: 'Page title', exact: true })
  await expect(title).toHaveValue('Untitled')
  const pageUrl = page.url()
  const id = new URL(pageUrl).pathname.split('/').at(-1)
  if (!id) throw new Error('The synthetic Page is missing its identity.')

  await title.fill(label)
  const renamed = page.waitForResponse(response => response.url().endsWith('/api/v1/sync/push') && response.ok())
  await title.blur()
  await renamed
  await nav.getByRole('button', { name: 'Canvas', exact: true }).click()
  await page.getByRole('button', { name: 'New canvas', exact: true }).click()
  const canvas = page.getByRole('application', { name: /^Canvas editor/ })
  await page.getByRole('button', { name: 'Link page', exact: true }).click()
  await page.getByRole('menuitem', { name: label, exact: true }).click()
  await expect(canvas.getByRole('button', { name: 'Open linked Page', exact: true })).toBeEnabled()

  const openGraph = () => nav.getByRole('button', { name: 'Knowledge graph', exact: true }).click()
  await openGraph()
  const graph = page.getByRole('region', { name: 'Knowledge graph workspace' })
  await expect(graph.getByRole('group', { name: 'Interactive relationship map' })).toBeVisible()
  await page.screenshot({ path: info.outputPath('connected-graph-1280x832.png') })
  await graph.getByRole('button', { name: 'List', exact: true }).click()
  const rows = graph.getByLabel('Knowledge graph entities')
  const row = rows.getByRole('button', { name: new RegExp(label) })
  await expect(row).toContainText('1 connection')
  await row.focus()
  await page.keyboard.press('Enter')
  const details = graph.getByRole('complementary', { name: 'Selected entity details' })
  await expect(details.getByText('Untitled canvas', { exact: true })).toBeVisible()
  await expect(details.getByText('Canvas reference / incoming', { exact: true })).toBeVisible()
  await expect(details.getByRole('button', { name: /Remove connection to/ })).toHaveCount(0)

  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 390, height: 844 })
  expect((await new AxeBuilder({ page }).include('.knowledge-graph-workspace')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await page.screenshot({ path: info.outputPath('connected-graph-list-390x844.png') })
  await details.getByRole('button', { name: 'Open Page', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(pageUrl)
  await expect(title).toHaveValue(label)

  await page.setViewportSize({ width: 1280, height: 832 })
  const searchButton = page.getByRole('button', { name: 'Search workspace', exact: true })
  await nav.getByRole('button', { name: 'Home', exact: true }).click()
  await searchButton.click()
  const search = page.getByRole('dialog', { name: 'Search workspace' })
  const searchInput = search.getByRole('textbox', { name: 'Search workspace', exact: true })
  const pageFilter = search.getByRole('button', { name: 'Pages', exact: true })
  await pageFilter.click()
  await searchInput.fill(label)
  await search.getByRole('button', { name: new RegExp(label) }).click()
  await expect(page).toHaveURL(pageUrl)
  await expect(title).toHaveValue(label)
  expect(await page.evaluate(() => history.state?.usr)).toEqual({
    synapseSearchVisit: expect.stringMatching(/^[0-9a-f-]{36}$/),
  })
  await page.goBack()
  await expect(searchInput).toHaveValue(label)
  await expect(pageFilter).toHaveAttribute('aria-pressed', 'true')
  const restoredResult = search.getByRole('button', { name: new RegExp(label) })
  await expect(restoredResult).toBeFocused()
  await page.goForward()
  await expect(page).toHaveURL(pageUrl)
  await expect(search).toBeHidden()
  await expect(title).toHaveValue(label)
  // Restoring the same entry repeatedly uses a fresh authorized projection.
  await page.goBack()
  await expect(searchInput).toHaveValue(label)
  await expect(pageFilter).toHaveAttribute('aria-pressed', 'true')
  await expect(restoredResult).toBeFocused()
  await search.getByRole('button', { name: 'Clear filters', exact: true }).click()
  await restoredResult.press('Enter')
  await expect(page).toHaveURL(pageUrl)

  await test.step('Browser Back wins over a held Search result validation', async () => {
    const target = new URL(pageUrl).pathname.split('/').at(-1)
    if (!target) throw new Error('The canonical Page is missing.')
    const validation = (url: URL) => url.pathname.endsWith('/search') && url.searchParams.get('target_id') === target
    let release = () => {}, delivered = () => {}
    let confirm!: (status: number) => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const captured = new Promise<number>(resolve => { confirm = resolve })
    const completed = new Promise<void>(resolve => { delivered = resolve })
    await nav.getByRole('button', { name: 'Pages', exact: true }).click()
    await expect(page).toHaveURL(/\/pages$/)
    await nav.getByRole('button', { name: 'Home', exact: true }).click()
    await searchButton.click()
    await searchInput.fill(label)
    const result = search.getByRole('button', { name: new RegExp(label) })
    await expect(result).toBeVisible()
    // A guarded POP can leave the Router on the current history entry.
    await page.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state })))
    await expect(searchInput).toHaveValue(label)
    await expect(result).toBeVisible()
    await page.route(validation, async route => {
      const response = await route.fetch()
      confirm(response.status())
      await gate
      try { await route.fulfill({ response }).catch(() => undefined) } finally { delivered() }
    }, { times: 1 })
    try {
      await result.click()
      expect(await captured).toBe(200)
      await page.goBack()
      await expect(page).toHaveURL(/\/pages$/)
      await expect(search).toHaveCount(0)
      release()
      await completed
      await expect(page).toHaveURL(/\/pages$/)
    } finally {
      release()
      await page.unroute(validation)
    }
    await page.goto(pageUrl)
    await unlockBrowserDrafts(page, draftCode)
    await expect(title).toHaveValue(label)
  })

  const session = await page.request.get('/api/v1/auth/web/session')
  expect(session.ok()).toBe(true)
  const { csrf_token: csrf } = await session.json() as { csrf_token: string }
  const headers = { origin: new URL(page.url()).origin, 'x-csrf-token': csrf }
  const vaultId = new URL(pageUrl).pathname.split('/')[2]
  await test.step('Same-Page Forward offers to keep unsaved changes and supports reviewed recovery', async () => {
    const baselineTitle = 'Search history draft baseline'
    const improvedTitle = 'Draft protected on same Page Forward'
    const created = await page.request.post('/api/v1/vaults/' + vaultId + '/pages', { headers, data: { title: baselineTitle } })
    expect(created.status()).toBe(201)
    const target = (await created.json() as { id: string }).id
    const targetUrl = new URL(target, pageUrl).toString()
    const openTarget = async () => {
      await searchButton.click()
      await searchInput.fill(baselineTitle)
      await search.getByRole('button', { name: new RegExp(baselineTitle) }).click()
      await expect(search).toHaveCount(0)
      await expect(page).toHaveURL(targetUrl)
      await expect(title).toHaveValue(baselineTitle)
    }
    await openTarget()
    const firstEntry = await page.evaluate(() => history.state?.key as string)
    await openTarget()
    const secondEntry = await page.evaluate(() => history.state?.key as string)
    expect(secondEntry).not.toBe(firstEntry)
    await page.goBack()
    await expect(searchInput).toHaveValue(baselineTitle)
    await search.getByRole('button', { name: 'Close search', exact: true }).click()
    await expect(title).toHaveValue(baselineTitle)
    await title.fill(improvedTitle)

    const leave = page.getByRole('dialog', { name: 'Keep your changes?', exact: true })
    await page.goForward()
    await leave.getByRole('button', { name: 'Stay on page', exact: true }).click()
    await expect(title).toHaveValue(improvedTitle)
    await expect.poll(() => page.evaluate(() => history.state?.key)).toBe(firstEntry)

    await page.goForward()
    await leave.getByRole('button', { name: 'Keep draft and leave', exact: true }).click()
    await expect.poll(() => page.evaluate(() => history.state?.key)).toBe(secondEntry)
    await expect(title).toHaveValue(baselineTitle)
    const stored = await page.request.get('/api/v1/pages/' + target)
    expect(stored.status()).toBe(200)
    expect(await stored.json()).toMatchObject({ page: { title: baselineTitle } })
    await page.getByRole('button', { name: /^\d+ recovery drafts?$/ }).click()
    const recovery = page.getByRole('dialog', { name: 'Recovery drafts', exact: true })
    await recovery.getByRole('button', { name: new RegExp(improvedTitle) }).click()
    await expect(recovery.getByRole('group', { name: 'Title' })).toContainText(improvedTitle)
    await recovery.getByRole('button', { name: 'Save reviewed changes', exact: true }).click()
    await expect(recovery.getByText('Changes saved.', { exact: true })).toBeVisible()
    await recovery.getByRole('button', { name: 'Close recovery', exact: true }).click()
    const saved = await page.request.get('/api/v1/pages/' + target)
    expect(saved.status()).toBe(200)
    expect(await saved.json()).toMatchObject({ page: { title: improvedTitle } })
    await nav.getByRole('button', { name: label, exact: true }).click()
    await expect(page).toHaveURL(pageUrl)
    await expect(title).toHaveValue(label)
  }, { timeout: 25_000 })

  const staleLabel = 'Retired search target'
  const stale = await page.request.post(`/api/v1/vaults/${vaultId}/pages`, { headers, data: { title: staleLabel } })
  expect(stale.status()).toBe(201)
  const staleId = (await stale.json() as { id: string }).id
  await searchButton.click()
  await searchInput.fill(staleLabel)
  const staleHit = search.getByRole('button', { name: new RegExp(staleLabel) })
  await expect(staleHit).toBeVisible()
  expect((await page.request.delete(`/api/v1/pages/${staleId}`, { headers })).status()).toBe(204)
  await staleHit.click()
  await expect(search.getByRole('alert')).toContainText('This result changed or is unavailable.')
  await expect(staleHit).toHaveCount(0)
  await expect(page).toHaveURL(pageUrl)

  await test.step('Forward checks authorization before mounting a previously visited Page', async () => {
    const retiredTitle = 'Retired before Forward'
    const created = await page.request.post('/api/v1/vaults/' + vaultId + '/pages', { headers, data: { title: retiredTitle } })
    expect(created.status()).toBe(201)
    const target = (await created.json() as { id: string }).id
    const retiredUrl = new URL(target, pageUrl).toString()
    await searchInput.fill(retiredTitle)
    await search.getByRole('button', { name: new RegExp(retiredTitle) }).click()
    await expect(page).toHaveURL(retiredUrl)
    await expect(title).toHaveValue(retiredTitle)
    await page.goBack()
    await expect(page).toHaveURL(pageUrl)
    await expect(searchInput).toHaveValue(retiredTitle)
    const recentTitle = page.locator('.research-nav-recent').getByText(retiredTitle, { exact: true })
    await expect(recentTitle).toHaveCount(1)
    expect((await page.request.delete('/api/v1/pages/' + target, { headers })).status()).toBe(204)

    const pull = (url: URL) => url.pathname === '/api/v1/sync/pull'
    const lookup = (url: URL) => url.pathname.endsWith('/search') && url.searchParams.get('target_id') === target
    let releasePull = () => {}, release = () => {}
    let pullStatus: number | null = null
    const heldPull = new Promise<void>(resolve => { releasePull = resolve })
    await page.route(pull, async route => {
      const response = await route.fetch()
      pullStatus = response.status()
      await heldPull
      await route.fulfill({ response })
    }, { times: 1 })
    let confirmation: { status: number; total: number } | null = null
    const held = new Promise<void>(resolve => { release = resolve })
    await page.route(lookup, async route => {
      const response = await route.fetch()
      const data = await response.json() as { total: number }
      confirmation = { status: response.status(), total: data.total }
      await held
      await route.fulfill({ response })
    }, { times: 1 })
    const forbiddenMounts = await page.evaluateHandle((retiredTitle) => {
      const mounts: string[] = []
      const inspect = (nodes: NodeListOf<Node>) => {
        for (const node of nodes) {
          if (!(node instanceof Element)) continue
          const inputs = node instanceof HTMLInputElement ? [node] : [...node.querySelectorAll('input')]
          if (inputs.some(input => input.getAttribute('aria-label') === 'Page title' && input.value === retiredTitle)) {
            mounts.push(retiredTitle)
          }
        }
      }
      const observer = new MutationObserver(records => records.forEach(record => inspect(record.addedNodes)))
      const main = document.getElementById('research-main')
      if (!main) throw new Error('Workspace main is missing.')
      observer.observe(main, { childList: true, subtree: true })
      return { mounts, stop: () => observer.disconnect() }
    }, retiredTitle)
    try {
      await page.goForward()
      await expect(page).toHaveURL(retiredUrl)
      await expect(page.getByRole('status').filter({ hasText: 'Checking Search result…' })).toBeVisible()
      await expect(title).toHaveCount(0)
      await expect.poll(() => pullStatus).toBe(200)
      await expect(recentTitle).toHaveCount(0)
      releasePull()
      await expect.poll(() => confirmation).toEqual({ status: 200, total: 0 })
      release()
      await expect(page.getByRole('heading', { name: 'Search result unavailable' })).toBeVisible()
      await expect(title).toHaveCount(0)
      await expect(recentTitle).toHaveCount(0)
      expect(await forbiddenMounts.evaluate(value => value.mounts)).toEqual([])
      await page.screenshot({ path: info.outputPath('search-forward-unavailable-1280x832.png') })
    } finally {
      releasePull()
      release()
      await forbiddenMounts.evaluate(value => value.stop())
      await forbiddenMounts.dispose()
      await page.unroute(lookup)
      await page.unroute(pull)
    }
    await page.goBack()
    await expect(searchInput).toHaveValue(retiredTitle)
    await expect(search.getByText('No results', { exact: true })).toBeVisible()
  }, { timeout: 18_000 })

  await test.step('Disconnected Search retires results and checks present authority on reconnect', async () => {
    const offlineTitle = 'Retired during disconnection'
    const created = await page.request.post('/api/v1/vaults/' + vaultId + '/pages', { headers, data: { title: offlineTitle } })
    expect(created.status()).toBe(201)
    const target = (await created.json() as { id: string }).id
    const pages = search.getByRole('button', { name: 'Pages', exact: true })
    if (await pages.getAttribute('aria-pressed') !== 'true') await pages.click()
    await searchInput.fill(offlineTitle)
    const result = search.getByRole('button', { name: new RegExp(offlineTitle) })
    await expect(result).toBeVisible()
    await result.focus()
    await page.context().setOffline(true)
    try {
      await expect(search.getByText('Search is offline', { exact: true })).toBeVisible()
      await expect(searchInput).toHaveValue(offlineTitle)
      await expect(pages).toHaveAttribute('aria-pressed', 'true')
      await expect(searchInput).toBeFocused()
      await expect(result).toHaveCount(0)
      await expect(search.locator('footer')).toHaveCount(0)
      await expect(search.getByText('No results', { exact: true })).toHaveCount(0)
      await page.screenshot({ path: info.outputPath('search-offline-1280x832.png') })
      expect((await page.request.delete('/api/v1/pages/' + target, { headers })).status()).toBe(204)
    } finally {
      await page.context().setOffline(false)
    }
    await expect(search.getByText('Search is offline', { exact: true })).toHaveCount(0)
    await expect(search.getByText('No results', { exact: true })).toBeVisible()
    await expect(result).toHaveCount(0)
    await expect(pages).toHaveAttribute('aria-pressed', 'true')

    const tagMenu = page.getByRole('listbox', { name: 'Search by Vault tag', exact: true })
    await search.getByRole('combobox', { name: 'Search by Vault tag', exact: true }).click()
    await expect(tagMenu).toBeVisible()
    await page.context().setOffline(true)
    try {
      await expect(tagMenu).toHaveCount(0)
      await expect(searchInput).toBeFocused()
    } finally {
      await page.context().setOffline(false)
    }
    await searchInput.fill(label)
    await expect(search.getByRole('button', { name: new RegExp(label) })).toBeVisible()
  }, { timeout: 20_000 })

  await test.step('A held Vault tag list cannot publish across reconnect', async () => {
    const name = 'Retired offline filter label'
    const tagsPath = '/api/v1/vaults/' + vaultId + '/tags'
    const operations = tagsPath + '/operations/'
    const created = await page.request.put(operations + crypto.randomUUID(), {
      headers, data: { action: 'create', name, expected_revision: null },
    })
    expect(created.status()).toBe(200)
    const { tag_id: tagId, revision } = await created.json() as { tag_id: string; revision: string }
    const labels = (url: URL) => url.pathname === tagsPath
    let first = true
    let releaseOld = () => {}, releaseFresh = () => {}, deliveredOld = () => {}
    let oldReply: { status: number; hasLabel: boolean } | null = null
    let freshReply: { status: number; hasLabel: boolean } | null = null
    const holdOld = new Promise<void>(resolve => { releaseOld = resolve })
    const holdFresh = new Promise<void>(resolve => { releaseFresh = resolve })
    const oldDone = new Promise<void>(resolve => { deliveredOld = resolve })
    await search.getByRole('button', { name: 'Close search', exact: true }).click()
    await page.route(labels, async route => {
      const original = first
      first = false
      const response = await route.fetch()
      const rows = await response.json() as { name: string }[]
      const proof = { status: response.status(), hasLabel: rows.some(row => row.name === name) }
      if (original) {
        oldReply = proof
        await holdOld
      } else {
        freshReply = proof
        await holdFresh
      }
      try { await route.fulfill({ response }).catch(() => undefined) } finally { if (original) deliveredOld() }
    }, { times: 2 })
    try {
      await searchButton.click()
      await expect.poll(() => oldReply).toEqual({ status: 200, hasLabel: true })
      await page.context().setOffline(true)
      await expect(search.getByText('Search is offline', { exact: true })).toBeVisible()
      const retired = await page.request.put(operations + crypto.randomUUID(), {
        headers, data: { action: 'delete', tag_id: tagId, expected_revision: revision },
      })
      expect(retired.status()).toBe(200)
      await page.context().setOffline(false)
      await expect.poll(() => freshReply).toEqual({ status: 200, hasLabel: false })
      const tags = search.getByRole('combobox', { name: 'Search by Vault tag', exact: true })
      releaseOld()
      await oldDone
      await expect(tags).toBeDisabled()
      releaseFresh()
      await expect(tags).toBeEnabled()
      await tags.click()
      await expect(page.getByRole('option', { name: 'Any tag', exact: true })).toBeVisible()
      await expect(page.getByRole('option', { name, exact: true })).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(searchInput).toHaveValue(label)
    } finally {
      releaseOld()
      releaseFresh()
      await page.context().setOffline(false)
      await page.unroute(labels)
    }
  }, { timeout: 20_000 })

  await test.step('Disconnect cancels an in-flight authorized Forward response', async () => {
    await search.getByRole('button', { name: new RegExp(label) }).click()
    await expect(search).toHaveCount(0)
    await expect(title).toHaveValue(label)
    await page.goBack()
    await expect(searchInput).toHaveValue(label)
    const lookup = (url: URL) => url.pathname.endsWith('/search') && url.searchParams.get('target_id') === id
    let release = () => {}, delivered = () => {}
    let confirmation: { status: number; total: number } | null = null
    const held = new Promise<void>(resolve => { release = resolve })
    const completed = new Promise<void>(resolve => { delivered = resolve })
    await page.route(lookup, async route => {
      const response = await route.fetch()
      const data = await response.json() as { total: number }
      confirmation = { status: response.status(), total: data.total }
      await held
      try { await route.fulfill({ response }).catch(() => undefined) } finally { delivered() }
    }, { times: 1 })
    try {
      await page.goForward()
      await expect(page.getByRole('status').filter({ hasText: 'Checking Search result…' })).toBeVisible()
      await expect.poll(() => confirmation).toEqual({ status: 200, total: 1 })
      await page.context().setOffline(true)
      await expect(page.getByRole('heading', { name: 'Search result unavailable' })).toBeVisible()
      release()
      await completed
      await expect(title).toHaveCount(0)
    } finally {
      release()
      await page.context().setOffline(false)
      await page.unroute(lookup)
    }
    await page.goBack()
    await expect(searchInput).toHaveValue(label)
    await expect(search.getByRole('button', { name: new RegExp(label) })).toBeVisible()
    // Following cases exercise their own unfiltered key scopes.
    await search.getByRole('button', { name: 'Clear filters', exact: true }).click()
  }, { timeout: 18_000 })

  await test.step('A version change fences a held click before notification delivery', async () => {
    const titleToRetire = 'Retired while opening Search'
    const created = await page.request.post('/api/v1/vaults/' + vaultId + '/pages', { headers, data: { title: titleToRetire } })
    expect(created.status()).toBe(201)
    const target = (await created.json() as { id: string }).id
    await searchInput.fill(titleToRetire)
    const hit = search.getByRole('button', { name: new RegExp(titleToRetire) })
    await expect(hit).toBeVisible()
    const validation = (url: URL) => url.pathname.endsWith('/search') && url.searchParams.get('target_id') === target
    let release = () => {}, finished = () => {}
    let confirmed: number | null = null
    const held = new Promise<void>(resolve => { release = resolve })
    const delivered = new Promise<void>(resolve => { finished = resolve })
    await page.route(validation, async route => {
      const response = await route.fetch()
      confirmed = response.status()
      await held
      try { await route.fulfill({ response }) } finally { finished() }
    }, { times: 1 })
    try {
      await hit.press('Enter')
      await expect.poll(() => confirmed).toBe(200)
      expect((await page.request.delete('/api/v1/pages/' + target, { headers })).status()).toBe(204)
      await page.evaluate(() => {
        // Same-document writes do not deliver a storage event to the writing
        // document. The version is already newer when the held reply resumes.
        localStorage.setItem('synapse-browser-entity-change', crypto.randomUUID())
      })
      release()
      await delivered
      await expect(page).toHaveURL(pageUrl)
      await expect(search.getByRole('alert')).toContainText('This result changed or is unavailable.')
      await expect(hit).toHaveCount(0)
      await expect(searchInput).toBeFocused()
    } finally {
      release()
      await page.unroute(validation)
    }
  })

  const lateName = 'Retired before search publication'
  const pendingPage = await page.request.post(`/api/v1/vaults/${vaultId}/pages`, { headers, data: { title: lateName } })
  expect(pendingPage.status()).toBe(201)
  const lateId = (await pendingPage.json() as { id: string }).id
  const searchEndpoint = '**/vaults/*/search?*'
  await test.step('Refresh a changed search result window without displaying retired content', async () => {
    let release = () => {}
    let captured: { status: number; body: string } | null = null
    const hold = new Promise<void>(resolve => { release = resolve })
    await page.route(searchEndpoint, async route => {
      const params = new URL(route.request().url()).searchParams
      if (params.get('query') !== lateName || params.has('validate_result') || captured !== null) { await route.fallback(); return }
      const response = await route.fetch()
      captured = { status: response.status(), body: await response.text() }
      await hold
      await route.fulfill({ response }).catch(() => undefined)
    })
    try {
      await searchInput.fill(lateName)
      await expect.poll(() => captured, { message: 'Search returned the original result' })
        .toMatchObject({ status: 200, body: expect.stringContaining(lateName) })
      expect(await page.evaluate(() => document.visibilityState)).toBe('visible')
      expect((await page.request.delete(`/api/v1/pages/${lateId}`, { headers })).status()).toBe(204)
      const replacementTitle = lateName + ' replacement'
      const replacement = await page.request.post(`/api/v1/vaults/${vaultId}/pages`, { headers, data: { title: replacementTitle } })
      expect(replacement.status()).toBe(201)
      const checkedCurrent = page.waitForResponse(response =>
        new URL(response.url()).searchParams.getAll('validate_result').includes('page:' + lateId), { timeout: 10_000 })
      release()
      expect(await (await checkedCurrent).json()).toMatchObject({ total: 0, results: [] })
      const refreshMatches = search.getByRole('button', { name: 'Refresh search', exact: true })
      await expect(refreshMatches).toBeVisible()
      await expect(search.getByText('No results', { exact: true })).toHaveCount(0)
      await expect(search.getByText(lateName, { exact: true })).toHaveCount(0)
      await expect(search.locator('footer')).toHaveCount(0)
      await refreshMatches.click()
      await expect(search.getByRole('button', { name: new RegExp(replacementTitle) })).toBeVisible()
      await expect(search.getByText(lateName, { exact: true })).toHaveCount(0)
      await expect(refreshMatches).toHaveCount(0)
    } finally {
      release()
      await page.unroute(searchEndpoint)
    }
  }, { timeout: 20_000 })

  await test.step('Retire a held confirmation when another workspace tab archives its Collection', async () => {
    const finalLabel = 'Retired during final search confirmation'
    const collectionId = crypto.randomUUID(), identity = crypto.randomUUID()
    const collectionName = 'Retirement check collection'
    const path = '/api/v1/vaults/' + vaultId + '/databank/collections/' + collectionId
    const collection = await page.request.put(path, { headers, data: { name: collectionName, operation_id: crypto.randomUUID() } })
    expect(collection.status()).toBe(200)
    const fixture = await page.request.put(path + '/records/' + identity, {
      headers, data: { title: finalLabel, expected_schema_revision: 1, operation_id: crypto.randomUUID() },
    })
    expect(fixture.status()).toBe(200)
    const other = await page.context().newPage()
    let release = () => {}
    let done = () => {}
    let settleWrite = () => {}
    let committed: { id: string; revision: number } | undefined
    const holdWrite = new Promise<void>(resolve => { settleWrite = resolve })
    let firstConfirmation: { status: number; body: string } | null = null
    const hold = new Promise<void>(resolve => { release = resolve })
    const delivered = new Promise<void>(resolve => { done = resolve })
    try {
      await other.goto('/workspace/' + vaultId + '/databank')
      await unlockBrowserDrafts(other, draftCode)
      await other.getByRole('complementary', { name: 'Collections' }).getByRole('button', { name: collectionName, exact: true }).click()
      await expect(other.getByRole('button', { name: 'Archive Collection', exact: true })).toBeEnabled()
      await page.bringToFront()
      await page.route(searchEndpoint, async route => {
        const ids = new URL(route.request().url()).searchParams.getAll('validate_result')
        if (firstConfirmation !== null || !ids.includes('page:' + identity)) { await route.fallback(); return }
        const response = await route.fetch()
        firstConfirmation = { status: response.status(), body: await response.text() }
        await hold
        try { await route.fulfill({ response }).catch(() => undefined) } finally { done() }
      })
      await searchInput.fill(finalLabel)
      await expect.poll(() => firstConfirmation).toMatchObject({ status: 200, body: expect.stringContaining(finalLabel) })
      await other.getByRole('button', { name: 'Archive Collection', exact: true }).click()
      const confirmation = other.getByRole('dialog', { name: 'Archive Collection', exact: true })
      await other.route('**/databank/collections/' + collectionId + '/lifecycle', async route => {
        const response = await route.fetch()
        expect(response.ok()).toBe(true)
        committed = await response.json() as { id: string; revision: number }
        await holdWrite
        await route.fulfill({ response })
      }, { times: 1 })
      const saved = other.waitForResponse(response => response.url().endsWith(path + '/lifecycle') && response.ok())
      await confirmation.getByRole('button', { name: 'Archive Collection', exact: true }).click()
      await expect.poll(() => committed).toMatchObject({ id: collectionId, revision: 2 })
      expect(await page.evaluate(() => document.visibilityState)).toBe('visible')
      release()
      await delivered
      await expect(search.getByText('Waiting for workspace changes…', { exact: true })).toBeVisible()
      await expect(search.getByText(finalLabel, { exact: true })).toHaveCount(0)
      await expect(search.getByText('No results', { exact: true })).toHaveCount(0)
      settleWrite()
      expect(await (await saved).json()).toMatchObject({ id: collectionId, revision: 2 })
      await expect(search.getByText('No results', { exact: true })).toBeVisible()
      await expect(search.getByText(finalLabel, { exact: true })).toHaveCount(0)
      await expect(search.locator('footer')).toHaveCount(0)
    } finally {
      release()
      await page.unroute(searchEndpoint)
      settleWrite()
      await other.close()
    }
  }, { timeout: 35_000 })

  let releaseSearch = () => {}
  let receivedSearch = () => {}
  let completeSearch = () => {}
  const heldSearch = new Promise<void>(resolve => { releaseSearch = resolve })
  const capturedSearch = new Promise<void>(resolve => { receivedSearch = resolve })
  const servedSearch = new Promise<void>(resolve => { completeSearch = resolve })
  await page.route(searchEndpoint, async route => {
    const response = await route.fetch()
    expect(await response.text()).toContain(label)
    receivedSearch()
    await heldSearch
    try { await route.fulfill({ response }) } finally { completeSearch() }
  }, { times: 1 })
  try {
    await searchInput.fill(label)
    await capturedSearch
    await searchInput.dispatchEvent('compositionstart')
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    releaseSearch()
    await servedSearch
    await expect(search.getByRole('button', { name: new RegExp(label) })).toHaveCount(0)
  } finally {
    releaseSearch()
    await searchInput.dispatchEvent('compositionend')
    await page.evaluate(() => { Reflect.deleteProperty(document, 'visibilityState') })
    await page.unroute(searchEndpoint)
  }
  await search.getByRole('button', { name: 'Close search', exact: true }).click()
  await openGraph()
  await graph.getByRole('button', { name: 'List', exact: true }).click()
  await expect(row).toBeVisible()

  const retiredHistoryName = 'Retired checkpoint microscope'
  const historyPage = await page.request.post(`/api/v1/vaults/${vaultId}/pages`,
    { headers, data: { title: retiredHistoryName } })
  expect(historyPage.status()).toBe(201)
  const historyPageId = (await historyPage.json() as { id: string }).id
  const history = graph.getByRole('region', { name: 'Graph checkpoint comparison', exact: true })
  const checkpoint = graph.getByRole('button', { name: 'Graph checkpoints', exact: true })
  await checkpoint.click()
  const saveHistory = history.getByRole('button', { name: 'Save current checkpoint', exact: true })
  await saveHistory.click()
  await expect(history.getByText('Save two checkpoints to compare their visible relationships.', { exact: true })).toBeVisible()
  let originalCheckpoint = ''
  const checkpointsEndpoint = '**/connected-graph/history/checkpoints'
  await page.route(checkpointsEndpoint, async route => {
    if (route.request().method() !== 'POST') { await route.fallback(); return }
    originalCheckpoint = (route.request().postDataJSON() as { id: string }).id
    const response = await route.fetch()
    expect(response.status()).toBe(200)
    await route.abort('failed')
  }, { times: 1 })
  await saveHistory.click()
  await expect(history.getByRole('alert')).toContainText('Check the original in Recovery.')
  await page.getByRole('button', { name: /recovery draft/i }).click()
  const recovery = page.getByRole('dialog', { name: 'Recovery drafts', exact: true })
  await recovery.getByRole('button', { name: /Original Graph checkpoint/ }).click()
  await expect(recovery.getByRole('button', { name: 'Discard local copy', exact: true })).toHaveCount(0)
  const reading = page.waitForResponse(response => response.url().endsWith('/history/checkpoints/' + originalCheckpoint)
    && response.request().method() === 'GET')
  await recovery.getByRole('button', { name: 'Check original checkpoint', exact: true }).click()
  expect((await reading).status()).toBe(200)
  await expect(recovery.getByText('Changes saved.', { exact: true })).toBeVisible()
  await recovery.getByRole('button', { name: 'Close recovery', exact: true }).click()
  const compareHistory = async () => {
    // Recovery refreshes the current Graph and can reopen its toolbar.
    await expect(checkpoint).toBeVisible({ timeout: 12_000 })
    if (await checkpoint.getAttribute('aria-expanded') !== 'true') await checkpoint.click()
    await expect(history).toBeVisible({ timeout: 12_000 })
    await history.getByRole('button', { name: 'Read saved checkpoints', exact: true }).click()
    await history.getByRole('combobox', { name: 'Earlier checkpoint', exact: true }).click()
    await page.getByRole('option').last().click()
    await history.getByRole('combobox', { name: 'Later checkpoint', exact: true }).click()
    await page.getByRole('option').first().click()
    await history.getByRole('button', { name: 'Compare checkpoints', exact: true }).click()
  }
  await compareHistory()
  const compared = history.getByRole('region', { name: 'Authorized comparison', exact: true })
  await expect(compared.getByRole('list', { name: 'Compared relationships', exact: true })).toContainText(label)
  await page.screenshot({ path: info.outputPath('graph-checkpoint-comparison-1280x832.png') })
  await expect(compared).toContainText(retiredHistoryName)
  let releaseComparison = () => {}, receivedComparison = () => {}
  const oldComparisonHeld = new Promise<void>(resolve => { releaseComparison = resolve })
  const oldComparisonReady = new Promise<void>(resolve => { receivedComparison = resolve })
  const comparePath = '**/connected-graph/history/compare?*'
  await page.route(comparePath, async route => {
    const stale = await route.fetch()
    expect(await stale.text()).toContain(retiredHistoryName)
    receivedComparison()
    await oldComparisonHeld
    await route.fulfill({ response: stale })
  }, { times: 1 })
  try {
    await history.getByRole('button', { name: 'Compare checkpoints', exact: true }).click()
    await oldComparisonReady
    const absent = await page.request.delete(`/api/v1/pages/${historyPageId}`, { headers })
    expect(absent.status()).toBe(204)
    const newer = page.waitForResponse(async response => response.url().includes('/history/compare?')
      && response.ok() && !(await response.text()).includes(retiredHistoryName))
    releaseComparison()
    await newer
    await expect(compared).toBeVisible()
    await expect(compared).not.toContainText(retiredHistoryName)
  } finally {
    releaseComparison()
    await page.unroute(comparePath)
  }


  // A protected reload initializes the Graph view again.
  await graph.getByRole('button', { name: 'List', exact: true }).click()
  await expect(row).toBeVisible()

  // Deliver a previously authorized projection after a newer read observes Trash.
  const graphPath = '**/connected-graph'
  let release: () => void = () => undefined
  let capture: (titles: string[]) => void = () => undefined
  const captured = new Promise<string[]>(resolve => { capture = resolve })
  const held = new Promise<void>(resolve => { release = resolve })
  let dispatched = () => {}
  const deliveredProjection = new Promise<void>(resolve => { dispatched = resolve })
  let first = true
  await page.route(graphPath, async route => {
    if (!first) { await route.continue(); return }
    first = false
    const response = await route.fetch()
    const result = await response.json() as { nodes: { title: string }[] }
    capture(result.nodes.map(node => node.title))
    await held
    try { await route.fulfill({ response }).catch(() => undefined) } finally { dispatched() }
  })
  const refresh = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  try {
    await refresh()
    expect(await captured).toContain(label)
    const status = await page.evaluate(async pageId => {
      const session = await (await fetch('/api/v1/auth/web/session')).json() as { csrf_token: string }
      return (await fetch(`/api/v1/pages/${pageId}`, {
        method: 'DELETE', headers: { 'X-CSRF-Token': session.csrf_token },
      })).status
    }, id)
    expect(status).toBe(204)
    const updated = page.waitForResponse(response => response.url().endsWith('/connected-graph') && response.ok())
    await refresh()
    expect(await (await updated).text()).not.toContain(label)
    await expect(rows.getByRole('button', { name: /Untitled canvas/ })).toContainText('0 connections')
    release()
    await deliveredProjection
    await expect(row).toHaveCount(0)
    await expect(details.getByText(label, { exact: true })).toHaveCount(0)
    await expect(compared).toHaveCount(0)
    await compareHistory()
    await expect(compared).toBeVisible()
    await expect(compared).not.toContainText(label)
    await expect(compared.getByText('No current relationships have retained evidence in these checkpoints.')).toBeVisible()
    await searchButton.click()
    await search.getByRole('textbox', { name: 'Search workspace', exact: true }).fill(label)
    await expect(search.getByText('No results', { exact: true })).toBeVisible()
    await expect(search.getByRole('button', { name: new RegExp(label) })).toHaveCount(0)
  } finally {
    release()
    await page.unroute(graphPath)
  }
}
