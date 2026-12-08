import AxeBuilder from '@axe-core/playwright'
import { expect, type Page, type Response, type TestInfo } from '@playwright/test'
import { unlockBrowserDrafts } from './browserDraftProtection'

export async function smartMemoJourney(page: Page, info: TestInfo, draftCode: string) {
  const id = new URL(page.url()).pathname.split('/')[2]
  const vault = '/api/v1/vaults/' + id
  const nav = page.getByRole('complementary', { name: 'Workspace navigation', exact: true })
  await nav.getByRole('button', { name: 'Synix', exact: true }).click()
  await page.getByRole('button', { name: 'Research access', exact: true }).click()
  const access = page.getByRole('region', { name: 'Research access', exact: true })
  await access.getByRole('button', { name: 'Allow Smart Memos', exact: true }).click()
  await page.getByRole('dialog', { name: 'Grant source access', exact: true })
    .getByRole('button', { name: 'Grant source access', exact: true }).click()
  await access.getByRole('button', { name: 'Review simulation', exact: true }).click()
  await page.getByRole('dialog', { name: 'Approve simulation', exact: true })
    .getByRole('button', { name: 'Approve simulation', exact: true }).click()
  await nav.getByRole('button', { name: 'Capture', exact: true }).click()
  await page.getByRole('button', { name: 'Smart Memo', exact: true }).click()
  const memo = page.getByRole('dialog', { name: 'Smart Memo', exact: true })
  const title = 'Original bench memo'
  const body = 'Calibrate the lens after the observation.'
  await memo.getByLabel('Memo title', { exact: true }).fill(title)
  await memo.getByLabel('Original text', { exact: true }).fill(body)
  await expect(memo.getByRole('button', { name: 'Save original Capture', exact: true })).toBeDisabled()
  await memo.getByRole('checkbox', { name: /I wrote this text here/ }).check()
  await memo.getByRole('button', { name: 'Save original Capture', exact: true }).click()
  await expect(memo.getByRole('status')).toContainText('The original memo is saved in Capture.')
  const proposals = page.getByRole('region', { name: 'Smart Memo proposals', exact: true })
  const stages: { stage: 'dispatch' | 'verification'; status: number }[] = []
  const record = (response: Response) => {
    if (response.request().method() !== 'POST') return
    const path = new URL(response.url()).pathname
    if (path.endsWith('/synix/connected-turns')) stages.push({ stage: 'dispatch', status: response.status() })
    else if (/\/synix\/connected-turns\/[^/]+\/recover$/.test(path)) {
      stages.push({ stage: 'verification', status: response.status() })
    }
  }
  page.on('response', record)
  try {
    await memo.getByRole('button', { name: 'Prepare proposals · Simulation', exact: true }).click()
    await expect(proposals).toBeVisible()
    expect(stages).toContainEqual({ stage: 'dispatch', status: 200 })
    expect(stages).toContainEqual({ stage: 'verification', status: 200 })
  } catch (cause) {
    const browser = await page.evaluate(() => ({
      visibility: document.visibilityState,
      pending: Object.keys(localStorage).filter(key => key.startsWith('synapse-browser-entity-change:pending:')
        || key.startsWith('synapse-synix-authority:pending:')).length,
    }))
    throw new Error('Smart Memo publication stages: ' + JSON.stringify({ stages, browser }), { cause })
  } finally {
    page.off('response', record)
  }
  const pageProposal = proposals.getByRole('region', { name: 'Page proposal', exact: true })
  await pageProposal.getByLabel('Title', { exact: true }).fill('Reviewed bench Page')
  await pageProposal.getByRole('button', { name: 'Review Page', exact: true }).focus()
  await page.keyboard.press('Enter')
  const confirm = page.getByRole('dialog', { name: 'Approve this proposal?', exact: true })
  await expect(confirm).toContainText('Reviewed bench Page')
  await expect(confirm).toContainText(title)
  await page.screenshot({ path: info.outputPath('smart-memo-page-review-1280x832.png') })
  let sends = 0
  const firstDecision = '**/smart-memo/turns/*/items/1/decision'
  await page.route(firstDecision, async route => {
    sends++
    const committed = await route.fetch()
    expect(committed.status()).toBe(200)
    await route.abort('failed')
  })
  try {
    const replyLost = page.waitForEvent('requestfailed', request => request.url().includes('/items/1/decision'))
    await confirm.getByRole('button', { name: 'Create this item', exact: true }).click()
    await replyLost
    await expect(proposals.getByText(/exact request is protected/)).toBeVisible()
    await memo.getByRole('button', { name: 'Close Smart Memo', exact: true }).click()
    await nav.getByRole('button', { name: 'New vault', exact: true }).click()
    const createVault = page.getByRole('dialog', { name: 'Create a vault', exact: true })
    await createVault.getByLabel('Vault name', { exact: true }).fill('Separate memo workspace')
    await createVault.getByRole('button', { name: 'Create vault', exact: true }).click()
    await expect(createVault).toBeHidden()
    await nav.getByRole('combobox', { name: 'Active vault', exact: true }).click()
    await page.getByRole('option', { name: 'Separate memo workspace', exact: true }).click()
    await expect(page).toHaveURL(/\/workspace\/[0-9a-f-]{36}\/hub$/)
    expect(new URL(page.url()).pathname.split('/')[2]).not.toBe(id)
    await page.reload()
    await unlockBrowserDrafts(page, draftCode)
    await page.getByRole('button', { name: /recovery draft/i }).click()
    const recovery = page.getByRole('dialog', { name: 'Recovery drafts', exact: true })
    await recovery.getByRole('button', { name: 'Original Smart Memo decision', exact: false }).click()
    const receiptChecked = page.waitForResponse(response => new URL(response.url()).pathname.startsWith(vault + '/smart-memo/')
      && new URL(response.url()).pathname.endsWith('/items/1/receipt'))
    await recovery.getByRole('button', { name: 'Check proposal receipt', exact: true }).click()
    expect((await receiptChecked).status()).toBe(200)
    await expect(recovery.getByText('Changes saved.', { exact: true })).toBeVisible()
    expect(sends).toBe(1)
    await recovery.getByRole('button', { name: 'Original Synix question', exact: false }).click()
    await recovery.getByRole('button', { name: 'Check original Synix question', exact: true }).click()
    await expect(recovery.getByText('Original question: complete.', { exact: true })).toBeVisible()
    await expect(proposals).toHaveCount(0)
    await recovery.getByRole('button', { name: 'Close recovery', exact: true }).click()
    await nav.getByRole('combobox', { name: 'Active vault', exact: true }).click()
    await page.getByRole('option', { name: 'Smart Memo review', exact: true }).click()
    await expect(page).toHaveURL(new RegExp('/workspace/' + id + '/hub$'))
    await nav.getByRole('button', { name: 'Capture', exact: true }).click()
    await expect(page).toHaveURL(new RegExp('/workspace/' + id + '/inbox$'))
    await expect(nav.getByRole('combobox', { name: 'Active vault', exact: true })).toHaveText('Smart Memo review')
    await page.getByRole('button', { name: /recovery draft/i }).click()
    await recovery.getByRole('button', { name: 'Original Synix question', exact: false }).click()
    await recovery.getByRole('button', { name: 'Check original Synix question', exact: true }).click()
    await expect(pageProposal.getByRole('status')).toHaveText('Created')
    const quest = proposals.getByRole('region', { name: 'Quest proposal', exact: true })
    await quest.getByRole('button', { name: 'Review Quest', exact: true }).click()
    await confirm.getByRole('button', { name: 'Create this item', exact: true }).click()
    await expect(quest.getByRole('status')).toHaveText('Created')
    const event = proposals.getByRole('region', { name: 'Calendar event proposal', exact: true })
    await event.getByRole('button', { name: 'Review dismissal', exact: true }).click()
    await page.getByRole('dialog', { name: 'Dismiss this proposal?', exact: true })
      .getByRole('button', { name: 'Dismiss this item', exact: true }).click()
    await expect(event.getByRole('status')).toHaveText('Dismissed')
    const api = page.context().request
    const session = await api.get('/api/v1/auth/web/session')
    expect(session.ok()).toBe(true)
    const { csrf_token: csrf } = await session.json() as { csrf_token: string }
    const headers = { origin: new URL(page.url()).origin, 'x-csrf-token': csrf }
    const inbox = await api.get('/api/v1/captures/inbox')
    expect(inbox.ok()).toBe(true)
    const [source] = await inbox.json() as { id: string; title: string; hlc_timestamp: string }[]
    expect(source.title).toBe(title)
    const collection = crypto.randomUUID(), record = crypto.randomUUID()
    const collectionName = 'Bench references', recordTitle = 'Filed detector observation'
    const collectionPath = `${vault}/databank/collections/${collection}`
    expect((await api.put(collectionPath, { headers, data: {
      operation_id: crypto.randomUUID(), name: collectionName,
    } })).ok()).toBe(true)
    expect((await api.put(`${collectionPath}/records/${record}/from-capture`, { headers, data: {
      operation_id: crypto.randomUUID(), capture_id: source.id, expected_capture_revision: source.hlc_timestamp,
      expected_schema_revision: 1, title: recordTitle, disposition: 'keep',
    } })).ok()).toBe(true)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
    await page.screenshot({ path: info.outputPath('smart-memo-recovery-390x844.png') })
    const audit = await new AxeBuilder({ page }).include('.smart-memo-review').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()
    expect(audit.violations).toEqual([])
    await proposals.getByRole('button', { name: 'Archive original', exact: true }).click()
    await page.getByRole('dialog', { name: 'Archive the original Capture?', exact: true })
      .getByRole('button', { name: 'Archive Capture', exact: true }).click()
    await expect(recovery.getByText('Changes saved.', { exact: true })).toBeVisible()
    const laptop = { width: 1280, height: 832 }
    await page.setViewportSize(laptop)
    await recovery.getByRole('button', { name: 'Close recovery', exact: true }).click()
    await nav.getByRole('button', { name: 'Databank', exact: true }).click()
    await page.getByRole('button', { name: collectionName, exact: true }).click()
    await page.getByRole('button', { name: recordTitle, exact: true }).click()
    await expect(page).toHaveURL(new RegExp('/page/' + record + '$'))
    const related = page.getByRole('button', { name: /^Related context/ })
    await expect(related).toBeVisible()
    if (await related.getAttribute('aria-expanded') !== 'true') await related.click()
    const provenance = page.getByRole('region', { name: 'Collection context' })
    await expect(provenance).toContainText('Archived Capture')
    await provenance.getByRole('button', { name: 'Open source Capture', exact: true }).press('Enter')
    await expect(page).toHaveURL(new RegExp('capture=' + source.id))
    const sourceDialog = page.getByRole('dialog', { name: 'Capture details', exact: true })
    await expect(sourceDialog).toContainText('Restore it from Archive to edit.')
    await expect(sourceDialog.getByRole('textbox', { name: 'Note', exact: true })).toHaveValue(body)
    await expect(sourceDialog.getByRole('textbox', { name: 'Title', exact: true })).toBeDisabled()
    await expect(sourceDialog.getByRole('button', { name: 'Save capture', exact: true })).toHaveCount(0)
    await expect(sourceDialog.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0)
    const backlink = sourceDialog.getByRole('button', { name: `Open ${recordTitle}`, exact: true })
    await backlink.scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath('filing-provenance-archived-1280x832.png') })
    await backlink.press('Enter')
    await expect(page).toHaveURL(new RegExp('/page/' + record + '$'))
    await nav.getByRole('button', { name: 'Capture', exact: true }).click()
    await page.getByRole('tab', { name: /^All/ }).click()
    await expect(page.getByRole('heading', { name: 'No captures yet', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Smart Memo', exact: true }).click()
    await memo.getByRole('button', { name: 'Open Smart Memo archive', exact: true }).click()
    await expect(memo.getByRole('region', { name: 'Smart Memo archive' })).toContainText(title)
    await memo.getByRole('button', { name: 'Review restore', exact: true }).click()
    await page.getByRole('dialog', { name: 'Restore the original Capture?', exact: true })
      .getByRole('button', { name: 'Restore Capture', exact: true }).click()
    await expect(memo.getByRole('status')).toContainText('The original Capture is back in the inbox.')
    await memo.getByRole('button', { name: 'Close Smart Memo', exact: true }).click()
    await expect(page.getByRole('button', { name: `Open ${title}`, exact: true })).toBeVisible()
  } finally {
    await page.unroute(firstDecision)
  }
  const list = async (path: string) => {
    const response = await page.request.get(path)
    expect(response.status()).toBe(200)
    return await response.json() as { id: string; title: string; body?: string }[]
  }
  expect((await list(vault + '/pages')).map(item => item.title).sort()).toEqual(['Filed detector observation', 'Reviewed bench Page'])
  expect((await list(vault + '/quests')).map(item => item.title)).toEqual(['Check the lens'])
  expect(await list(vault + '/calendar-events')).toEqual([])
  expect((await list('/api/v1/captures/inbox')).map(item => [item.title, item.body])).toEqual([[title, body]])
}
