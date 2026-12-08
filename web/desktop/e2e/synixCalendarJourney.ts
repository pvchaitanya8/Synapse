import { expect, type Page, type Response, type TestInfo } from '@playwright/test'
import { unlockBrowserDrafts } from './browserDraftProtection'

export async function synixCalendarJourney(page: Page, info: TestInfo, draftCode: string) {
  const vault = new URL(page.url()).pathname.split('/')[2]
  const session = await page.request.get('/api/v1/auth/web/session')
  expect(session.ok()).toBe(true)
  const { csrf_token: csrf } = await session.json() as { csrf_token: string }
  const headers = { origin: new URL(page.url()).origin, 'x-csrf-token': csrf }
  const eventPath = `/api/v1/vaults/${vault}/calendar-events`
  const eligible = 'Mirror calibration session'
  const excluded = 'Excluded maintenance session'
  const details = { start_time: '2030-05-04T12:00:00Z', end_time: '2030-05-04T13:00:00Z', timezone: 'UTC' }
  const event = await page.request.post(eventPath, { headers, data: { ...details, title: eligible } })
  expect(event.status()).toBe(201)
  const omitted = await page.request.post(eventPath, { headers, data: { ...details, title: excluded } })
  expect(omitted.status()).toBe(201)
  const { id } = await omitted.json() as { id: string }
  const excludedEvent = await page.request.patch(`/api/v1/calendar-events/${id}`, { headers, data: { exclude_from_ai: true } })
  expect(excludedEvent.status()).toBe(200)

  const navigation = page.getByRole('complementary', { name: 'Workspace navigation', exact: true })
  await navigation.getByRole('button', { name: 'Calendar', exact: true }).click()
  const timezone = page.getByRole('combobox', { name: 'Display timezone', exact: true })
  await timezone.fill('UTC')
  await timezone.press('Enter')
  await navigation.getByRole('button', { name: 'Synix', exact: true }).click()
  await page.getByRole('button', { name: 'Research access', exact: true }).click()
  const access = page.getByRole('region', { name: 'Research access', exact: true })
  const preview = access.getByRole('region', { name: 'Calendar context preview', exact: true })
  await expect(preview).toHaveCount(0)
  await access.getByRole('button', { name: 'Allow Calendar context', exact: true }).click()
  const grant = page.getByRole('dialog', { name: 'Grant source access', exact: true })
  await grant.getByRole('button', { name: 'Grant source access', exact: true }).click()
  await expect(access.getByRole('button', { name: 'Revoke Calendar context', exact: true })).toBeVisible()
  await expect(preview).toHaveCount(0)
  await access.getByRole('button', { name: 'Review simulation', exact: true }).click()
  const consent = page.getByRole('dialog', { name: 'Approve simulation', exact: true })
  await consent.getByRole('button', { name: 'Approve simulation', exact: true }).click()

  const date = preview.getByRole('textbox', { name: 'Calendar preview date', exact: true })
  const check = preview.getByRole('button', { name: 'Preview eligible events', exact: true })
  const list = preview.getByRole('list', { name: 'Eligible Calendar events', exact: true })
  await date.fill('2030-02-30')
  await expect(check).toBeDisabled()
  await date.fill('2030-05-04')
  await check.press('Enter')
  await expect(list.getByRole('listitem')).toHaveCount(1)
  await expect(list).toContainText(eligible)
  await expect(preview.getByText(excluded, { exact: true })).toHaveCount(0)
  await expect(access).toContainText('0 of 10 requests used')
  await page.screenshot({ path: info.outputPath('synix-eligible-calendar-1280x832.png') })

  const blocks = () => page.request.get(`/api/v1/vaults/${vault}/time-blocks`)
  await page.getByRole('textbox', { name: 'Scheduling question', exact: true }).fill('Suggest a calibration follow-up.')
  const proposals = access.getByRole('region', { name: 'Schedule proposals', exact: true })
  const inspection = proposals.getByRole('region', { name: 'Draft inspection', exact: true })
  const alternative = proposals.getByRole('region', { name: 'Draft follow-up', exact: true })
  const statuses: { stage: 'dispatch' | 'verification'; status: number }[] = []
  const auditResponse = (response: Response) => {
    if (response.request().method() !== 'POST') return
    const path = new URL(response.url()).pathname
    if (path.endsWith('/synix/connected-turns')) statuses.push({ stage: 'dispatch', status: response.status() })
    else if (/\/synix\/connected-turns\/[^/]+\/recover$/.test(path)) {
      statuses.push({ stage: 'verification', status: response.status() })
    }
  }
  page.on('response', auditResponse)
  try {
    await access.getByRole('button', { name: 'Ask Synix · Simulation', exact: true }).click()
    await expect(proposals).toBeVisible()
    expect(statuses).toContainEqual({ stage: 'dispatch', status: 200 })
    expect(statuses).toContainEqual({ stage: 'verification', status: 200 })
  } catch (error) {
    const browser = await page.evaluate(() => ({
      visibility: document.visibilityState,
      pending: Object.keys(localStorage).filter(key => key.startsWith('synapse-browser-entity-change:pending:')
        || key.startsWith('synapse-synix-authority:pending:')).length,
    }))
    throw new Error('Schedule publication stages: ' + JSON.stringify({ statuses, browser }), { cause: error })
  } finally {
    page.off('response', auditResponse)
  }
  await expect(access).toContainText('1 of 10 requests used')
  await expect(access.getByRole('list', { name: 'Calendar evidence cited by Synix' })).toContainText(eligible)
  if (process.env.SYNAPSE_E2E_EVALUATOR_MCP === '1') {
    await access.getByText('Execution details', { exact: true }).click()
    await expect(access.getByText('read_eligible_calendar', { exact: true })).toBeVisible()
    await expect(access).toContainText('read 1 eligible Calendar occurrence')
    await page.screenshot({ path: info.outputPath('synix-calendar-mcp-1280x832.png') })
  }
  expect(await (await blocks()).json()).toEqual([])
  await inspection.getByRole('textbox', { name: 'Time-block title' }).fill('Reviewed optics inspection')
  await inspection.getByRole('textbox', { name: 'Proposed start time' }).fill('14:10')
  await inspection.getByRole('button', { name: 'Review time block' }).click()
  const approve = page.getByRole('dialog', { name: 'Approve this time block', exact: true })
  await expect(approve).toContainText('Reviewed optics inspection')
  await expect(approve).toContainText('14:10:00')
  await page.screenshot({ path: info.outputPath('synix-reviewed-schedule-1280x832.png') })
  let writes = 0
  const decisionRoute = '**/synix/connected-turns/*/schedule-proposals/1/decision'
  await page.route(decisionRoute, async route => {
    writes++
    if (writes > 1) return route.continue()
    const response = await route.fetch()
    expect(response.status()).toBe(200)
    await route.abort('failed')
  })
  await approve.getByRole('button', { name: 'Create time block', exact: true }).click()
  await expect(inspection.getByRole('alert')).toBeVisible()
  await inspection.getByRole('button', { name: 'Check schedule decision', exact: true }).click()
  await expect(inspection.getByRole('status')).toHaveText('Time block saved to Chrono.')
  expect(writes).toBe(1)
  await page.unroute(decisionRoute)
  expect(await (await blocks()).json()).toEqual([expect.objectContaining({
    title: 'Reviewed optics inspection', start_time: '2030-05-04T14:10:00Z', end_time: '2030-05-04T14:30:00Z',
  })])
  await alternative.getByRole('button', { name: 'Review dismissal', exact: true }).click()
  const dismiss = page.getByRole('dialog', { name: 'Dismiss this schedule proposal', exact: true })
  await dismiss.getByRole('button', { name: 'Dismiss proposal', exact: true }).click()
  await expect(alternative.getByRole('status')).toHaveText('Proposal dismissed.')
  expect(await (await blocks()).json()).toHaveLength(1)

  await date.fill('2030-05-05')
  await expect(list).toHaveCount(0)
  await date.fill('2030-05-04')
  await expect(list).toHaveCount(0)
  await expect(check).toBeEnabled()

  const endpoint = '**/synix/calendar-preview'
  const peer = await page.context().newPage()
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  let respond: (status: number) => void = () => {}
  const received = new Promise<number>(resolve => { respond = resolve })
  let settle = () => {}
  const delivered = new Promise<void>(resolve => { settle = resolve })
  try {
    await peer.goto('/workspace/' + vault + '/synix')
    await unlockBrowserDrafts(peer, draftCode)
    await peer.getByRole('button', { name: 'Research access', exact: true }).click()
    const peerScope = peer.getByRole('region', { name: 'Research access', exact: true })
    const revokeButton = peerScope.getByRole('button', { name: 'Revoke Calendar context', exact: true })
    await expect(revokeButton).toBeVisible()
    await page.bringToFront()
    await page.route(endpoint, async route => {
      const response = await route.fetch()
      respond(response.status())
      await held
      try { await route.fulfill({ response }).catch(() => undefined) } finally { settle() }
    }, { times: 1 })
    await check.click()
    expect(await received).toBe(200)
    await revokeButton.click()
    const revoke = peer.getByRole('dialog', { name: 'Revoke source access', exact: true })
    await revoke.getByRole('button', { name: 'Revoke source access', exact: true }).click()
    await expect(peerScope.getByRole('button', { name: 'Allow Calendar context', exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.visibilityState)).toBe('visible')
    release()
    await delivered
    await expect(list).toHaveCount(0)
    await expect(access.getByText(eligible, { exact: true })).toHaveCount(0)
    await expect(proposals).toHaveCount(0)
    await check.click()
    await expect(preview.getByRole('alert')).toHaveText('Calendar context could not be verified.')
  } finally {
    release()
    await page.unroute(endpoint)
    await peer.close()
  }
  await navigation.getByRole('button', { name: 'Home', exact: true }).click()
  const reading = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Synix actions', exact: true }) })
  await expect(reading.getByText('1', { exact: true })).toBeVisible()
  await expect(reading).toContainText('Reviewed Quests and time blocks saved today')
}
