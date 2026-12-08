import { expect, type Page, type TestInfo } from '@playwright/test'
import { unlockBrowserDrafts } from './browserDraftProtection'

/** The same Capture-filed Page anchors the Quest, Chrono, Graph and Synix flow. */
export async function connectedRecordJourney(page: Page, info: TestInfo, collectionUrl: string, draftCode: string) {
  const source = 'Reviewed bench note'
  const verifiedReference = 'Reference peak'
  const questTitle = 'Retest the filed bench observation'
  const approvedTitle = 'Review the filed bench observation'
  await page.setViewportSize({ width: 1280, height: 832 })
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await page.goto(collectionUrl)
  await unlockBrowserDrafts(page, draftCode)
  const filed = page.getByRole('row', { name: new RegExp(source) })
  await expect(filed).toHaveCount(1)
  await filed.getByRole('button', { name: 'Open linked item 1', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Page title', exact: true })).toHaveValue(verifiedReference)
  const referenceId = new URL(page.url()).pathname.split('/').at(-1)
  await page.goBack()
  await filed.getByRole('button', { name: source, exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Page title' })).toHaveValue(source)
  const recordUrl = page.url()
  const recordId = new URL(recordUrl).pathname.split('/').at(-1)
  const vault = new URL(collectionUrl).pathname.split('/')[2]
  const navigation = page.getByRole('complementary', { name: 'Workspace navigation', exact: true })
  const api = page.context().request
  const questPath = '/api/v1/vaults/' + vault + '/quests'
  const questList = async () => {
    const response = await api.get(questPath)
    expect(response.status()).toBe(200)
    return await response.json() as { id: string; title: string; due_date: string | null }[]
  }

  await page.getByRole('button', { name: '+ Add Block', exact: true }).click()
  const text = page.getByRole('textbox', { name: 'Page block: Text', exact: true }).last()
  await text.click()
  await page.keyboard.insertText('/[]')
  const draft = page.getByRole('dialog', { name: 'Private Quest preview', exact: true })
  await draft.getByLabel('Quest title', { exact: true }).fill(questTitle)
  const timeZone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)
  const civilDay = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone,
  }).format(new Date())
  await draft.getByLabel('Deadline date', { exact: true }).fill(civilDay)
  await draft.getByLabel('Deadline time', { exact: true }).fill('12:30')
  await draft.getByRole('button', { name: 'Review Quest', exact: true }).click()
  await draft.getByRole('button', { name: 'Create reviewed Quest', exact: true }).click()
  await expect(draft).toBeHidden()
  const created = (await questList()).filter(row => row.title === questTitle)
  expect(created).toHaveLength(1)
  expect(created[0].due_date).toBeTruthy()

  await navigation.getByRole('button', { name: 'Calendar', exact: true }).click()
  const zone = page.getByRole('combobox', { name: 'Display timezone', exact: true })
  await zone.fill(timeZone)
  await zone.press('Enter')
  await page.getByRole('tab', { name: 'Day', exact: true }).click()
  await page.getByRole('button', { name: 'Today', exact: true }).click()
  const deadline = page.getByRole('button', { name: `Open ${questTitle}, Quest deadline`, exact: true })
  await expect(deadline).toBeVisible()
  await deadline.click()
  await expect(page.getByRole('textbox', { name: 'Quest title', exact: true })).toHaveValue(questTitle)
  await page.getByRole('button', { name: `Open ${source}`, exact: true }).click()
  await expect(page).toHaveURL(recordUrl)

  await navigation.getByRole('button', { name: 'Canvas', exact: true }).click()
  await page.getByRole('button', { name: 'New canvas', exact: true }).click()
  const canvas = page.getByRole('application', { name: /^Canvas editor/ })
  await page.getByRole('button', { name: 'Link page', exact: true }).click()
  await page.getByRole('menuitem', { name: source, exact: true }).click()
  await canvas.getByRole('button', { name: 'Open linked Page', exact: true }).click()
  await expect(page).toHaveURL(recordUrl)
  await navigation.getByRole('button', { name: 'Knowledge graph', exact: true }).click()
  const graph = page.getByRole('region', { name: 'Knowledge graph workspace' })
  await graph.getByRole('button', { name: 'List', exact: true }).click()
  await graph.getByLabel('Knowledge graph entities').getByRole('button', { name: new RegExp(source) }).click()
  const relationship = graph.getByRole('complementary', { name: 'Selected entity details' })
  await expect(relationship.getByText('Canvas reference / incoming', { exact: true })).toBeVisible()
  await page.screenshot({ path: info.outputPath('evaluator-filed-record-graph-1280x832.png') })

  await navigation.getByRole('button', { name: 'Home', exact: true }).click()
  const dashboard = page.getByRole('region', { name: 'Productivity instruments', exact: true })
  const confirmedReading = dashboard.getByRole('listitem').filter({
    has: page.getByRole('heading', { name: 'Synix actions', exact: true }),
  }).locator('strong')
  await expect(confirmedReading).toHaveText(/^\d+$/)
  const initialActions = Number(await confirmedReading.textContent())

  await navigation.getByRole('button', { name: 'Synix', exact: true }).click()
  await page.getByRole('button', { name: 'Research access', exact: true }).click()
  const access = page.getByRole('region', { name: 'Research access', exact: true })
  await access.getByRole('button', { name: 'Allow Collection records', exact: true }).click()
  await page.getByRole('dialog', { name: 'Grant source access', exact: true })
    .getByRole('button', { name: 'Grant source access', exact: true }).click()
  await access.getByRole('button', { name: 'Revoke consent', exact: true }).click()
  await page.getByRole('dialog', { name: 'Revoke provider consent', exact: true })
    .getByRole('button', { name: 'Revoke provider consent', exact: true }).click()
  await access.getByRole('button', { name: 'Review simulation', exact: true }).click()
  await page.getByRole('dialog', { name: 'Approve simulation', exact: true })
    .getByRole('button', { name: 'Approve simulation', exact: true }).click()
  const question = access.getByRole('region', { name: 'Ask from authorized sources', exact: true })
  await question.getByRole('combobox', { name: 'Synix request', exact: true }).click()
  await page.getByRole('option', { name: 'Suggest Quests', exact: true }).click()
  // The filed original has unknown AI lineage. Use the explicitly related,
  // blank-authored record and verify the provider request names only that source.
  const search = question.getByRole('searchbox')
  await search.fill(source)
  await expect(question.getByText('No current matching sources.', { exact: true })).toBeVisible()
  await expect(question.getByRole('checkbox', { name: source, exact: true })).toHaveCount(0)
  await search.fill(verifiedReference)
  await question.getByRole('checkbox', { name: verifiedReference, exact: true }).check()
  await question.getByRole('textbox', { name: 'Research question', exact: true }).fill('Suggest a follow-up based on the selected calibration reference.')
  const sent = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/synix/connected-turns'))
  await question.getByRole('button', { name: 'Ask Synix · Simulation', exact: true }).click()
  expect((await sent).postDataJSON()).toMatchObject({ source_ids: [referenceId] })
  const proposals = question.getByRole('region', { name: 'Quest proposals', exact: true })
  if (process.env.SYNAPSE_E2E_EVALUATOR_MCP === '1') {
    await question.getByText('Execution details', { exact: true }).click()
    await expect(question.getByText(/read 1 authorized source over local MCP 2026-07-28 in \d+ ms/)).toBeVisible()
    await expect(question.getByText('Private Streamable HTTP transport', { exact: true })).toBeVisible()
    await expect(question.getByText('read_selected_sources', { exact: true })).toBeVisible()
  }
  const approved = proposals.getByRole('region', { name: 'Inspect reference', exact: true })
  const dismissed = proposals.getByRole('region', { name: 'Check alignment', exact: true })
  const due = new Date().toISOString().slice(0, 16)
  await approved.getByRole('textbox', { name: 'Quest title', exact: true }).fill(approvedTitle)
  await approved.getByLabel('Deadline (UTC)', { exact: true }).fill(due)
  const before = await questList()
  await approved.getByRole('button', { name: 'Review Quest', exact: true }).click()
  const review = page.getByRole('dialog', { name: 'Approve this Quest', exact: true })
  await expect(review).toContainText(verifiedReference)
  await expect(review).toContainText(approvedTitle)
  await expect(review).toContainText(due.replace('T', ' ') + ' UTC')
  await page.screenshot({ path: info.outputPath('evaluator-filed-record-synix-1280x832.png') })
  await review.getByRole('button', { name: 'Create Quest', exact: true }).click()
  await expect(approved.getByRole('status')).toHaveText('Quest created from this proposal.')
  await dismissed.getByRole('button', { name: 'Review dismissal', exact: true }).click()
  await page.getByRole('dialog', { name: 'Dismiss this proposal', exact: true })
    .getByRole('button', { name: 'Dismiss proposal', exact: true }).click()
  await expect(dismissed.getByRole('status')).toHaveText('Proposal dismissed.')
  const ids = new Set(before.map(row => row.id))
  const approvedQuests = (await questList()).filter(row => !ids.has(row.id))
  expect(approvedQuests.map(row => [row.title, row.due_date ? new Date(row.due_date).toISOString().slice(0, 16) : null]))
    .toEqual([[approvedTitle, due]])
  const checkDashboard = async () => {
    await navigation.getByRole('button', { name: 'Home', exact: true }).click()
    await expect(confirmedReading).toHaveText(String(initialActions + 1))
  }
  await checkDashboard()
  const instruments = dashboard.locator('li[data-reading]')
  await expect(instruments.getByRole('heading')).toHaveText([
    'Quests completed', 'Focus time', 'Active projects', 'Knowledge captured', 'Upcoming deadlines', 'Synix actions',
  ])
  await expect(dashboard.getByText('Loading…', { exact: true })).toHaveCount(0)
  for (const viewport of [{ width: 1280, height: 832 }, { width: 1100, height: 832 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport)
    const readings = await instruments.evaluateAll(items => items.map(item => {
      const { left, right, top, bottom } = item.getBoundingClientRect()
      return { label: item.getAttribute('data-reading'), left, right, top, bottom, overflow: item.scrollWidth > item.clientWidth + 1 }
    }))
    for (const [index, a] of readings.entries()) {
      expect(a.overflow, `${a.label} must fit at ${viewport.width}px`).toBe(false)
      for (const b of readings.slice(index + 1)) {
        expect(a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top,
          `${a.label} and ${b.label} must remain legible at ${viewport.width}px`).toBe(false)
      }
    }
    await page.screenshot({ path: info.outputPath(`evaluator-approved-quest-dashboard-${viewport.width}x${viewport.height}.png`) })
  }
  await page.setViewportSize({ width: 1280, height: 832 })
  await expect(navigation).toHaveCSS('background-color', 'rgb(13, 25, 49)')
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(navigation).toHaveCSS('background-color', 'rgb(237, 243, 254)')
  await page.screenshot({ path: info.outputPath('evaluator-workspace-light-1280x832.png') })
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(navigation).toHaveCSS('background-color', 'rgb(13, 25, 49)')

  await navigation.getByRole('button', { name: 'Calendar', exact: true }).click()
  await zone.fill(timeZone)
  await zone.press('Enter')
  await page.getByRole('tab', { name: 'Day', exact: true }).click()
  await page.getByRole('button', { name: 'Today', exact: true }).click()
  const approvedDeadline = page.getByRole('button', { name: 'Open ' + approvedTitle + ', Quest deadline', exact: true })
  await expect(approvedDeadline).toBeVisible()
  await approvedDeadline.click()
  const reopenedTitle = page.getByRole('textbox', { name: 'Quest title', exact: true })
  await expect(reopenedTitle).toHaveValue(approvedTitle)
  const approvedUrl = page.url()
  await page.screenshot({ path: info.outputPath('evaluator-approved-quest-reopened-1280x832.png') })

  await navigation.getByRole('button', { name: 'Lock', exact: true }).click()
  const locked = page.getByRole('heading', { name: 'Unlock Synapse', exact: true })
  await expect(locked).toBeVisible()
  await expect(reopenedTitle).toHaveCount(0)
  expect((await api.get(questPath)).ok()).toBe(false)
  await page.reload()
  await expect(locked).toBeVisible()
  await page.getByLabel('App Lock passphrase').fill('synthetic databank demonstration')
  await page.getByRole('button', { name: 'Unlock', exact: true }).click()
  await unlockBrowserDrafts(page, draftCode)
  await expect.poll(async () => (await questList()).filter(row => row.id === approvedQuests[0].id)).toEqual(approvedQuests)
  // Return through Chrono after unlocking to reopen the same canonical Quest.
  await navigation.getByRole('button', { name: 'Calendar', exact: true }).click()
  await page.getByRole('tab', { name: 'Day', exact: true }).click()
  await page.getByRole('button', { name: 'Today', exact: true }).click()
  await approvedDeadline.click()
  await expect(page).toHaveURL(approvedUrl)
  await expect(reopenedTitle).toHaveValue(approvedTitle)
  await checkDashboard()

  const persisted = await api.get(`/api/v1/pages/${recordId}`)
  expect(persisted.status()).toBe(200)
  expect(JSON.stringify(await persisted.json())).toContain('Edited after reviewing the original Capture')
}
