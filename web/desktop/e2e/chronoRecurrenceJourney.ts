import { createHash } from 'node:crypto'
import { expect, type Page, type TestInfo } from '@playwright/test'
import { unlockBrowserDrafts } from './browserDraftProtection'

type EventRow = {
  id: string; title: string; start_time: string; end_time: string; recurrence_rule: string | null; external_id: string | null; hlc_timestamp: string
}
type Occurrence = { start_time: string; event_id: string }

export async function chronoRecurrenceJourney(page: Page, info: TestInfo, draftCode: string) {
  page.setDefaultTimeout(12_000)
  const vault = new URL(page.url()).pathname.split('/')[2]
  const api = page.context().request
  const session = await api.get('/api/v1/auth/web/session')
  expect(session.ok()).toBe(true)
  const { csrf_token: csrf } = await session.json() as { csrf_token: string }
  const headers = { origin: new URL(page.url()).origin, 'x-csrf-token': csrf }
  const base = new Date()
  base.setUTCHours(0, 0, 0, 0)
  const date = (delta: number) => new Date(base.getTime() + delta * 86_400_000).toISOString().slice(0, 10)
  const start = (day: number, time: string) => `${date(day)}T${time}:00Z`
  const eventsUrl = `/api/v1/vaults/${vault}/calendar-events`
  const title = 'Calibration cadence'
  const created = await api.post(eventsUrl, { headers, data: {
    title, start_time: start(0, '09:15'), end_time: start(0, '09:45'), recurrence_rule: 'FREQ=DAILY;COUNT=6', timezone: 'UTC',
  } })
  expect(created.status()).toBe(201)
  const root = await created.json() as EventRow
  const events = async () => {
    const result = await api.get(eventsUrl)
    expect(result.ok()).toBe(true)
    return await result.json() as EventRow[]
  }
  const occurrences = async (id: string) => {
    const result = await api.get(`/api/v1/calendar-events/${id}/occurrences`, { params: {
      start: start(0, '00:00'), end: start(7, '00:00'),
    } })
    expect(result.ok()).toBe(true)
    return await result.json() as Occurrence[]
  }

  const sidebar = page.getByRole('complementary', { name: 'Workspace navigation', exact: true })
  await sidebar.getByRole('button', { name: 'Calendar', exact: true }).click()
  const zone = page.getByRole('combobox', { name: 'Display timezone', exact: true })
  await zone.fill('UTC')
  await zone.press('Enter')
  await page.getByRole('tab', { name: 'Day', exact: true }).click()
  await page.getByRole('button', { name: 'Today', exact: true }).click()
  const grid = page.locator('.calendar-grid-shell')
  const details = page.getByRole('complementary', { name: 'Event details', exact: true })
  const scope = details.getByRole('combobox', { name: 'Recurrence edit scope', exact: true })
  const preview = page.getByRole('dialog', { name: 'Review recurring event change', exact: true })
  const reviewFields = async (starts: string, ends: string, scopeLabel: string) => {
    await details.getByRole('textbox', { name: 'Event starts time', exact: true }).fill(starts)
    await details.getByRole('textbox', { name: 'Event ends time', exact: true }).fill(ends)
    await details.getByRole('button', { name: 'Save schedule', exact: true }).click()
    await expect(preview).toBeVisible()
    await expect(preview).toContainText(scopeLabel)
    await expect(preview).toContainText('Original occurrence')
    await expect(preview).toContainText(starts)
  }
  await grid.getByText(title, { exact: true }).click()
  await reviewFields('10:15', '10:45', 'This event')
  expect(await events()).toHaveLength(1)
  await preview.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(await events()).toHaveLength(1)
  await details.getByRole('button', { name: 'Save schedule', exact: true }).press('Enter')
  await preview.getByRole('button', { name: 'Apply reviewed change', exact: true }).click()
  await expect(preview).toBeHidden()
  const firstOverride = (await events()).find(event => event.external_id?.startsWith(`recurrence-exception:${root.id}:`))
  if (!firstOverride) throw new Error('The moved occurrence lost its original slot.')
  expect(new Date(firstOverride.start_time).toISOString()).toBe(new Date(start(0, '10:15')).toISOString())
  const slot = firstOverride.external_id?.split(':').slice(2).join(':')
  expect(new Date(slot ?? '').toISOString()).toBe(new Date(start(0, '09:15')).toISOString())
  await details.getByRole('button', { name: 'Close event details', exact: true }).click()

  await page.getByRole('button', { name: 'Next period', exact: true }).click()
  await page.getByRole('button', { name: 'Next period', exact: true }).click()
  await grid.getByText(title, { exact: true }).click()
  await details.getByRole('button', { name: 'Delete event', exact: true }).click()
  const cancelOccurrence = page.getByRole('dialog', { name: /Delete "Calibration cadence"/ })
  await expect(cancelOccurrence).toContainText('Only the selected occurrence will be removed.')
  const deletionReceipt = page.waitForResponse(response => response.url().includes('/reviewed-recurrence') && response.ok())
  await cancelOccurrence.getByRole('button', { name: 'Delete', exact: true }).click()
  const deletion = await deletionReceipt
  expect(deletion.request().postDataJSON()).toMatchObject({ delete: true, changes: { recurrence_edit_mode: 'this' } })
  await expect(cancelOccurrence).toBeHidden()
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await sidebar.getByRole('button', { name: 'Calendar', exact: true }).click()
  await page.getByRole('tab', { name: 'Day', exact: true }).click()
  await page.getByRole('button', { name: 'Today', exact: true }).click()
  await page.getByRole('button', { name: 'Next period', exact: true }).click()
  await grid.getByText(title, { exact: true }).click()
  await scope.click()
  await page.getByRole('option', { name: 'This and future events', exact: true }).click()
  await reviewFields('11:15', '11:45', 'This and future events')
  await page.screenshot({ path: info.outputPath('chrono-following-scope-review-1280x832.png') })
  const editEndpoint = '**/calendar-events/*/reviewed-recurrence'
  const sent: string[] = []
  await page.route(editEndpoint, async route => {
    sent.push(route.request().postData() ?? '')
    const response = await route.fetch()
    expect(response.status(), await response.text()).toBe(200)
    await route.abort('failed')
  }, { times: 1 })
  await preview.getByRole('button', { name: 'Apply reviewed change', exact: true }).click()
  await expect(preview).toBeHidden()
  expect(sent).toHaveLength(1)
  await page.reload()
  await unlockBrowserDrafts(page, draftCode)
  await page.getByRole('button', { name: /recovery draft/i }).click()
  const recovery = page.getByRole('dialog', { name: 'Recovery drafts', exact: true })
  await recovery.getByRole('button', { name: /Original recurring schedule change/ }).click()
  await expect(recovery.getByRole('button', { name: 'Discard local copy', exact: true })).toHaveCount(0)
  const verifying = page.waitForResponse(response => response.url().endsWith('/reviewed-recurrence/receipt'))
  await recovery.getByRole('button', { name: 'Check recurring change', exact: true }).click()
  const verified = await verifying
  expect(verified.status(), await verified.text()).toBe(200)
  expect(verified.request().postData()).toBe(sent[0])
  await expect(recovery.getByText('Changes saved.', { exact: true })).toBeVisible()
  await recovery.getByRole('button', { name: 'Close recovery', exact: true }).click()
  const afterSplit = await events()
  const split = afterSplit.find(event => event.external_id?.startsWith(`recurrence-split:${root.id}:`))
  if (!split) throw new Error('The reviewed following series is missing.')
  expect(afterSplit.some(event => event.id === firstOverride?.id)).toBe(true)
  expect(new Date(split.start_time).toISOString()).toBe(new Date(start(1, '11:15')).toISOString())
  const afterSplitDates = (await occurrences(split.id)).map(event => new Date(event.start_time).toISOString())
  expect(afterSplitDates).toEqual([1, 3, 4, 5].map(day => new Date(start(day, '11:15')).toISOString()))

  await page.getByRole('tab', { name: 'Day', exact: true }).click()
  await page.getByRole('button', { name: 'Today', exact: true }).click()
  await page.getByRole('button', { name: 'Next period', exact: true }).click()
  await grid.getByText(title, { exact: true }).click()
  await scope.click()
  await page.getByRole('option', { name: 'All events', exact: true }).click()
  await reviewFields('11:30', '12:00', 'All events')
  await preview.getByRole('button', { name: 'Apply reviewed change', exact: true }).click()
  await expect(preview).toBeHidden()
  const movedDates = [1, 3, 4, 5].map(day => new Date(start(day, '11:30')).toISOString())
  expect((await occurrences(split.id)).map(event => new Date(event.start_time).toISOString())).toEqual(movedDates)
  await details.getByRole('button', { name: 'Delete event', exact: true }).click()
  const deleteReview = page.getByRole('dialog', { name: /Delete "Calibration cadence"/ })
  await deleteReview.getByRole('combobox', { name: 'Delete recurrence scope', exact: true }).click()
  await page.getByRole('option', { name: 'All events', exact: true }).click()
  await expect(deleteReview).toContainText('The entire recurring series')
  await deleteReview.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(deleteReview).toBeHidden()
  expect((await events()).some(event => event.id === split.id)).toBe(false)
  await sidebar.getByRole('button', { name: 'Trash', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/workspace/${vault}/trash$`))
  await page.getByRole('button', { name: 'Review restore', exact: true }).click()
  const restore = page.getByRole('dialog', { name: 'Review series restore', exact: true })
  await expect(restore.getByText('Cancelled before series deletion', { exact: true })).toBeVisible()
  await expect(restore.getByText('Keep cancelled', { exact: true })).toBeVisible()
  await page.screenshot({ path: info.outputPath('chrono-reviewed-series-restore-1280x832.png') })
  await restore.getByRole('button', { name: 'Restore reviewed series', exact: true }).click()
  await expect(restore).toBeHidden()
  const resumed = await occurrences(split.id)
  expect(resumed.map(event => new Date(event.start_time).toISOString())).toEqual(movedDates)

  await sidebar.getByRole('button', { name: 'Calendar', exact: true }).click()
  await page.getByRole('tab', { name: 'Day', exact: true }).click()
  await page.getByRole('button', { name: 'Today', exact: true }).click()
  const movedOccurrence = grid.locator('.calendar-timed-event').filter({ hasText: title })
  const startSlot = grid.locator('.calendar-timeslot[data-time="10:00:00"]')
  const laterSlot = grid.locator('.calendar-timeslot[data-time="10:30:00"]')
  const spatialReview = page.getByRole('dialog', { name: 'Update recurring event', exact: true })
  const startLane = await startSlot.boundingBox(), endLane = await laterSlot.boundingBox()
  if (!startLane || !endLane) throw new Error('The selected time grid lanes are unavailable.')
  const changeByHalfHour = async (resize: boolean) => {
    const target = resize ? movedOccurrence.locator('.calendar-event-resize-end') : movedOccurrence
    if (resize) {
      await expect(movedOccurrence).toBeVisible()
      try { await expect(target).toBeVisible({ timeout: 4_000 }) }
      catch (failure) {
        await info.attach('calendar-resize-geometry', { contentType: 'application/json', body: JSON.stringify(
          await movedOccurrence.evaluateAll(events => events.map(event => ({
            eventClasses: event.className,
            children: Array.from(event.children).map(child => ({
              classes: child.className, display: getComputedStyle(child).display, position: getComputedStyle(child).position,
              visibility: getComputedStyle(child).visibility, height: child.getBoundingClientRect().height,
              width: child.getBoundingClientRect().width,
            })),
          }))),
        ) })
        throw failure
      }
    }
    await target.scrollIntoViewIfNeeded()
    const box = await target.boundingBox()
    if (!box) throw new Error('The selected occurrence handle is unavailable.')
    const x = box.x + box.width / 2, y = box.y + Math.min(box.height / 2, 12)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y + endLane.y - startLane.y, { steps: 10 })
    await page.mouse.up()
    await expect(spatialReview).toBeVisible()
    await expect(spatialReview).toContainText(date(0) + ' 09:15')
    await expect(spatialReview.getByRole('button', { name: /This and future|All events/ })).toHaveCount(0)
  }
  await changeByHalfHour(false)
  await expect(spatialReview.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused()
  await spatialReview.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect((await events()).find(event => event.id === firstOverride.id)?.start_time).toBe(firstOverride.start_time)
  await changeByHalfHour(false)
  await expect(spatialReview).toContainText(date(0) + ' 10:45')
  await spatialReview.getByRole('button', { name: /^This event/ }).click()
  await expect(spatialReview).toBeHidden()
  const displaced = (await events()).find(event => event.id === firstOverride.id)
  expect(new Date(displaced?.start_time ?? '').toISOString()).toBe(new Date(start(0, '10:45')).toISOString())
  expect(displaced?.external_id).toBe(firstOverride.external_id)
  await changeByHalfHour(true)
  await expect(spatialReview).toContainText(date(0) + ' 11:45')
  await spatialReview.getByRole('button', { name: /^This event/ }).click()
  await expect(spatialReview).toBeHidden()
  const resized = (await events()).find(event => event.id === firstOverride.id)
  expect(new Date(resized?.end_time ?? '').toISOString()).toBe(new Date(start(0, '11:45')).toISOString())
  expect(resized?.external_id).toBe(firstOverride.external_id)
  await grid.getByText(title, { exact: true }).click()
  await reviewFields('10:30', '11:00', 'This event')
  const intervening = await api.post(`${eventsUrl}/${firstOverride.id}/reviewed-recurrence`, {
    headers, data: { operation_id: crypto.randomUUID(), expected_revision: resized?.hlc_timestamp,
      expected_exception_digest: createHash('sha256').update('[]').digest('hex'),
      changes: { recurrence_edit_mode: 'this', occurrence_start: slot, title: 'Current alignment notes' } },
  })
  expect(intervening.status()).toBe(200)
  const checked = page.waitForResponse(response => response.url().endsWith('/reviewed-recurrence'))
  await preview.getByRole('button', { name: 'Apply reviewed change', exact: true }).click()
  expect((await checked).status()).toBe(409)
  const preserved = (await events()).find(event => event.id === firstOverride.id)
  expect(preserved?.title).toBe('Current alignment notes')
  expect(new Date(preserved?.start_time ?? '').toISOString()).toBe(new Date(start(0, '10:45')).toISOString())
  await details.getByRole('button', { name: 'Close event details', exact: true }).click()
  const editorClose = page.getByRole('dialog', { name: 'Discard schedule changes?', exact: true })
  await expect(editorClose).toBeVisible()
  await editorClose.getByRole('button', { name: 'Discard changes', exact: true }).click()
  await expect(editorClose).toBeHidden()
  await page.getByRole('button', { name: /recovery draft/i }).click()
  await recovery.getByRole('button', { name: /Original recurring schedule change/ }).click()
  const discardCopy = recovery.getByRole('button', { name: 'Discard local copy', exact: true })
  await expect(discardCopy).toHaveCount(0)
  await recovery.getByRole('button', { name: 'Check recurring change', exact: true }).click()
  await expect(recovery.getByRole('status')).toContainText('No saved receipt was found')
  await expect(discardCopy).toHaveCount(0)
  await recovery.getByRole('button', { name: 'Retire original recurring change', exact: true }).click()
  const retirement = page.getByRole('dialog', { name: 'Retire this recurring change?', exact: true })
  await retirement.getByRole('button', { name: 'Retire change', exact: true }).click()
  await expect(recovery.getByRole('status')).toContainText('The original change is retired.')
  await discardCopy.click()
  await page.getByRole('dialog', { name: 'Discard recovery draft?', exact: true })
    .getByRole('button', { name: 'Discard draft', exact: true }).click()
  await expect(recovery.getByText('Draft discarded.', { exact: true })).toBeVisible()
  expect((await events()).find(event => event.id === firstOverride.id)).toEqual(preserved)

  const civilTitle = 'Calibration all day in Kolkata'
  const wholeDay = await api.post(eventsUrl, { headers, data: {
    title: civilTitle, start_time: date(0), end_time: date(1), is_all_day: true,
    recurrence_rule: 'FREQ=DAILY;COUNT=2', timezone: 'Asia/Kolkata',
  } })
  expect(wholeDay.status()).toBe(201)
  const civilRoot = await wholeDay.json() as EventRow
  await page.reload()
  await unlockBrowserDrafts(page, draftCode)
  await sidebar.getByRole('button', { name: 'Calendar', exact: true }).click()
  await zone.fill('UTC')
  await zone.press('Enter')
  await page.getByRole('tab', { name: 'Day', exact: true }).click()
  await page.getByRole('button', { name: 'Today', exact: true }).click()
  await expect(grid.getByText(civilTitle, { exact: true })).toBeVisible()
  const sectograph = page.getByRole('region', { name: 'Sectograph schedule details', exact: true })
  if (!await sectograph.isVisible()) await page.getByRole('button', { name: 'Sectograph', exact: true }).click()
  const civilRow = sectograph.getByRole('button', { name: new RegExp(`${civilTitle}.*${date(0)}`) })
  await civilRow.press('Enter')
  await expect(details.getByRole('textbox', { name: 'Event title', exact: true })).toHaveValue(civilTitle)
  await details.getByRole('button', { name: 'Close event details', exact: true }).click()
  await page.getByRole('button', { name: 'Previous period', exact: true }).click()
  await expect(grid.getByText(civilTitle, { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Today', exact: true }).click()
  await page.getByRole('tab', { name: 'Month', exact: true }).click()
  const dayCell = (offset: number) => grid.locator(`[role="gridcell"][data-date="${date(offset)}"]`)
  const firstDay = grid.getByText(civilTitle, { exact: true }).first()
  await firstDay.scrollIntoViewIfNeeded()
  const firstBox = await firstDay.boundingBox(), sourceDay = await dayCell(0).boundingBox(), targetDay = await dayCell(2).boundingBox()
  if (!firstBox || !sourceDay || !targetDay) throw new Error('The all-day series or its target date is unavailable.')
  const x = firstBox.x + Math.min(firstBox.width / 2, 12), y = firstBox.y + firstBox.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + targetDay.x - sourceDay.x, y + targetDay.y - sourceDay.y, { steps: 12 })
  await page.mouse.up()
  await expect(spatialReview).toBeVisible()
  await expect(spatialReview).toContainText(date(0))
  await expect(spatialReview).toContainText(date(2))
  await expect(spatialReview).toContainText(date(3))
  await expect(spatialReview).toContainText('Asia/Kolkata')
  const civilSaved = page.waitForResponse(response => response.url().endsWith('/reviewed-recurrence') && response.ok())
  await spatialReview.getByRole('button', { name: /^This event/ }).click()
  const civilReceipt = await civilSaved
  expect(civilReceipt.request().postDataJSON()).toMatchObject({
    changes: { start_time: date(2), end_time: date(3), timezone: 'Asia/Kolkata', recurrence_edit_mode: 'this' },
  })
  await expect(spatialReview).toBeHidden()
  const civilOverride = (await events()).find(event => event.external_id?.startsWith(`recurrence-exception:${civilRoot.id}:`))
  expect(new Date(civilOverride?.start_time ?? '').toISOString()).toBe(new Date(start(1, '18:30')).toISOString())
  expect(new Date(civilOverride?.end_time ?? '').toISOString()).toBe(new Date(start(2, '18:30')).toISOString())
}
