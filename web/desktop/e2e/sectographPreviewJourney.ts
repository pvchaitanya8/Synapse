import { expect, type Page, type TestInfo } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
import { unlockBrowserDrafts } from './browserDraftProtection'

export async function sectographPreviewJourney(page: Page, info: TestInfo, workspaceUrl: string, draftCode: string) {
  const { origin, pathname } = new URL(workspaceUrl)
  const vault = pathname.split('/')[2]
  const api = page.context().request
  const session = await api.get('/api/v1/auth/web/session')
  expect(session.ok()).toBe(true)
  const { csrf_token } = await session.json() as { csrf_token: string }
  const endOfDay = new Date()
  endOfDay.setUTCDate(endOfDay.getUTCDate() - 1)
  endOfDay.setUTCHours(23, 58, 30, 0)
  const day = endOfDay.toISOString().slice(0, 10)
  const events = '/api/v1/vaults/' + vault + '/calendar-events'
  const title = 'Optics calibration review'
  const created = await api.post(events, {
    headers: { origin, 'x-csrf-token': csrf_token },
    data: { title, start_time: day + 'T14:00:00Z', end_time: day + 'T15:00:00Z', timezone: 'UTC' },
  })
  expect(created.status()).toBe(201)
  const persisted = await created.json() as { id: string; start_time: string; end_time: string; title: string }
  const requests: string[] = []
  page.on('request', request => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())
      && /\/(calendar-events|time-blocks|sync\/push)(\/|$)/.test(new URL(request.url()).pathname)) requests.push(request.method())
  })
  await page.clock.install({ time: endOfDay })
  await page.goto('/workspace/' + vault + '/calendar')
  await unlockBrowserDrafts(page, draftCode)
  const zone = page.getByRole('combobox', { name: 'Display timezone', exact: true })
  await zone.fill('UTC')
  await zone.press('Enter')
  await page.getByRole('tab', { name: 'Day', exact: true }).click()
  await page.getByRole('button', { name: 'Today', exact: true }).click()
  const desktop = page.getByRole('complementary', { name: 'Sectograph day companion' })
  await expect(desktop.getByRole('slider', { name: 'Preview time' })).toBeVisible()
  await page.screenshot({ path: info.outputPath('sectograph-clock-1280x832.png') })

  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  const open = page.getByRole('button', { name: 'Sectograph', exact: true })
  await open.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Day rhythm', exact: true })
  const schedule = dialog.getByRole('region', { name: 'Sectograph schedule details' })
  const event = schedule.getByRole('button', { name: new RegExp(title) })
  await event.press('Enter')
  const details = page.getByRole('complementary', { name: 'Event details' })
  const closeDetails = details.getByRole('button', { name: 'Close event details', exact: true })
  await expect(closeDetails).toBeFocused()
  await expect(details.getByRole('textbox', { name: 'Event title', exact: true })).toHaveValue(title)
  await closeDetails.press('Enter')
  await open.press('Enter')
  const slider = dialog.getByRole('slider', { name: 'Preview time' })
  const clock = dialog.getByRole('button', { name: '24-hour clock', exact: true })
  const now = dialog.getByRole('button', { name: 'Now', exact: true })
  const readout = dialog.locator('time')
  await expect(dialog.getByText('Live', { exact: true })).toBeVisible()
  await page.clock.fastForward(60_000)
  await expect(readout).toHaveAttribute('datetime', new RegExp('^' + day + 'T23:59'))
  await slider.press('Home')
  await slider.press('ArrowRight')
  await expect(slider).toHaveValue('1')
  await expect(dialog.getByText('Preview', { exact: true })).toBeVisible()
  await expect(readout).toHaveAttribute('datetime', day + 'T00:01:00.000Z')
  await clock.press('Space')
  await expect(clock).toHaveAttribute('aria-pressed', 'true')
  await expect(event).toContainText('14:00')
  const accessibility = await new AxeBuilder({ page }).include('.calendar-sectograph-dialog')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()
  expect(accessibility.violations).toEqual([])
  await page.screenshot({ path: info.outputPath('sectograph-preview-390x844.png') })
  await page.clock.fastForward(60_000)
  await expect(readout).toHaveAttribute('datetime', day + 'T00:01:00.000Z')
  await now.press('Enter')
  const nextDay = new Date(endOfDay.getTime() + 120_000).toISOString().slice(0, 10)
  await expect(dialog.getByText('Live', { exact: true })).toBeVisible()
  await expect(readout).toHaveAttribute('datetime', new RegExp('^' + nextDay + 'T00:'))
  await expect(event).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(open).toBeFocused()
  const after = await api.get(events)
  expect(after.ok()).toBe(true)
  expect((await after.json() as typeof persisted[]).find(row => row.id === persisted.id)).toMatchObject(persisted)
  expect(requests).toEqual([])
}
