import AxeBuilder from '@axe-core/playwright'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { countBrowserDraftEnrollments, enrollBrowserDrafts, settledBrowserDraftState, unlockBrowserDrafts } from './browserDraftProtection'
import { pageQuestsJourney } from './pageQuestsJourney'
import { questDayJourney } from './questDayJourney'
import { questCollectionRestoreJourney } from './questCollectionRestoreJourney'
import { questUndoJourney } from './questUndoJourney'
import { focusJourney } from './focusJourney'
import { habitSessionsJourney } from './habitSessionsJourney'
import { cloudExportJourney } from './cloudExportJourney'
import { chronoMarkersJourney } from './chronoMarkersJourney'
import { chronoTimeZoneJourney } from './chronoTimeZoneJourney'
import { chronoTimeBlockJourney } from './chronoTimeBlockJourney'
import { canvasReferenceJourney } from './canvasReferenceJourney'
import { synixResearchJourney } from './synixResearchJourney'
import { focusEffortJourney } from './focusEffortJourney'
import { focusRepairJourney } from './focusRepairJourney'
import { connectedRecordJourney } from './connectedRecordJourney'

const evaluatorCode = process.env.SYNAPSE_E2E_EVALUATOR_CODE
test.use({ screenshot: 'off' })

async function syntheticSignIn(page: Page, origin: string) {
  const callback = page.waitForResponse(response => response.url().startsWith(origin + '/api/v1/auth/web/callback?'), { timeout: 10_000 })
  await page.getByRole('link', { name: 'Continue with Google' }).click()
  expect((await callback).status()).toBe(303)
}

const providerRoute = '**/api/v1/auth/web/login'

async function installProviderRedirect(context: BrowserContext, origin: string, code: string) {
  await context.route(providerRoute, async route => {
    if (route.request().url() !== origin + '/api/v1/auth/web/login') {
      await route.abort()
      return
    }
    const application = await route.fetch({ maxRedirects: 0 })
    const redirect = new URL(application.headers().location ?? origin)
    const returnTo = new URL('/api/v1/auth/web/callback', origin)
    const state = redirect.searchParams.get('state')
    const challenge = redirect.searchParams.get('code_challenge') ?? ''
    if (application.status() !== 303 || redirect.origin !== 'https://accounts.google.com'
      || redirect.pathname !== '/o/oauth2/v2/auth' || !state || redirect.searchParams.get('redirect_uri') !== returnTo.href
      || redirect.searchParams.get('code_challenge_method') !== 'S256'
      || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
      await route.abort()
      return
    }
    returnTo.searchParams.set('state', state)
    returnTo.searchParams.set('code', code + '.' + challenge)
    // Replace only the external navigation; preserve real Set-Cookie and callback.
    await route.fulfill({ response: application, headers: { ...application.headers(), location: returnTo.href } })
  })
}

test('Databank persists records, saved views and reviewed Capture filing', async ({ browser, page, context, baseURL }, info) => {
  test.setTimeout(evaluatorCode ? 420_000 : 300_000)
  let token = process.env.SYNAPSE_E2E_DATABANK_SESSION
  if (!baseURL || (!token && !evaluatorCode) || !/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)) {
    throw new Error('Use the owned Databank fixture.')
  }
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort())
  if (evaluatorCode) {
    await installProviderRedirect(context, baseURL, evaluatorCode)
  } else if (token) {
    await context.addCookies([{ name: 'synapse_web_session', value: token, url: baseURL, httpOnly: true, sameSite: 'Lax' }])
  }
  await page.setViewportSize({ width: 1280, height: 832 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto(baseURL)
  if (evaluatorCode) {
    const excludedCode = process.env.SYNAPSE_E2E_EXCLUDED_EVALUATOR_CODE
    if (!excludedCode) throw new Error('The local exclusion fixture is missing.')
    const denied = await context.request.get('/api/v1/auth/web/callback?state=unissued&code=unissued', { maxRedirects: 0 })
    expect(denied.headers().location?.endsWith('/?signin=failed')).toBe(true)
    expect((await context.request.get('/api/v1/vaults/')).status()).toBe(401)
    await installProviderRedirect(context, baseURL, excludedCode)
    await syntheticSignIn(page, baseURL)
    await expect(page.getByRole('alert')).toContainText('Sign-in did not complete')
    expect((await context.request.get('/api/v1/vaults/')).status()).toBe(401)
    await context.unroute(providerRoute)
    await installProviderRedirect(context, baseURL, evaluatorCode)
    await syntheticSignIn(page, baseURL)
    token = (await context.cookies(baseURL)).find(cookie => cookie.name === 'synapse_web_session' && cookie.httpOnly)?.value
  }
  if (!token) throw new Error('The synthetic session was not issued.')
  await expect(page.getByRole('heading', { name: 'Set up App Lock' })).toBeVisible()
  await page.getByRole('button', { name: 'Generate recovery key' }).click()
  const key = await page.locator('.browser-recovery-key').textContent()
  if (!key) throw new Error('The synthetic account has no recovery key.')
  await page.getByLabel('New App Lock passphrase').fill('synthetic databank demonstration')
  await page.getByLabel('Confirm passphrase').fill('synthetic databank demonstration')
  await page.getByLabel('Confirm your saved recovery key').fill(key)
  await page.getByRole('button', { name: 'Enable App Lock' }).click()
  const draftCode = await enrollBrowserDrafts(page)
  await page.getByRole('button', { name: 'Enter workspace' }).click()
  await page.getByRole('button', { name: 'New vault', exact: true }).first().click()
  await page.getByLabel('Vault name').fill('Spectroscopy lab')
  await page.getByRole('button', { name: 'Create vault', exact: true }).click()
  if (evaluatorCode) {
    await expect(page.getByRole('region', { name: 'Productivity instruments' })).toBeVisible()
    const destinations = page.getByRole('navigation', { name: 'Module destinations' })
    await expect(destinations).toBeVisible()
    await expect(await (await context.request.get('/api/v1/onboarding/status')).json()).toMatchObject({ completed: true })
    await page.screenshot({ path: info.outputPath('evaluator-dashboard-1280x832.png') })
    await destinations.getByRole('button', { name: 'Databank Pages' }).click()
  } else {
    await page.getByRole('navigation').getByRole('button', { name: 'Databank', exact: true }).click()
  }

  await page.getByRole('button', { name: 'New Collection' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Collection name').fill('Sample observations')
  await dialog.getByRole('button', { name: 'Create Collection', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Sample observations', exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Edit schema' }).click()
  await dialog.getByRole('button', { name: 'Add property' }).click()
  await dialog.getByLabel('Property name').fill('Wavelength')
  await dialog.getByLabel('Type', { exact: true }).last().click()
  await page.getByRole('option', { name: 'Number', exact: true }).click()
  await dialog.getByRole('button', { name: 'Add property' }).click()
  await dialog.getByLabel('Property name').last().fill('Status')
  await dialog.getByLabel('Type', { exact: true }).last().click()
  await page.getByRole('option', { name: 'Select', exact: true }).click()
  await dialog.getByRole('button', { name: 'Add option' }).click()
  await dialog.getByLabel('Option label').fill('Reviewed')
  await dialog.getByRole('button', { name: 'Add property' }).click()
  await dialog.getByLabel('Property name').last().fill('Observed on')
  await dialog.getByLabel('Type', { exact: true }).last().click()
  await page.getByRole('option', { name: 'Date', exact: true }).click()
  await dialog.getByRole('button', { name: 'Preview changes' }).click()
  await expect(dialog.getByRole('status')).toContainText('0 affected records')
  await dialog.getByRole('button', { name: 'Apply reviewed schema' }).click()

  await page.getByRole('button', { name: 'New record' }).click()
  await dialog.getByLabel('Record title').fill('Reference peak')
  await dialog.getByLabel('Wavelength').fill('532.5')
  await dialog.getByLabel('Status', { exact: true }).selectOption({ label: 'Reviewed' })
  const today = await page.evaluate(() => {
    const now = new Date()
    return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(value => String(value).padStart(2, '0')).join('-')
  })
  await dialog.getByLabel('Observed on').fill(today)
  await dialog.getByRole('button', { name: 'Create record' }).click()
  await expect(page.getByRole('row', { name: /Reference peak/ })).toContainText('532.5')
  const collectionUrl = page.url()
  await page.screenshot({ path: info.outputPath('databank-table-1280x832.png') })
  const audit = await new AxeBuilder({ page }).include('.databank')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(audit.violations).toEqual([])
  await page.setViewportSize({ width: 1024, height: 832 })
  const denseTable = page.getByRole('region', { name: 'Collection records table' })
  const stickyTitle = await denseTable.evaluate(table => {
    const title = table.querySelector('tbody tr > :first-child')
    if (!title || table.scrollWidth <= table.clientWidth) return false
    const before = title.getBoundingClientRect().left
    table.scrollLeft = table.scrollWidth
    const after = title.getBoundingClientRect().left
    return table.scrollLeft > 0 && Math.abs(after - before) < 2
  })
  expect(stickyTitle).toBe(true)
  await page.screenshot({ path: info.outputPath('databank-table-scroll-1024x832.png') })
  await page.setViewportSize({ width: 1280, height: 832 })

  await page.reload()
  await unlockBrowserDrafts(page, draftCode)
  await expect(page.getByRole('row', { name: /Reference peak/ })).toContainText('532.5')
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' })
  await page.setViewportSize({ width: 390, height: 844 })
  const properties = page.getByRole('button', { name: 'Properties', exact: true })
  await properties.focus()
  await expect(properties).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog.getByLabel('Wavelength')).toHaveValue('532.5')
  const mobileField = dialog.locator('.databank-property-field').first()
  await expect(mobileField).toHaveCSS('color-scheme', 'light')
  expect(await mobileField.evaluate(field => {
    const label = field.firstElementChild?.getBoundingClientRect()
    const control = field.querySelector('input, select')?.getBoundingClientRect()
    return Boolean(label && control && control.top >= label.bottom && field.scrollWidth <= field.clientWidth)
  })).toBe(true)
  const mobileAudit = await new AxeBuilder({ page }).include('.databank-dialog')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(mobileAudit.violations).toEqual([])
  await page.screenshot({ path: info.outputPath('databank-properties-390x844.png') })
  await page.keyboard.press('Escape')
  await expect(properties).toBeFocused()
  const recordsTable = page.getByRole('region', { name: 'Collection records table' })
  await recordsTable.getByRole('button', { name: 'Reference peak', exact: true }).click()
  await expect(page).toHaveURL(/\/workspace\/[^/]+\/page\/[^/]+$/)
  await expect(page.getByRole('textbox', { name: 'Page title' })).toHaveValue('Reference peak')
  if (evaluatorCode) {
    const block = page.getByLabel('Page block: Text', { exact: true })
    await block.click()
    await page.keyboard.press('ControlOrMeta+b')
    await page.keyboard.insertText('Calibrated optical reading')
    await expect(block.locator('strong')).toHaveText('Calibrated optical reading')
    const persisted = page.url()
    await page.getByRole('textbox', { name: 'Page title' }).focus()
    await expect.poll(async () => {
      const id = new URL(persisted).pathname.split('/').at(-1)
      const result = await context.request.get('/api/v1/pages/' + id)
      const body = await result.json() as { blocks?: { content: string }[] }
      return body.blocks?.some(item => item.content.includes('Calibrated optical reading')) ?? false
    }).toBe(true)
  }

  await page.setViewportSize({ width: 1280, height: 832 })
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' })
  await page.goto(collectionUrl)
  await unlockBrowserDrafts(page, draftCode)
  await page.getByRole('button', { name: 'Save a view' }).click()
  await dialog.getByLabel('View name').fill('Review board')
  await dialog.getByLabel('Layout').selectOption('board')
  await dialog.getByLabel('Group by').selectOption({ label: 'Status' })
  await dialog.getByRole('button', { name: 'Add filter' }).click()
  await dialog.getByLabel('Operator').selectOption('greater')
  await dialog.getByLabel('Match value').fill('100')
  await dialog.getByRole('button', { name: 'Save view', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Reviewed', exact: true })).toContainText('Reference peak')
  await page.reload()
  await unlockBrowserDrafts(page, draftCode)
  await expect(page.getByRole('region', { name: 'Reviewed', exact: true })).toContainText('Reference peak')
  await page.screenshot({ path: info.outputPath('databank-board-1280x832.png') })

  await page.getByRole('button', { name: 'Save a view' }).click()
  await dialog.getByLabel('View name').fill('Observation calendar')
  await dialog.getByLabel('Layout').selectOption('calendar')
  await dialog.getByLabel('Date property').selectOption({ label: 'Observed on' })
  await dialog.getByRole('button', { name: 'Save view', exact: true }).click()
  await expect(page.locator('.databank-calendar')).toContainText('Reference peak')
  const longTitle = 'SpectrophotometricBaselineWithAnUnbrokenTitle '.repeat(3).trim()
  await page.getByRole('button', { name: 'New record', exact: true }).click()
  await dialog.getByLabel('Record title').fill(longTitle)
  await dialog.getByLabel('Observed on').fill(today)
  await dialog.getByRole('button', { name: 'Create record' }).click()
  const longEvent = page.locator('.databank-calendar').getByRole('button', { name: longTitle, exact: true })
  await expect(longEvent).toHaveAttribute('title', longTitle)
  const fitsDay = (element: HTMLElement | SVGElement) => {
    const cell = element.closest('section')?.getBoundingClientRect()
    const button = element.getBoundingClientRect()
    return Boolean(cell && cell.left <= button.left && cell.right >= button.right)
  }
  expect(await longEvent.evaluate(fitsDay)).toBe(true)
  await longEvent.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('databank-calendar-1280x832.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await expect(page.locator('.databank')).toHaveCSS('color-scheme', 'light')
  expect(await longEvent.evaluate(fitsDay)).toBe(true)
  await longEvent.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('databank-calendar-light-390x844.png') })
  await page.setViewportSize({ width: 1280, height: 832 })
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' })

  await page.getByRole('button', { name: 'Archive Collection', exact: true }).click()
  await dialog.getByRole('button', { name: 'Archive Collection', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Choose a Collection' })).toBeVisible()
  await page.getByRole('button', { name: 'Archived', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Archived Collections' })).toBeVisible()
  await page.getByRole('button', { name: 'Restore', exact: true }).click()
  await expect(page.getByText('No archived Collections.')).toBeVisible()
  await page.getByRole('button', { name: 'Show active', exact: true }).click()
  await expect(page.getByRole('complementary', { name: 'Collections' }).getByRole('button', { name: 'Sample observations' })).toBeVisible()
  await page.getByRole('navigation').getByRole('button', { name: 'Capture', exact: true }).click()
  const captures = page.getByRole('region', { name: 'Capture', exact: true })
  await captures.getByRole('button', { name: 'New capture', exact: true }).first().click()
  const creating = page.getByRole('dialog', { name: 'New capture' })
  await creating.getByLabel('Title', { exact: true }).fill('Bench Capture')
  await creating.getByLabel('Note', { exact: true }).fill('Initial bench observation')
  await creating.getByRole('button', { name: 'Save capture', exact: true }).click()
  await expect(creating).toBeHidden()
  await page.getByRole('button', { name: 'Open Bench Capture', exact: true }).click()
  await page.getByRole('dialog', { name: 'Capture details' }).getByRole('button', { name: 'File in Databank Collection' }).click()
  await page.getByRole('complementary', { name: 'Collections' }).getByRole('button', { name: 'Sample observations', exact: true }).click()
  await page.getByRole('button', { name: 'Review filing' }).click()
  const filing = page.getByRole('dialog', { name: 'Review filing' })
  await expect(filing.getByLabel('Record content')).toHaveValue('Initial bench observation')
  await filing.getByLabel('Record title').fill('Reviewed bench note')
  await filing.getByLabel('Record content').fill('Edited after reviewing the original Capture')
  await filing.getByLabel('Wavelength').fill('550')
  await filing.getByRole('radio', { name: 'Archive as filed' }).check()
  await page.screenshot({ path: info.outputPath('databank-filing-review-1280x832.png') })

  let acknowledge!: (status: number) => void
  const committed = new Promise<number>(resolve => { acknowledge = resolve })
  await page.route('**/from-capture', async route => {
    const actual = await route.fetch()
    await route.abort()
    acknowledge(actual.status())
  }, { times: 1 })
  await filing.getByRole('button', { name: 'Confirm filing' }).click()
  expect(await committed).toBe(200)
  const protectedRows = await page.evaluate(() => new Promise<{ count: number; protectsAll: boolean }>((resolve, reject) => {
    const open = indexedDB.open('synapse-recovery', 2)
    open.onerror = () => reject(new Error('Could not inspect synthetic draft storage.'))
    open.onsuccess = () => {
      const db = open.result
      const transaction = db.transaction('drafts', 'readonly')
      const entries = transaction.objectStore('drafts').getAll()
      transaction.oncomplete = () => {
        const rows = entries.result as Record<string, unknown>[]
        db.close()
        resolve({ count: rows.length,
          protectsAll: rows.every(row => 'sealed' in row && !('title' in row) && !('payload' in row)) })
      }
    }
  }))
  expect(protectedRows.count).toBeGreaterThan(0)
  expect(protectedRows.protectsAll).toBe(true)
  const emptyDevice = await browser.newContext()
  try {
    await emptyDevice.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort())
    await emptyDevice.addCookies([{ name: 'synapse_web_session', value: token, url: baseURL, httpOnly: true, sameSite: 'Lax' }])
    const freshTab = await emptyDevice.newPage()
    await freshTab.goto(collectionUrl)
    await expect(freshTab.getByRole('heading', { name: 'Protect browser drafts' })).toBeVisible()
    await expect(freshTab.getByRole('button', { name: 'Check original save' })).toHaveCount(0)
    const newDeviceKey = await enrollBrowserDrafts(freshTab)
    expect(newDeviceKey === draftCode).toBe(false)
    await expect(freshTab.getByRole('row', { name: /Reviewed bench note/ })).toHaveCount(1)
  } finally {
    await emptyDevice.close()
  }
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Unlock browser drafts' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Check original save' })).toHaveCount(0)
  await unlockBrowserDrafts(page, '0'.repeat(64))
  await expect(page.getByRole('alert')).toContainText('Could not open protected drafts')
  await unlockBrowserDrafts(page, draftCode)
  await page.getByRole('button', { name: 'Check original save' }).click()
  await expect(page.getByRole('button', { name: 'Check original save' })).toHaveCount(0)
  await page.goto(collectionUrl)
  await unlockBrowserDrafts(page, draftCode)
  const filed = page.getByRole('row', { name: /Reviewed bench note/ })
  await expect(filed).toHaveCount(1)
  await expect(filed).toContainText('550')
  await filed.getByRole('button', { name: 'Reviewed bench note', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Page title' })).toHaveValue('Reviewed bench note')
  await expect(page.getByText('Edited after reviewing the original Capture', { exact: true })).toBeVisible()
  await page.goto(collectionUrl)
  await unlockBrowserDrafts(page, draftCode)
  await filed.getByRole('button', { name: 'Properties' }).click()
  await dialog.getByRole('button', { name: 'Inspect source Capture' }).click()
  await expect(dialog.getByRole('region', { name: 'Capture source' })).toContainText('Bench Capture')
  await expect(dialog.getByRole('region', { name: 'Capture source' })).toContainText('Archived when filed')
  await page.screenshot({ path: info.outputPath('databank-source-reference-1280x832.png') })
  await dialog.getByRole('button', { name: 'Open source Capture' }).click()
  await expect(page.getByRole('dialog', { name: 'Capture details' })).toContainText('Filed as page')
  await expect(page.getByRole('dialog', { name: 'Capture details' }).getByRole('textbox', { name: 'Note', exact: true })).toHaveValue('Initial bench observation')

  await page.goto(collectionUrl)
  await unlockBrowserDrafts(page, draftCode)
  const vaultId = new URL(collectionUrl).pathname.split('/')[2]
  const linked = await page.evaluate(async vault => {
    const session = await (await fetch('/api/v1/auth/web/session')).json() as { csrf_token: string }
    const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrf_token }
    const canvas = await fetch('/api/v1/vaults/' + vault + '/canvases', {
      method: 'POST', headers, body: JSON.stringify({ title: 'Experiment map' }),
    })
    if (!canvas.ok) throw new Error('Synthetic Canvas setup failed.')
    const created = await canvas.json() as { id: string }
    return { canvas: created.id }
  }, vaultId)
  await page.getByRole('button', { name: 'Edit schema' }).click()
  for (const [name, kind] of [['Protocol', 'page'], ['Evidence map', 'canvas']]) {
    await dialog.getByRole('button', { name: 'Add property' }).click()
    await dialog.getByLabel('Property name', { exact: true }).last().fill(name)
    await dialog.getByLabel('Type', { exact: true }).last().click()
  await page.getByRole('option', { name: 'Relation', exact: true }).click()
    await dialog.getByLabel('Link target', { exact: true }).last().click()
    await page.getByRole('option', { name: kind === 'page' ? 'Pages in this Vault' : 'Canvases in this Vault', exact: true }).click()
  }
  await dialog.getByRole('button', { name: 'Preview changes' }).click()
  await dialog.getByRole('button', { name: 'Apply reviewed schema' }).click()
  await filed.getByRole('button', { name: 'Properties', exact: true }).click()
  const protocol = dialog.locator('.databank-property-field').filter({ hasText: 'Protocol' })
  await protocol.getByRole('button', { name: 'Choose linked item' }).click()
  await protocol.getByLabel('Protocol', { exact: true }).selectOption({ label: 'Reference peak' })
  const map = dialog.locator('.databank-property-field').filter({ hasText: 'Evidence map' })
  await map.getByRole('button', { name: 'Choose linked item' }).click()
  await map.getByLabel('Evidence map', { exact: true }).selectOption(linked.canvas)
  await dialog.getByRole('button', { name: 'Save properties', exact: true }).click()
  await filed.getByRole('button', { name: 'Open linked page', exact: true }).click()
  await expect(page.getByText('Reference peak', { exact: true }).first()).toBeVisible()
  await page.goto(collectionUrl)
  await unlockBrowserDrafts(page, draftCode)
  await filed.getByRole('button', { name: 'Open linked canvas', exact: true }).click()
  await expect(page).toHaveURL(new RegExp('/canvas/' + linked.canvas + '$'))
  await expect(page.locator('.canvas-editor')).toBeVisible()
  await page.goto(collectionUrl)
  await unlockBrowserDrafts(page, draftCode)
  await expect(filed.getByRole('button', { name: 'Open linked canvas', exact: true })).toBeVisible()
  await page.screenshot({ path: info.outputPath('databank-page-canvas-relations-1280x832.png') })

  await page.evaluate(async id => {
    const session = await (await fetch('/api/v1/auth/web/session')).json() as { csrf_token: string }
    const response = await fetch('/api/v1/canvases/' + id, {
      method: 'DELETE', headers: { 'X-CSRF-Token': session.csrf_token },
    })
    if (!response.ok) throw new Error('Synthetic target retirement failed.')
  }, linked.canvas)
  await page.reload()
  await unlockBrowserDrafts(page, draftCode)
  await expect(filed).toContainText('Link unavailable')
  await filed.getByRole('button', { name: 'Properties', exact: true }).click()
  await dialog.getByRole('button', { name: 'Remove unavailable Evidence map', exact: true }).click()
  await dialog.getByRole('button', { name: 'Save properties', exact: true }).click()
  await expect(filed).not.toContainText('Link unavailable')
  await page.setViewportSize({ width: 390, height: 844 })
  await filed.getByRole('button', { name: 'Properties', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Change linked item' })).toBeVisible()
  await page.screenshot({ path: info.outputPath('databank-linked-properties-390x844.png') })
  await dialog.getByRole('button', { name: 'Close Databank dialog' }).click()
  await page.setViewportSize({ width: 1280, height: 832 })

  await page.getByRole('button', { name: 'Save a view' }).click()
  await dialog.getByLabel('View name').fill('Evidence priorities')
  await dialog.getByLabel('Group by').selectOption({ label: 'Wavelength' })
  await dialog.getByLabel('Sort by', { exact: true }).selectOption({ label: 'Wavelength' })
  await dialog.getByLabel('Sort direction', { exact: true }).selectOption('desc')
  await dialog.getByRole('button', { name: 'Add secondary sort' }).click()
  await expect(dialog.getByLabel('Then sort by')).toHaveValue('')
  await dialog.getByLabel('Match conditions', { exact: true }).selectOption('or')
  await dialog.getByRole('button', { name: 'Add filter', exact: true }).click()
  await dialog.getByLabel('Filter property', { exact: true }).selectOption({ label: 'Wavelength' })
  await dialog.getByLabel('Operator', { exact: true }).selectOption('greater')
  await dialog.getByLabel('Match value', { exact: true }).fill('540')
  await dialog.getByRole('button', { name: 'Add condition group' }).click()
  const group = dialog.getByRole('group', { name: 'Condition group 1', exact: true })
  await group.getByLabel('Filter property', { exact: true }).selectOption({ label: 'Status' })
  await group.getByLabel('Match value', { exact: true }).selectOption({ label: 'Reviewed' })
  await group.getByRole('button', { name: 'Add group condition' }).click()
  const groupFilters = group.locator('.databank-view-filter')
  await groupFilters.last().getByLabel('Filter property', { exact: true }).selectOption({ label: 'Wavelength' })
  await groupFilters.last().getByLabel('Operator', { exact: true }).selectOption('greater')
  await groupFilters.last().getByLabel('Match value', { exact: true }).fill('500')
  await dialog.getByRole('button', { name: 'Save view', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Edit view', exact: true })).toBeVisible()
  await expect(page.locator('.databank-table-group')).toHaveText(['532.5', '550'])
  await expect(page.getByRole('row', { name: /Spectrophotometric/ })).toHaveCount(0)
  const prioritiesUrl = page.url()
  await page.reload()
  await unlockBrowserDrafts(page, draftCode)
  await expect(page).toHaveURL(prioritiesUrl)
  await expect(page.locator('.databank-table-group')).toHaveText(['532.5', '550'])
  await page.getByRole('button', { name: 'Edit view', exact: true }).click()
  await expect(dialog.getByLabel('Then sort by')).toHaveValue('')
  await expect(dialog.getByRole('group', { name: 'Condition group 1', exact: true })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await dialog.getByLabel('Sort direction', { exact: true }).evaluate(element =>
    element.getBoundingClientRect().height)).toBeLessThan(72)
  await dialog.getByLabel('Match conditions', { exact: true }).focus()
  await expect(dialog.getByLabel('Match conditions', { exact: true })).toBeFocused()
  await page.screenshot({ path: info.outputPath('databank-advanced-query-390x844.png') })
  const queryAudit = await new AxeBuilder({ page }).include('.databank-dialog')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(queryAudit.violations).toEqual([])
  await dialog.getByRole('button', { name: 'Close Databank dialog' }).click()
  await page.setViewportSize({ width: 1280, height: 832 })
  await page.goto(collectionUrl)
  await unlockBrowserDrafts(page, draftCode)

  // Carry the encrypted enrollment in memory so recording never opens a key generation view.
  const recording = await browser.newContext({ colorScheme: 'dark', viewport: { width: 1280, height: 832 },
    storageState: await settledBrowserDraftState(context, baseURL),
    recordVideo: { dir: info.outputPath('recording'), size: { width: 1280, height: 832 } } })
  try {
    await recording.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort())
    const evidence = await recording.newPage()
    await evidence.goto(collectionUrl)
    await unlockBrowserDrafts(evidence, draftCode)
    await expect(evidence.getByRole('row', { name: /Reference peak/ })).toContainText('532.5')
    await evidence.getByRole('row', { name: /Reference peak/ }).getByRole('button', { name: 'Properties', exact: true }).click()
    await evidence.getByRole('dialog').getByLabel('Wavelength').fill('532.7')
    await evidence.getByRole('button', { name: 'Save properties', exact: true }).click()
    await expect(evidence.getByRole('row', { name: /Reference peak/ })).toContainText('532.7')
    await evidence.getByRole('region', { name: 'Collection records table' })
      .getByRole('button', { name: 'Reference peak', exact: true }).click()
    await expect(evidence.getByRole('textbox', { name: 'Page title' })).toHaveValue('Reference peak')
  } finally {
    await recording.close()
  }

  await page.goto(collectionUrl)
  await unlockBrowserDrafts(page, draftCode)
  await page.getByRole('button', { name: 'Save a view' }).click()
  await dialog.getByLabel('View name').fill('Wavelength order')
  await dialog.getByLabel('Sort by').selectOption({ label: 'Wavelength' })
  await dialog.getByRole('button', { name: 'Save view', exact: true }).click()
  await expect(page.getByRole('row', { name: /Reference peak/ })).toBeVisible()
  const orderedViewUrl = page.url()

  await page.goto(collectionUrl)
  await unlockBrowserDrafts(page, draftCode)
  await page.getByRole('button', { name: 'Edit schema' }).click()
  await dialog.getByRole('button', { name: 'Remove Wavelength' }).click()
  await dialog.getByRole('button', { name: 'Preview changes', exact: true }).click()
  await dialog.getByRole('button', { name: 'Apply reviewed schema' }).click()
  await expect(dialog).toBeHidden()

  await page.goto(orderedViewUrl)
  await unlockBrowserDrafts(page, draftCode)
  await expect(page.getByRole('alert').filter({ hasText: 'The schema changed' })).toBeVisible()
  await page.getByRole('button', { name: 'Edit view' }).click()
  await expect(dialog.getByRole('status')).toContainText('saved properties are unavailable')
  const sort = dialog.getByLabel('Sort by')
  await expect(sort.locator('option:checked')).toHaveText('Previous sort property unavailable')
  await expect(dialog.getByRole('button', { name: 'Save view', exact: true })).toBeDisabled()
  await sort.selectOption({ label: 'Record title' })
  await dialog.getByRole('button', { name: 'Save view', exact: true }).click()
  await expect(page.getByRole('row', { name: /Reference peak/ })).toBeVisible()
  // Typed computation journey uses the real schema/record API and encrypted raw-form custody.
  await page.goto(collectionUrl)
  await unlockBrowserDrafts(page, draftCode)
  await page.getByRole('button', { name: 'Edit schema' }).click()
  async function addField(name: string, kind: string) {
    await dialog.getByRole('button', { name: 'Add property' }).click()
    await dialog.getByLabel('Property name', { exact: true }).last().fill(name)
    await dialog.getByLabel('Type', { exact: true }).last().click()
    await page.getByRole('option', { name: kind, exact: true }).click()
  }
  async function choose(label: string, name: string) {
    await dialog.getByRole('combobox', { name: label, exact: true }).click()
    await page.getByRole('option', { name, exact: true }).click()
  }
  await addField('Signal', 'Number')
  await addField('Adjusted signal', 'Formula')
  await choose('Expression operation', 'Add')
  await choose('Left value operation', 'Property')
  await choose('Left value property', 'Signal')
  await dialog.getByLabel('Right value number', { exact: true }).fill('-')
  await dialog.getByRole('button', { name: 'Preview changes', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('Correct each number')
  async function resumeNumberDraft() {
    await dialog.getByRole('button', { name: 'Close Databank dialog' }).click()
    if ((page.viewportSize()?.width ?? 1280) <= 760) {
      await page.getByRole('button', { name: 'Open navigation', exact: true }).click()
      await expect(page.getByRole('complementary', { name: 'Workspace navigation' })).toHaveClass(/is-open/)
    }
    await page.getByRole('button', { name: 'Lock', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Unlock Synapse' })).toBeVisible()
    await page.getByLabel('App Lock passphrase').fill('synthetic databank demonstration')
    await page.getByRole('button', { name: 'Unlock', exact: true }).click()
    await unlockBrowserDrafts(page, draftCode)
    await page.getByRole('button', { name: /Recovery.*draft|Recover.*draft/i }).click()
    const recovery = page.getByRole('dialog', { name: 'Recovery drafts' })
    await recovery.getByRole('button', { name: /Sample observations.*Schema/ }).click()
    await recovery.getByRole('button', { name: 'Resume schema draft' }).click()
    return recovery
  }
  const recovery = await resumeNumberDraft()
  await expect(recovery.getByLabel('Right value number', { exact: true })).toHaveValue('-')
  await recovery.getByLabel('Right value number', { exact: true }).fill('5')
  await recovery.getByRole('button', { name: 'Preview changes', exact: true }).click()
  await recovery.getByRole('button', { name: 'Apply reviewed schema', exact: true }).click()
  await expect(recovery.getByRole('status')).toContainText('Changes saved.')
  await recovery.getByRole('button', { name: 'Close recovery', exact: true }).click()
  await page.goto(collectionUrl)
  await unlockBrowserDrafts(page, draftCode)
  const peak = page.getByRole('row', { name: /Reference peak/ })
  await peak.getByRole('button', { name: /^Properties/ }).click()
  await dialog.getByLabel('Signal', { exact: true }).fill('20')
  await dialog.getByRole('button', { name: 'Save properties' }).click()
  await expect(peak).toContainText('25')
  await page.getByRole('button', { name: 'Edit schema' }).click()
  await addField('Samples', 'Relation')
  await choose('Destination Collection', 'Sample observations')
  await dialog.getByLabel('Allow multiple linked items').last().check()
  await addField('Signal total', 'Rollup')
  await choose('Relation property', 'Samples')
  await choose('Rollup calculation', 'Sum')
  await choose('Related number property', 'Signal')
  await dialog.getByRole('button', { name: 'Preview changes', exact: true }).click()
  await dialog.getByRole('button', { name: 'Apply reviewed schema', exact: true }).click()
  const bench = page.getByRole('row', { name: /Reviewed bench note/ })
  await bench.getByRole('button', { name: /^Properties/ }).click()
  await dialog.getByLabel('Signal', { exact: true }).fill('30')
  await dialog.getByRole('button', { name: 'Choose linked item' }).last().click()
  const samples = dialog.getByRole('group', { name: 'Samples', exact: true })
  await samples.getByLabel('Reference peak', { exact: true }).check()
  await samples.getByLabel('Reviewed bench note', { exact: true }).check()
  await dialog.getByRole('button', { name: 'Save properties' }).click()
  await expect(bench).toContainText('50')
  await bench.getByRole('button', { name: /^Properties/ }).click()
  const total = dialog.locator('.databank-property-field').filter({ hasText: 'Signal total' })
  await total.getByText('Inspect calculation inputs').click()
  await expect(total.getByText('Signal: 20', { exact: true })).toBeVisible()
  await expect(total.getByText('Signal: 30', { exact: true })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await total.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('databank-calculation-inputs-390x844.png') })
  const computationsAudit = await new AxeBuilder({ page }).include('.databank-dialog')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(computationsAudit.violations).toEqual([])
  await dialog.getByRole('button', { name: 'Close Databank dialog' }).click()
  await page.getByRole('button', { name: 'Edit schema' }).click()
  await dialog.getByLabel('Right value number', { exact: true }).fill('1e-')
  const existingFormula = await resumeNumberDraft()
  await expect(existingFormula.getByLabel('Right value number', { exact: true })).toHaveValue('1e-')
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await expect(existingFormula.locator('.databank-schema-editor')).toHaveCSS('color-scheme', 'light')
  await existingFormula.getByRole('button', { name: 'Preview changes', exact: true }).click()
  await expect(existingFormula.getByLabel('Right value number', { exact: true })).toBeFocused()
  await existingFormula.getByLabel('Right value number', { exact: true }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('databank-existing-formula-recovery-390x844.png') })
  const schemaAudit = await new AxeBuilder({ page }).include('.recovery-review')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(schemaAudit.violations).toEqual([])
  await existingFormula.getByLabel('Right value number', { exact: true }).fill('5')
  await existingFormula.getByRole('button', { name: 'Preview changes', exact: true }).click()
  await existingFormula.getByRole('button', { name: 'Apply reviewed schema', exact: true }).click()
  await expect(existingFormula.getByRole('status')).toContainText('Changes saved.')
  await existingFormula.getByRole('button', { name: 'Close recovery', exact: true }).click()
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' })
  await page.setViewportSize({ width: 1280, height: 832 })
  await page.goto(collectionUrl)
  await unlockBrowserDrafts(page, draftCode)
  await expect(bench).toContainText('50')
  await page.getByRole('button', { name: 'Save a view' }).click()
  await dialog.getByLabel('View name').fill('Calculated readings')
  await dialog.getByLabel('Sort by', { exact: true }).selectOption({ label: 'Adjusted signal' })
  await dialog.getByLabel('Sort direction', { exact: true }).selectOption('desc')
  await dialog.getByRole('button', { name: 'Add filter', exact: true }).click()
  await dialog.getByLabel('Filter property', { exact: true }).selectOption({ label: 'Adjusted signal' })
  await dialog.getByLabel('Operator', { exact: true }).selectOption('greater')
  await dialog.getByLabel('Match value', { exact: true }).fill('26')
  await dialog.getByRole('button', { name: 'Save view', exact: true }).click()
  await expect(page.getByRole('row', { name: /Reviewed bench note/ })).toBeVisible()
  await expect(page.getByRole('row', { name: /Reference peak/ })).toHaveCount(0)
  await page.reload()
  await unlockBrowserDrafts(page, draftCode)
  await expect(page.getByRole('row', { name: /Reviewed bench note/ })).toBeVisible()
  await page.getByRole('button', { name: 'Save a view' }).click()
  await dialog.getByLabel('View name').fill('Calculated board')
  await dialog.getByLabel('Layout').selectOption('board')
  await dialog.getByLabel('Group by').selectOption({ label: 'Adjusted signal' })
  await dialog.getByRole('button', { name: 'Save view', exact: true }).click()
  await expect(page.getByRole('region', { name: '35', exact: true })).toContainText('Reviewed bench note')
  const computedBoardUrl = page.url()
  await page.getByRole('button', { name: 'Save a view' }).click()
  await dialog.getByLabel('View name').fill('Calculated calendar')
  await dialog.getByLabel('Layout').selectOption('calendar')
  await dialog.getByLabel('Date property').selectOption({ label: 'Observed on' })
  await dialog.getByLabel('Sort by', { exact: true }).selectOption({ label: 'Adjusted signal' })
  await dialog.getByRole('button', { name: 'Save view', exact: true }).click()
  await expect(page.locator('.databank-calendar').getByRole('button', { name: 'Reference peak', exact: true })).toBeVisible()
  await page.screenshot({ path: info.outputPath('databank-computed-calendar-1280x832.png') })
  await page.goto(collectionUrl)
  await unlockBrowserDrafts(page, draftCode)
  await expect(bench).toContainText('50')
  await page.setViewportSize({ width: 1280, height: 832 })
  await page.screenshot({ path: info.outputPath('databank-computed-table-1280x832.png') })
  const computedRecording = await browser.newContext({ colorScheme: 'dark', viewport: { width: 1280, height: 832 },
    storageState: await settledBrowserDraftState(context, baseURL),
    recordVideo: { dir: info.outputPath('computed-recording'), size: { width: 1280, height: 832 } } })
  try {
    await computedRecording.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort())
    const evidence = await computedRecording.newPage()
    await evidence.goto(collectionUrl)
    await unlockBrowserDrafts(evidence, draftCode)
    await evidence.getByRole('row', { name: /Reviewed bench note/ }).getByRole('button', { name: /^Properties/ }).click()
    const calculatedInputs = evidence.getByRole('dialog').locator('.databank-property-field').filter({ hasText: 'Signal total' })
    await calculatedInputs.getByText('Inspect calculation inputs').click()
    await expect(calculatedInputs.getByText('Signal: 20', { exact: true })).toBeVisible()
    await calculatedInputs.scrollIntoViewIfNeeded()
    await evidence.getByRole('button', { name: 'Close Databank dialog' }).click()
    await evidence.goto(computedBoardUrl)
    await unlockBrowserDrafts(evidence, draftCode)
    await expect(evidence.getByRole('region', { name: '35', exact: true })).toContainText('Reviewed bench note')
    await evidence.screenshot({ path: info.outputPath('databank-computed-board-1280x832.png') })
    const source = evidence.getByRole('region', { name: '35', exact: true }).getByRole('button', { name: 'Reviewed bench note', exact: true })
    await source.focus()
    await expect(source).toBeFocused()
    await evidence.keyboard.press('Enter')
    await expect(evidence.getByRole('textbox', { name: 'Page title' })).toHaveValue('Reviewed bench note')
  } finally {
    await computedRecording.close()
  }
  const questRecording = await browser.newContext({ colorScheme: 'dark', viewport: { width: 1280, height: 832 },
    storageState: await settledBrowserDraftState(context, baseURL),
    recordVideo: { dir: info.outputPath('page-quest-recording'), size: { width: 1280, height: 832 } } })
  try {
    await questRecording.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort())
    const evidence = await questRecording.newPage()
    await evidence.goto(collectionUrl); await unlockBrowserDrafts(evidence, draftCode)
    await evidence.getByRole('row', { name: /Reference peak/ }).getByRole('button', { name: 'Reference peak', exact: true }).click()
    await expect(evidence.getByRole('textbox', { name: 'Page title', exact: true })).toHaveValue('Reference peak')
    try {
      await pageQuestsJourney(evidence, questRecording, info, draftCode)
      await questDayJourney(evidence, questRecording, info, draftCode)
      await questCollectionRestoreJourney(evidence, questRecording, info, draftCode)
      await questUndoJourney(evidence, questRecording, info, draftCode)
      await focusJourney(evidence, questRecording, info, draftCode)
      await habitSessionsJourney(evidence, questRecording, info, draftCode)
      await cloudExportJourney(evidence, info, collectionUrl, draftCode)
      if (evaluatorCode) {
        await test.step('Open canonical Chrono dates', () => chronoMarkersJourney(evidence, info, collectionUrl, draftCode), { timeout: 35_000 })
        await test.step('Choose a repeated calendar time', () => chronoTimeZoneJourney(evidence, info, collectionUrl, draftCode), { timeout: 30_000 })
        await test.step('Review and recover a private time block', () => chronoTimeBlockJourney(evidence, info, collectionUrl, draftCode), { timeout: 35_000 })
        await evidence.setViewportSize({ width: 1280, height: 832 })
        await test.step('Verify confirmed Focus effort and recovery', () => focusEffortJourney(evidence, questRecording, info, draftCode), { timeout: 35_000 })
      }
      await test.step('Repair a terminal linked Focus rejection', () => focusRepairJourney(evidence, questRecording, info, draftCode), { timeout: 35_000 })
      if (evaluatorCode) {
        await test.step('Open and retire a canonical Canvas reference', () => canvasReferenceJourney(evidence, info), { timeout: 45_000 })
        await test.step('Ask Synix with an explicit source grant and recover its receipt', () => synixResearchJourney(evidence, info, draftCode), { timeout: 55_000 })
        await test.step('Carry one Capture-filed record through Chrono, Graph and reviewed Synix work',
          () => connectedRecordJourney(evidence, info, collectionUrl, draftCode), { timeout: 90_000 })
      }
    }
    catch (error) {
      await evidence.screenshot({ path: info.outputPath('page-quest-first-failure.png'), timeout: 2_000 }).catch(() => undefined)
      throw error
    }
  } finally { await questRecording.close() }
  if (evaluatorCode) {
    await page.getByRole('button', { name: 'Lock', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Unlock Synapse' })).toBeVisible()
    await page.screenshot({ path: info.outputPath('evaluator-locked-1280x832.png') })
    await page.reload()
    await page.getByRole('button', { name: 'Use recovery key' }).click()
    await page.getByRole('button', { name: 'Generate recovery key' }).click()
    const replacement = await page.locator('.browser-recovery-key').textContent()
    if (!replacement || replacement === key) throw new Error('Synthetic App Lock did not issue new recovery material.')
    const rotatedPassphrase = 'synthetic evaluator rotated passphrase'
    await page.getByLabel('Current recovery key').fill(key)
    await page.getByLabel('New App Lock passphrase').fill(rotatedPassphrase)
    await page.getByLabel('Confirm passphrase').fill(rotatedPassphrase)
    await page.getByLabel('Confirm your saved recovery key').fill(replacement)
    await page.getByRole('button', { name: 'Set new App Lock' }).click()
    await unlockBrowserDrafts(page, draftCode)
    await expect(page.getByRole('combobox', { name: 'Active vault' })).toContainText('Spectroscopy lab')
    await page.getByRole('button', { name: 'Synthetic Evaluator', exact: true }).click()
    const signout = page.getByRole('dialog', { name: 'Sign out?' })
    await signout.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(page.getByRole('link', { name: 'Continue with Google' })).toBeVisible()
    await expect.poll(() => countBrowserDraftEnrollments(page)).toBe(0)
    const retired = await browser.newContext()
    try {
      await retired.addCookies([{ name: 'synapse_web_session', value: token, url: baseURL, httpOnly: true, sameSite: 'Lax' }])
      expect((await retired.request.get(baseURL + '/api/v1/vaults/')).status()).toBe(401)
    } finally {
      await retired.close()
    }
    await syntheticSignIn(page, baseURL)
    await expect(page.getByRole('heading', { name: 'Unlock Synapse' })).toBeVisible()
    await page.getByLabel('App Lock passphrase').fill(rotatedPassphrase)
    await page.getByRole('button', { name: 'Unlock', exact: true }).click()
    await enrollBrowserDrafts(page)
    await expect(page.getByRole('combobox', { name: 'Active vault' })).toContainText('Spectroscopy lab')
    await page.getByRole('navigation').getByRole('button', { name: 'Databank', exact: true }).click()
    await page.getByRole('complementary', { name: 'Collections' }).getByRole('button', { name: 'Sample observations' }).click()
    await expect(page.getByRole('row', { name: /Reviewed bench note/ })).toHaveCount(1)
    await page.getByRole('row', { name: /Reference peak/ }).getByRole('button', { name: 'Reference peak', exact: true }).click()
    await expect(page.getByLabel('Page block: Text', { exact: true }).locator('strong')).toHaveText('Calibrated optical reading')
    await page.screenshot({ path: info.outputPath('evaluator-returned-record-1280x832.png') })
  }
})
