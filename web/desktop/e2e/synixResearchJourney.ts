import AxeBuilder from '@axe-core/playwright'
import { expect, type Page, type TestInfo } from '@playwright/test'
import { unlockBrowserDrafts } from './browserDraftProtection'

export async function authorizeSynixResearch(page: Page, info: TestInfo) {
  const sidebar = page.getByRole('complementary', { name: 'Workspace navigation', exact: true })
  await sidebar.getByRole('button', { name: 'Pages', exact: true }).click()
  await page.getByRole('button', { name: 'New page', exact: true }).click()
  const field = page.getByRole('textbox', { name: 'Page title', exact: true })
  await expect(field).toHaveValue('Untitled')
  await field.fill('Alignment note')
  const saved = page.waitForResponse(response => response.url().endsWith('/api/v1/sync/push') && response.ok())
  await field.blur()
  await saved
  const sourcePage = new URL(page.url()).pathname.split('/').at(-1)
  if (!sourcePage) throw new Error('The authored source Page is missing.')
  const block = page.getByRole('textbox', { name: 'Page block: Text', exact: true })
  await block.fill('The mirror alignment was verified with a synthetic reference.')
  const written = page.waitForResponse(response => response.url().endsWith('/api/v1/sync/push') && response.ok())
  await block.blur()
  await written

  await sidebar.getByRole('button', { name: 'Synix', exact: true }).click()
  await expect(page).toHaveURL(/\/synix$/)
  await page.getByRole('button', { name: 'Research access', exact: true }).click()
  const permissions = page.getByRole('region', { name: 'Research access', exact: true })
  await expect(permissions.getByText('OpenAI Responses simulation · ₹0')).toBeVisible()
  await expect(permissions.getByText('Grant a source category and approve the simulation first.')).toBeVisible()
  const grant = permissions.getByRole('button', { name: 'Allow Pages', exact: true })
  await grant.focus()
  await page.keyboard.press('Enter')
  let dialog = page.getByRole('dialog', { name: 'Grant source access' })
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused()
  await dialog.getByRole('button', { name: 'Grant source access', exact: true }).click()
  await expect(permissions.getByRole('button', { name: 'Revoke Pages', exact: true })).toBeVisible()
  await permissions.getByRole('button', { name: 'Review simulation', exact: true }).click()
  dialog = page.getByRole('dialog', { name: 'Approve simulation' })
  await dialog.getByRole('spinbutton', { name: 'Request limit', exact: true }).fill('2')
  await dialog.getByRole('spinbutton', { name: 'Output tokens per request', exact: true }).fill('500')
  await page.screenshot({ path: info.outputPath('synix-provider-consent-1280x832.png') })
  await dialog.getByRole('button', { name: 'Approve simulation', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(page).toHaveURL(/\/synix$/)

  const question = permissions.getByRole('region', { name: 'Ask from authorized sources' })
  const ask = question.getByRole('button', { name: 'Ask Synix · Simulation', exact: true })
  return { permissions, question, ask, sidebar, sourcePage, block }
}

export async function synixStreamCancellationJourney(page: Page, info: TestInfo) {
  page.setDefaultTimeout(12_000)
  const { permissions, question, ask } = await authorizeSynixResearch(page, info)
  await question.getByRole('combobox', { name: 'Synix request', exact: true }).click()
  await page.getByRole('option', { name: 'Suggest Quests', exact: true }).click()
  await question.getByRole('checkbox', { name: 'Alignment note', exact: true }).check()
  const input = question.getByRole('textbox', { name: 'Research question', exact: true })
  await input.fill('Hold the streamed alignment observation.')
  await expect(ask).toBeEnabled()
  const sent = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/connected-turns'))
  await ask.press('Enter')
  const original = (await sent).postDataJSON() as { operation_id: string }
  await expect(question.getByText('Receiving the simulated provider stream…', { exact: true })).toBeVisible()
  await expect(permissions.getByText('1 of 2 requests used', { exact: true })).toBeVisible()
  await expect(question.getByText(/PROVISIONAL-FIXTURE-TEXT|Inspect reference|Check alignment/)).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('synix-provider-progress-1280x832.png') })
  const receipt = page.waitForResponse(response => response.url().endsWith('/' + original.operation_id + '/cancel'))
  await question.getByRole('button', { name: 'Cancel original question', exact: true }).press('Enter')
  expect(await (await receipt).json()).toEqual({ operation_id: original.operation_id, status: 'cancelled' })
  await expect(question.getByText('The original question was cancelled. The simulated provider already received its input.', { exact: true })).toBeVisible()
  await expect(question.getByText(/Receiving the simulated provider stream|PROVISIONAL-FIXTURE-TEXT|Inspect reference|Check alignment/)).toHaveCount(0)
  const originalQuestion = question.getByRole('button', { name: 'Check original question', exact: true })
  await expect(question.getByRole('button', { name: 'Cancel original question', exact: true })).toHaveCount(0)
  await expect(originalQuestion).toBeFocused()
  await page.screenshot({ path: info.outputPath('synix-provider-cancelled-1280x832.png') })
  await originalQuestion.press('Enter')
  await expect(question.getByText('The original question was cancelled. It remains in Recovery.', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /Recovery.*draft|Recover.*draft/i })).toBeVisible()
  await expect(permissions.getByText(/1 of 2 requests used|1\/2 requests/)).toBeVisible()
  const vault = new URL(page.url()).pathname.split('/')[2]
  const quests = await page.request.get(`/api/v1/vaults/${vault}/quests`)
  expect(quests.status()).toBe(200)
  expect(await quests.json()).toEqual([])
}

export async function synixResearchJourney(page: Page, info: TestInfo, draftCode: string, verifyRetiredDelivery = false) {
  page.setDefaultTimeout(12_000)
  const { permissions, question, ask, sidebar, sourcePage, block } = await authorizeSynixResearch(page, info)
  await question.getByRole('checkbox', { name: 'Alignment note', exact: true }).check()
  await question.getByRole('textbox', { name: 'Research question', exact: true }).fill('Summarize the optical alignment observation.')
  const bodies: string[] = []
  const turn = '**/synix/connected-turns'
  await page.route(turn, async route => {
    bodies.push(route.request().postData() ?? '')
    const committed = await route.fetch()
    expect(committed.status()).toBe(200)
    await route.abort('failed')
  })
  await ask.click()
  await expect(question.getByRole('alert')).toContainText('outcome is unverified')
  await page.unroute(turn)
  const recover = '**/synix/connected-turns/*/recover'
  let recovered = ''
  await page.route(recover, async route => { recovered = route.request().postData() ?? ''; await route.continue() })
  await question.getByRole('button', { name: 'Check original question', exact: true }).click()
  const answer = question.getByRole('heading', { name: 'Simulated answer' })
  await expect(answer).toBeVisible()
  expect(bodies).toEqual([recovered])
  await page.unroute(recover)
  const citations = question.getByRole('list', { name: 'Evidence cited by Synix' })
  await expect(citations).toContainText('Alignment note')
  await answer.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('synix-revision-citation-1280x832.png') })
  await citations.getByText('Alignment note', { exact: true }).click()
  await citations.getByRole('button', { name: 'Open cited revision', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/page/${sourcePage}$`))
  await expect(block).toContainText('The mirror alignment was verified')
  await sidebar.getByRole('button', { name: 'Synix', exact: true }).click()
  await page.getByRole('button', { name: 'Research access', exact: true }).click()

  const history = permissions.getByRole('region', { name: 'Verified research history', exact: true })
  await history.getByRole('button', { name: 'Read research history', exact: true }).click()
  await history.getByRole('button', { name: 'Open research answer', exact: true }).click()
  await expect(history.getByRole('list', { name: 'Evidence cited by Synix' })).toContainText('Alignment note')
  await page.screenshot({ path: info.outputPath('synix-reopened-history-1280x832.png') })
  if (verifyRetiredDelivery) await retireHeldHistoryAfterSourceExclusion(page, sourcePage, draftCode)

  const questionField = question.getByRole('textbox', { name: 'Research question', exact: true })
  await question.getByRole('checkbox', { name: 'Alignment note', exact: true }).check()
  await questionField.fill('Recheck the alignment observation.')
  let unsentDispatches = 0
  const watchDispatch = (request: import('@playwright/test').Request) => {
    if (request.method() === 'POST' && request.url().endsWith('/synix/connected-turns')) unsentDispatches++
  }
  page.on('request', watchDispatch)
  await sidebar.getByRole('button', { name: 'Home', exact: true }).click()
  const leave = page.getByRole('dialog', { name: 'Keep your changes?', exact: true })
  await leave.getByRole('button', { name: 'Keep draft and leave', exact: true }).click()
  await expect(leave).toBeHidden()
  await page.reload()
  await unlockBrowserDrafts(page, draftCode)
  await page.getByRole('button', { name: /recovery draft/i }).click()
  const recovery = page.getByRole('dialog', { name: 'Recovery drafts', exact: true })
  await recovery.getByRole('button', { name: /Unsent Synix .*question/i }).click()
  await recovery.getByRole('button', { name: 'Resume protected question', exact: true }).click()
  await expect(questionField).toHaveValue('Recheck the alignment observation.')
  await expect(question.getByRole('checkbox', { name: 'Alignment note', exact: true })).toBeChecked()
  expect(unsentDispatches).toBe(0)
  page.off('request', watchDispatch)
  const retried: string[] = []
  await page.route(turn, async route => {
    retried.push(route.request().postData() ?? '')
    if (retried.length === 1) await route.abort('failed')
    else await route.continue()
  })
  try {
    await ask.click()
    await expect(question.getByRole('alert')).toContainText('outcome is unverified')
    await question.getByRole('button', { name: 'Check original question', exact: true }).click()
    await expect(question.getByText('No dispatch is recorded.', { exact: false })).toBeVisible()
    expect(retried).toHaveLength(1)
    await question.getByRole('button', { name: 'Retry exact question', exact: true }).click()
    await expect(answer).toBeVisible()
    expect(retried).toEqual([retried[0], retried[0]])
  } finally {
    await page.unroute(turn)
  }
  const session = await page.request.get('/api/v1/auth/web/session')
  expect(session.ok()).toBe(true)
  const { csrf_token: csrf } = await session.json() as { csrf_token: string }
  const excluded = await page.request.patch(`/api/v1/pages/${sourcePage}`, {
    headers: { origin: new URL(page.url()).origin, 'x-csrf-token': csrf }, data: { exclude_from_ai: true },
  })
  expect(excluded.ok()).toBe(true)
  await citations.getByText('Alignment note', { exact: true }).click()
  await citations.getByRole('button', { name: 'Open cited revision', exact: true }).click()
  await expect(question.getByText('Current access to the cited revision could not be verified.', { exact: true })).toBeVisible()
  await expect(answer).toHaveCount(0)
  await expect(page).toHaveURL(/\/synix$/)
  await history.getByRole('button', { name: 'Read research history', exact: true }).click()
  await expect(history.getByText('No verified answers on this history page.', { exact: true })).toBeVisible()

  await permissions.getByRole('button', { name: 'Enter Minimal Mode', exact: true }).click()
  await expect(permissions.getByText('AI is paused in this browser session.', { exact: true }).first()).toBeVisible()
  await expect(answer).toHaveCount(0)
  await sidebar.getByRole('button', { name: 'Settings', exact: true }).click()
  const appMode = page.getByRole('group', { name: 'App Mode', exact: true })
  await expect(appMode.getByRole('button', { name: 'Minimal Mode', exact: true })).toHaveAttribute('aria-pressed', 'true')
  const full = appMode.getByRole('button', { name: 'Full Mode', exact: true })
  await full.click()
  await expect(appMode).toHaveAttribute('aria-busy', 'false')
  await expect(full).toHaveAttribute('aria-pressed', 'true')
  await sidebar.getByRole('button', { name: 'Synix', exact: true }).click()
  await page.getByRole('button', { name: 'Research access', exact: true }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await expect(permissions.getByRole('button', { name: 'Enter Minimal Mode', exact: true })).toBeVisible()
  await expect(answer).toHaveCount(0)
  expect((await new AxeBuilder({ page }).include('.synix-scope-panel')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await page.screenshot({ path: info.outputPath('synix-research-access-390x844.png') })
  if (verifyRetiredDelivery) await synixRetiredDelivery(page, sourcePage, draftCode)
}

async function retireHeldHistoryAfterSourceExclusion(page: Page, sourceId: string, draftCode: string) {
  const vault = new URL(page.url()).pathname.split('/')[2]
  const history = page.getByRole('region', { name: 'Verified research history', exact: true })
  const question = page.getByRole('region', { name: 'Ask from authorized sources', exact: true })
  const result = '**/synix/connected-history/*'
  const catalogue = (url: URL) => url.pathname.endsWith('/synix/connected-sources') && url.searchParams.get('query') === 'Alignment'
  const other = await page.context().newPage()
  let reads = 0, confirmed = false, release = () => {}, done = () => {}
  let catalogueReady = false, catalogueDone = () => {}
  const hold = new Promise<void>(resolve => { release = resolve })
  const delivered = new Promise<void>(resolve => { done = resolve })
  const catalogueDelivered = new Promise<void>(resolve => { catalogueDone = resolve })
  try {
    await other.goto('/workspace/' + vault + '/page/' + sourceId)
    await unlockBrowserDrafts(other, draftCode)
    const privacy = other.getByRole('switch', { name: 'AI allowed', exact: true })
    await expect(privacy).toBeVisible()
    await page.bringToFront()
    await page.route(catalogue, async route => {
      const response = await route.fetch()
      expect(response.status()).toBe(200)
      expect(await response.json()).toMatchObject({ matches: expect.arrayContaining([expect.objectContaining({ id: sourceId })]) })
      catalogueReady = true
      await hold
      try { await route.fulfill({ response }).catch(() => undefined) } finally { catalogueDone() }
    }, { times: 1 })
    await page.route(result, async route => {
      if (++reads !== 2) { await route.fallback(); return }
      const response = await route.fetch()
      expect(response.status()).toBe(200)
      confirmed = true
      await hold
      try { await route.fulfill({ response }).catch(() => undefined) } finally { done() }
    })
    await question.getByRole('searchbox', { name: 'Find a Page or Collection record' }).fill('Alignment')
    await history.getByRole('button', { name: 'Open research answer', exact: true }).click()
    await expect.poll(() => confirmed && catalogueReady).toBe(true)
    const updated = other.waitForResponse(response => response.url().endsWith('/api/v1/sync/push') && response.ok())
    await privacy.click()
    await expect(other.getByRole('switch', { name: 'AI excluded', exact: true })).toBeVisible()
    expect(await (await updated).json()).toMatchObject({ accepted: 1, rejected: [] })
    expect(await page.evaluate(() => document.visibilityState)).toBe('visible')
    release()
    await Promise.all([delivered, catalogueDelivered])
    await expect(history.getByRole('heading', { name: 'Simulated answer', exact: true })).toHaveCount(0)
    await expect(history.getByRole('list', { name: 'Available research answers', exact: true })).toHaveCount(0)
    await expect(question.getByText('No current matching sources.', { exact: true })).toBeVisible()
    await expect(question.getByRole('checkbox', { name: 'Alignment note', exact: true })).toHaveCount(0)
    const restored = other.waitForResponse(response => response.url().endsWith('/api/v1/sync/push') && response.ok())
    await other.getByRole('switch', { name: 'AI excluded', exact: true }).click()
    await restored
    await question.getByRole('button', { name: 'Clear source search', exact: true }).click()
  } finally {
    release()
    await page.unroute(catalogue)
    await page.unroute(result)
    await other.close()
  }
}

async function synixRetiredDelivery(page: Page, sourcePage: string, draftCode: string) {
  const vault = new URL(page.url()).pathname.split('/')[2]
  const scope = `/api/v1/vaults/${vault}/synix`
  const api = page.context().request
  const session = await api.get('/api/v1/auth/web/session')
  expect(session.status()).toBe(200)
  const { csrf_token: csrf } = await session.json() as { csrf_token: string }
  const headers = { origin: new URL(page.url()).origin, 'x-csrf-token': csrf }
  const putGrant = async (enabled: boolean, revision: number) => {
    const updated = await api.put(scope + '/source-grants/page', { headers, data: { enabled, expected_revision: revision } })
    expect(updated.status()).toBe(200)
  }
  const permitted = await api.patch(`/api/v1/pages/${sourcePage}`, { headers, data: { exclude_from_ai: false } })
  expect(permitted.status()).toBe(200)
  const renewed = await api.put(scope + '/provider-consent', { headers, data: {
    enabled: true, expected_revision: 1, disclosure: 'openai-responses-local-simulation-v1', request_limit: 3, max_output_tokens: 500,
  } })
  expect(renewed.status()).toBe(200)
  await page.setViewportSize({ width: 1280, height: 832 })
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' })
  const openScope = async () => {
    await page.reload()
    await unlockBrowserDrafts(page, draftCode)
    const entry = page.getByRole('button', { name: 'Research access', exact: true })
    if (await entry.getAttribute('aria-expanded') !== 'true') await entry.click()
  }
  await openScope()
  const question = page.getByRole('region', { name: 'Ask from authorized sources', exact: true })
  const prepare = async () => {
    await question.getByRole('checkbox', { name: 'Alignment note', exact: true }).check()
    await question.getByRole('textbox', { name: 'Research question', exact: true }).fill('Summarize the selected calibration reference.')
  }
  const ask = question.getByRole('button', { name: 'Ask Synix · Simulation', exact: true })
  const turn = '**/synix/connected-turns'
  const rendered = page.getByRole('heading', { name: 'Simulated answer', exact: true })
  let release = () => {}, receiptReady = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  const captured = new Promise<void>(resolve => { receiptReady = resolve })
  await page.route(turn, async route => {
    const saved = await route.fetch()
    expect(saved.status()).toBe(200)
    receiptReady()
    await held
    await route.fulfill({ response: saved })
  }, { times: 1 })
  try {
    await prepare()
    await ask.click()
    await captured
    expect(await page.evaluate(() => document.visibilityState)).toBe('visible')
    await putGrant(false, 1)
    const denied = page.waitForResponse(response => response.url().endsWith('/recover') && response.status() === 403)
    release()
    await denied
    await expect(question.getByText('Current access to the cited revision could not be verified.', { exact: true })).toBeVisible()
    await expect(rendered).toHaveCount(0)
  } finally {
    release()
    await page.unroute(turn)
  }
  await putGrant(true, 2)
  await openScope()
  const other = await page.context().newPage()
  const verify = '**/synix/connected-turns/*/recover'
  let resume = () => {}, finished = () => {}
  let confirmed = false
  const finalAnswer = new Promise<void>(resolve => { resume = resolve })
  const delivered = new Promise<void>(resolve => { finished = resolve })
  try {
    await other.goto('/workspace/' + vault + '/synix')
    await unlockBrowserDrafts(other, draftCode)
    const access = other.getByRole('button', { name: 'Research access', exact: true })
    if (await access.getAttribute('aria-expanded') !== 'true') await access.click()
    await expect(other.getByRole('button', { name: 'Revoke Pages', exact: true })).toBeVisible()
    await page.bringToFront()
    await page.route(verify, async route => {
      if (confirmed) { await route.fallback(); return }
      const reply = await route.fetch()
      expect(reply.status()).toBe(200)
      confirmed = true
      await finalAnswer
      try { await route.fulfill({ response: reply }).catch(() => undefined) } finally { finished() }
    })
    await prepare()
    await ask.click()
    await expect.poll(() => confirmed).toBe(true)
    await other.getByRole('button', { name: 'Revoke Pages', exact: true }).click()
    const revoke = other.getByRole('dialog', { name: 'Revoke source access', exact: true })
    const saved = other.waitForResponse(response => response.url().endsWith('/source-grants/page') && response.ok())
    await revoke.getByRole('button', { name: 'Revoke source access', exact: true }).click()
    expect(await (await saved).json()).toMatchObject({ enabled: false, revision: 4 })
    expect(await page.evaluate(() => document.visibilityState)).toBe('visible')
    resume()
    await delivered
    await expect(question.getByText('Current access to the cited revision could not be verified.', { exact: true })).toBeVisible()
    await expect(rendered).toHaveCount(0)
  } finally {
    resume()
    await page.unroute(verify)
    await other.close()
  }

  await putGrant(true, 4)
  await openScope()
  let writes = 0
  await page.route(turn, async route => {
    writes++
    const saved = await route.fetch()
    expect(saved.status()).toBe(200)
    await route.abort('failed')
  })
  try {
    await prepare()
    await ask.click()
    await expect(question.getByRole('alert')).toContainText('outcome is unverified')
    await putGrant(false, 5)
    await page.reload()
    await unlockBrowserDrafts(page, draftCode)
    await page.getByRole('button', { name: /recovery draft/i }).click()
    const recovery = page.getByRole('dialog', { name: 'Recovery drafts', exact: true })
    await recovery.getByRole('button', { name: /Original Synix question/ }).click()
    await recovery.getByRole('button', { name: 'Check original Synix question', exact: true }).click()
    await expect(recovery.getByRole('status')).toContainText('Original question: complete.')
    await expect(recovery.getByRole('alert')).toContainText('Its answer could not be opened under current access.')
    await expect(rendered).toHaveCount(0)
    await recovery.getByRole('button', { name: 'Clear verified local copy', exact: true }).click()
    await expect(recovery.getByText('Changes saved.', { exact: true })).toBeVisible()
    expect(writes).toBe(1)
  } finally {
    await page.unroute(turn)
  }
}
