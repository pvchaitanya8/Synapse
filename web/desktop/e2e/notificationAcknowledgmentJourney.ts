import { expect, type Page, type TestInfo } from '@playwright/test'
import { unlockBrowserDrafts } from './browserDraftProtection'

export async function notificationAcknowledgmentJourney(page: Page, info: TestInfo, code: string) {
  const open = page.getByRole('button', { name: /^Notifications(?:, \d+ unread)?$/ })
  const drawer = page.getByRole('dialog', { name: 'Notifications', exact: true })
  const criticalTitle = 'Critical calibration'
  const critical = drawer.getByRole('listitem').filter({ hasText: criticalTitle })
  const ordinary = drawer.getByRole('listitem').filter({ hasText: 'Ordinary calibration' })
  await open.click()
  await expect(critical).toHaveAttribute('data-unread', 'true')
  await expect(ordinary).toHaveAttribute('data-unread', 'true')
  await expect(critical.locator('time')).toHaveAttribute('datetime', /(?:Z|\+00:00)$/)
  await expect(critical.locator('time')).toHaveText('Just now')
  await critical.getByRole('button', { name: `Open notification: ${criticalTitle}`, exact: true }).press('Enter')
  await expect(page.getByRole('textbox', { name: 'Page title', exact: true })).toHaveValue('Calibration checklist')
  const sourceId = new URL(page.url()).pathname.split('/').at(-1)
  if (!sourceId) throw new Error('The synthetic source Page was not opened.')

  await open.click()
  await expect(critical).toHaveAttribute('data-unread', 'true')
  await drawer.getByRole('button', { name: 'Mark all read', exact: true }).click()
  await expect(ordinary).not.toHaveAttribute('data-unread', 'true')
  await expect(critical.getByRole('status')).toHaveText('Acknowledgment required')
  await drawer.getByRole('button', { name: 'Clear all', exact: true }).click()
  await page.getByRole('dialog', { name: 'Clear all notifications?', exact: true })
    .getByRole('button', { name: 'Clear all', exact: true }).click()
  await expect(ordinary).toHaveCount(0)
  await expect(critical).toHaveAttribute('data-unread', 'true')

  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await page.screenshot({ path: info.outputPath('critical-notification-unread-390x844.png') })
  const operation = '**/notifications/*/acknowledgment'
  let dispatches = 0
  await page.route(operation, async route => {
    if (route.request().method() !== 'POST') { await route.continue(); return }
    dispatches += 1
    const saved = await route.fetch()
    expect(saved.status()).toBe(200)
    await route.abort('failed')
  })
  try {
    await critical.getByRole('button', { name: `Acknowledge ${criticalTitle}`, exact: true }).press('Enter')
    await expect(critical.getByRole('status')).toHaveText('Acknowledgment unverified.')
    await expect(critical).toHaveAttribute('data-unread', 'true')
    await critical.getByRole('button', { name: `Check acknowledgment for ${criticalTitle}`, exact: true }).click()
    await expect(critical).not.toHaveAttribute('data-unread', 'true')
    await expect(critical.getByRole('button', { name: `Dismiss ${criticalTitle}`, exact: true })).toBeVisible()
    expect(dispatches).toBe(1)
  } finally { await page.unroute(operation) }
  await page.reload()
  await unlockBrowserDrafts(page, code)
  await open.click()
  await expect(critical).toBeVisible()
  await expect(critical).not.toHaveAttribute('data-unread', 'true')
  await expect(drawer.getByText('You are caught up', { exact: true })).toBeVisible()
  await page.screenshot({ path: info.outputPath('critical-notification-verified-390x844.png') })

  const session = await page.request.get('/api/v1/auth/web/session')
  expect(session.ok()).toBe(true)
  const { csrf_token: csrf } = await session.json() as { csrf_token: string }
  const trashed = await page.request.delete('/api/v1/pages/' + sourceId, {
    headers: { origin: new URL(page.url()).origin, 'x-csrf-token': csrf },
  })
  expect(trashed.status()).toBe(204)
  await critical.getByRole('button', { name: `Open notification: ${criticalTitle}`, exact: true }).press('Enter')
  await expect(drawer.getByRole('alert')).toHaveText('The linked item is unavailable or the alert changed.')
  await expect(critical).toHaveCount(0)
  await expect(drawer.getByText('The linked item is unavailable.', { exact: true })).toBeVisible()
  await expect(drawer.getByRole('button', { name: /^Open notification:/ })).toHaveCount(0)
}
