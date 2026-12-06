import { expect, type Page, type TestInfo } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
import { unlockBrowserDrafts } from './browserDraftProtection'

export async function chronoTimeBlockJourney(page: Page, info: TestInfo, collectionUrl: string, draftCode: string) {
  const vault = new URL(collectionUrl).pathname.split('/')[2]
  const current = `/workspace/${vault}/calendar`
  const endpoint = `/api/v1/vaults/${vault}/time-blocks`
  const api = page.context().request
  const title = 'Alignment hold'
  await page.goto(current)
  await unlockBrowserDrafts(page, draftCode)
  const zone = page.getByRole('combobox', { name: 'Display timezone', exact: true })
  await expect(zone).toBeVisible()
  await zone.fill('UTC')
  await zone.press('Enter')
  await page.getByRole('tab', { name: 'Day', exact: true }).click()
  await page.getByRole('button', { name: 'Today', exact: true }).click()

  const schedule = page.getByRole('region', { name: 'Calendar schedule', exact: true })
  const viewport = schedule.locator('[data-calendar-scroll]').filter({ visible: true }).first()
  const target = viewport.locator('[data-calendar-scroll-focus]').first()
  const extent = () => viewport.evaluate(element => element.scrollTop)
  await expect(target).toHaveAttribute('tabindex', '0')
  await target.focus()
  const start = await extent()
  await expect(target).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect.poll(extent).toBeGreaterThan(start)
  const axe = await new AxeBuilder({ page }).include('.calendar-grid-region')
    .withRules(['aria-required-children', 'aria-required-parent', 'scrollable-region-focusable']).analyze()
  expect(axe.violations).toEqual([])
  await page.screenshot({ path: info.outputPath('chrono-keyboard-scroll-1280x832.png') })

  const create = page.getByRole('button', { name: 'New time block', exact: true })
  await expect(create).toBeVisible()
  await create.focus()
  await page.keyboard.press('Enter')
  const editor = page.getByRole('dialog', { name: 'New time block', exact: true })
  await editor.getByRole('textbox', { name: 'Title', exact: true }).fill(title)
  await editor.getByRole('button', { name: 'Review schedule', exact: true }).click()
  const review = page.getByRole('dialog', { name: 'Confirm time block', exact: true })
  await expect(review).toContainText(title)
  await expect(review).toContainText('UTC')
  const before = await (await api.get(endpoint)).json() as { title: string }[]
  expect(before.some(row => row.title === title)).toBe(false)
  await page.screenshot({ path: info.outputPath('chrono-time-block-review-1280x832.png') })

  const originalRequests: string[] = []
  const confirmationRoute = '**/time-blocks/*/reviewed/confirm'
  const receiptRoute = '**/time-blocks/*/reviewed/receipt'
  let checkedRequest = ''
  await page.route(receiptRoute, async route => {
    checkedRequest = route.request().postData() ?? ''
    await route.continue()
  })
  await page.route(confirmationRoute, async route => {
    originalRequests.push(route.request().postData() ?? '')
    const response = await route.fetch()
    expect(response.status()).toBe(200)
    if (originalRequests.length === 1) await route.abort('failed')
    else await route.fulfill({ response })
  })
  await review.getByRole('button', { name: 'Save time block', exact: true }).click()
  await expect(review.getByRole('status').filter({ hasText: 'Outcome unknown' })).toBeVisible()
  await review.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('button', { name: /Recovery.*draft|Recover.*draft/i }).click()
  const recovery = page.getByRole('dialog', { name: 'Recovery drafts', exact: true })
  await recovery.getByRole('button', { name: /Alignment hold.*Time-block save/ }).click()
  await expect(recovery.getByRole('status').filter({ hasText: 'Outcome unknown' })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await page.screenshot({ path: info.outputPath('chrono-time-block-recovery-390x844.png') })
  await recovery.getByRole('button', { name: 'Check original time-block save', exact: true }).click()
  await expect(recovery.getByText('Changes saved.', { exact: true })).toBeVisible()
  expect(originalRequests).toEqual([checkedRequest])
  await page.unroute(confirmationRoute)
  await page.unroute(receiptRoute)
  await recovery.getByRole('button', { name: 'Close recovery', exact: true }).click()
  await page.setViewportSize({ width: 1280, height: 832 })
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' })

  type Block = { id: string; title: string; start_time: string; end_time: string }
  const blocks = async () => {
    const result = await api.get(endpoint)
    expect(result.ok()).toBe(true)
    return await result.json() as Block[]
  }
  const rows = await blocks()
  expect(rows.filter(row => row.title === title)).toHaveLength(1)
  const original = rows.find(row => row.title === title)
  if (!original) throw new Error('The original time block is missing.')
  const source = page.getByRole('button', { name: `Edit time block ${title}`, exact: true })
  await expect(source).toBeVisible()
  await source.focus()
  await page.keyboard.press('Enter')
  const edit = page.getByRole('dialog', { name: 'Edit time block', exact: true })
  await edit.getByRole('textbox', { name: 'Title', exact: true }).fill('Alignment and retest')
  await edit.getByRole('button', { name: 'Review schedule', exact: true }).click()
  await expect(review).toContainText('Saved interval')
  await review.getByRole('button', { name: 'Save time block', exact: true }).click()
  await expect(review).toBeHidden()
  const editedTitle = 'Alignment and retest'
  expect((await blocks()).find(row => row.id === original.id)).toMatchObject({
    title: editedTitle, start_time: original.start_time, end_time: original.end_time,
  })
  await page.reload()
  await unlockBrowserDrafts(page, draftCode)
  await page.getByRole('tab', { name: 'Day', exact: true }).click()
  await page.getByRole('button', { name: 'Today', exact: true }).click()
  await page.getByRole('button', { name: `Edit time block ${editedTitle}`, exact: true }).click()
  await edit.getByRole('textbox', { name: 'Title', exact: true }).fill('Older alignment edit')
  await edit.getByRole('button', { name: 'Review schedule', exact: true }).click()
  const session = await api.get('/api/v1/auth/web/session')
  expect(session.ok()).toBe(true)
  const { csrf_token: csrf } = await session.json() as { csrf_token: string }
  const changed = await api.patch(`/api/v1/time-blocks/${original.id}`, {
    headers: { origin: new URL(page.url()).origin, 'x-csrf-token': csrf }, data: { notes: 'Adjust Baffle B first' },
  })
  expect(changed.ok()).toBe(true)
  await review.getByRole('button', { name: 'Save time block', exact: true }).click()
  await review.getByRole('button', { name: 'Check original save', exact: true }).click()
  await expect(review.getByRole('status')).toContainText('The saved schedule changed.')
  await review.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('button', { name: /Recovery.*draft|Recover.*draft/i }).click()
  await recovery.getByRole('button', { name: /Older alignment edit.*Time-block save/ }).click()
  await recovery.getByRole('button', { name: 'Check original time-block save', exact: true }).click()
  await expect(recovery.getByRole('status')).toContainText('This review can no longer be applied.')
  await recovery.getByRole('button', { name: 'Discard rejected schedule', exact: true }).click()
  await page.getByRole('dialog', { name: 'Discard recovery draft?', exact: true })
    .getByRole('button', { name: 'Discard draft', exact: true }).click()
  await expect(recovery.getByText('Draft discarded.', { exact: true })).toBeVisible()
  await recovery.getByRole('button', { name: 'Close recovery', exact: true }).click()
  expect((await blocks()).find(row => row.id === original.id)?.title).toBe(editedTitle)

  try {
    await page.clock.setFixedTime(new Date('2026-11-01T15:00:00Z'))
    await zone.fill('America/New_York')
    await zone.press('Enter')
    await page.getByRole('button', { name: 'Today', exact: true }).click()
    await create.click()
    const foldTitle = 'Repeated hour inspection'
    await editor.getByRole('textbox', { name: 'Title', exact: true }).fill(foldTitle)
    await editor.getByRole('textbox', { name: 'Block starts date', exact: true }).fill('2026-11-01')
    await editor.getByRole('textbox', { name: 'Block ends date', exact: true }).fill('2026-11-01')
    await editor.getByRole('textbox', { name: 'Block starts time', exact: true }).fill('01:30')
    await editor.getByRole('textbox', { name: 'Block ends time', exact: true }).fill('01:30')
    await editor.getByRole('combobox', { name: 'Block start time occurrence', exact: true }).selectOption('2026-11-01T05:30:00Z')
    await editor.getByRole('combobox', { name: 'Block end time occurrence', exact: true }).selectOption('2026-11-01T06:30:00Z')
    await editor.getByRole('button', { name: 'Review schedule', exact: true }).click()
    await expect(review).toContainText('GMT-04:00')
    await expect(review).toContainText('GMT-05:00')
    await page.screenshot({ path: info.outputPath('chrono-time-block-repeated-hour-1280x832.png') })
    const failedRequests: string[] = []
    await page.route(confirmationRoute, async route => {
      failedRequests.push(route.request().postData() ?? '')
      if (failedRequests.length === 1) await route.abort('failed')
      else await route.continue()
    })
    await review.getByRole('button', { name: 'Save time block', exact: true }).click()
    await expect(review.getByRole('status')).toContainText('Outcome unknown')
    await review.getByRole('button', { name: 'Close', exact: true }).click()
    await page.getByRole('button', { name: /Recovery.*draft|Recover.*draft/i }).click()
    await recovery.getByRole('button', { name: /Repeated hour inspection.*Time-block save/ }).click()
    await recovery.getByRole('button', { name: 'Check original time-block save', exact: true }).click()
    await expect(recovery.getByRole('status')).toContainText('No save was recorded.')
    expect((await blocks()).some(row => row.title === foldTitle)).toBe(false)
    await recovery.getByRole('button', { name: 'Retry exact schedule', exact: true }).click()
    await expect(recovery.getByText('Changes saved.', { exact: true })).toBeVisible()
    expect(failedRequests).toEqual([failedRequests[0], failedRequests[0]])
    await page.unroute(confirmationRoute)
    await recovery.getByRole('button', { name: 'Close recovery', exact: true }).click()
    const folded = (await blocks()).find(row => row.title === foldTitle)
    expect(folded).toMatchObject({ start_time: '2026-11-01T05:30:00Z', end_time: '2026-11-01T06:30:00Z' })
    if (!folded) throw new Error('The repeated-hour time block was not saved.')
    const schedule = page.getByRole('region', { name: 'Sectograph schedule details', exact: true })
    const row = schedule.getByRole('button', { name: /Repeated hour inspection.*GMT-04:00.*GMT-05:00/ })
    await expect(row).toBeVisible()
    await row.click()
    const mark = edit.getByRole('button', { name: 'Mark complete', exact: true })
    await expect(mark).toBeEnabled()
    const elsewhere = await api.patch(`/api/v1/time-blocks/${folded.id}`, {
      headers: { origin: new URL(page.url()).origin, 'x-csrf-token': csrf },
      data: { is_completed: true, notes: 'Completed with a second browser session' },
    })
    expect(elsewhere.ok()).toBe(true)
    await mark.click()
    await expect(edit.getByRole('alert')).toContainText(/revision conflict|time block changed/i)
    expect((await blocks()).find(block => block.id === folded.id)).toMatchObject({
      is_completed: true, notes: 'Completed with a second browser session',
      start_time: folded.start_time, end_time: folded.end_time,
    })
    await edit.getByRole('button', { name: 'Close', exact: true }).click()
    await page.getByRole('button', { name: 'Previous period', exact: true }).click()
    const grid = page.getByRole('region', { name: 'Calendar schedule', exact: true })
    await expect(grid.getByRole('button', { name: `Edit time block ${foldTitle}`, exact: true })).toHaveCount(0)

    await page.setViewportSize({ width: 390, height: 844 })
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
    await page.getByRole('button', { name: 'Search workspace', exact: true }).click()
    const search = page.getByRole('dialog', { name: 'Search workspace', exact: true })
    const timeBlockFilter = search.getByRole('button', { name: 'Time blocks', exact: true })
    await timeBlockFilter.click()
    const hit = search.getByRole('button', { name: new RegExp(foldTitle) })
    await expect(hit).toBeVisible()
    const query = search.getByRole('textbox', { name: 'Search workspace', exact: true })
    await query.fill('Completed with a second browser session')
    await expect(hit).toContainText('Completed with a second browser session')
    await page.screenshot({ path: info.outputPath('chrono-time-block-search-390x844.png') })
    await hit.press('Enter')
    await expect(page).toHaveURL(new RegExp('/calendar\\?block=' + folded.id + '$'))
    await expect(edit.getByRole('textbox', { name: 'Title', exact: true })).toBeFocused()
    await expect(edit.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(foldTitle)
    await expect(edit.getByRole('textbox', { name: 'Block starts date', exact: true })).toHaveValue('2026-11-01')
    await expect(edit.getByRole('combobox', { name: 'Block start time occurrence', exact: true })).toHaveValue(folded.start_time)
    await page.screenshot({ path: info.outputPath('chrono-time-block-open-from-search-390x844.png') })
    const titleInput = edit.getByRole('textbox', { name: 'Title', exact: true })
    await titleInput.fill('Unsubmitted repeated-hour edit')
    await page.evaluate(() => history.back())
    const leave = page.getByRole('dialog', { name: 'Keep your changes?', exact: true })
    await leave.getByRole('button', { name: 'Stay on page', exact: true }).click()
    await expect(titleInput).toHaveValue('Unsubmitted repeated-hour edit')
    await page.evaluate(() => history.back())
    await leave.getByRole('button', { name: 'Keep draft and leave', exact: true }).click()
    await expect(edit).toHaveCount(0)
    await expect(query).toHaveValue('Completed with a second browser session')
    await expect(timeBlockFilter).toHaveAttribute('aria-pressed', 'true')
    await expect(hit).toBeFocused()
    expect((await blocks()).find(block => block.id === folded.id)).toMatchObject({
      title: foldTitle, is_completed: true, start_time: folded.start_time, end_time: folded.end_time,
    })
    await search.getByRole('button', { name: 'Close search', exact: true }).click()
    await expect(page.getByRole('button', { name: /recovery draft/i })).toBeVisible()
  } finally {
    // The evaluator reuses this browser context for real-time Focus and deadlines.
    await page.clock.setSystemTime(Date.now())
  }
}
