import AxeBuilder from '@axe-core/playwright'
import { expect, type BrowserContext, type Page, type Request, type TestInfo } from '@playwright/test'
import { unlockBrowserDrafts } from './browserDraftProtection'

type DayQuest = { id: string; due_date: string | null; my_day_date: string | null; title: string }

/** Real API records + real UI. Change only the browser zone, never auth/server time. */
export async function questDayJourney(page: Page, context: BrowserContext, info: TestInfo, draftCode: string) {
  const source = new URL(page.url()), vault = source.pathname.split('/')[2]
  const session = await (await context.request.get('/api/v1/auth/web/session')).json() as { csrf_token: string }
  const headers = { 'X-CSRF-Token': session.csrf_token, Origin: source.origin }
  const originalZone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)
  const clock = await context.newCDPSession(page)
  const localDay = async (timeZone: string) => {
    await clock.send('Emulation.setTimezoneOverride', { timezoneId: timeZone })
    return page.evaluate(() => {
      window.dispatchEvent(new Event('focus'))
      const now = new Date()
      return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    })
  }
  const writes: string[] = []
  const observeWrite = (request: Request) => {
    const path = new URL(request.url()).pathname
    if (request.method() !== 'GET' && (path === '/api/v1/sync/push'
      || /\/api\/v1\/(quests(?:\/|$)|vaults\/[^/]+\/quest)/.test(path))) writes.push(path)
  }
  try {
    const today = await localDay('Pacific/Kiritimati'), now = await page.evaluate(() => Date.now())
    const create = async (title: string, due_date: string, my_day_date: string | null = null) => {
      const response = await context.request.post(`/api/v1/vaults/${vault}/quests`, { headers,
        data: { title, due_date, my_day_date, priority: 'none' } })
      expect(response.status()).toBe(201)
      return response.json() as Promise<DayQuest>
    }
    const due = await create('Due today projection check', new Date(now).toISOString())
    const pin = await create('Daily pin projection check', new Date(now + 7 * 86_400_000).toISOString(), today)
    const past = await create('Overdue projection check', new Date(now - 3 * 86_400_000).toISOString())
    await page.goto(`/workspace/${vault}/quests`); await unlockBrowserDrafts(page, draftCode)
    const row = (id: string) => page.getByRole('list', { name: 'Quests', exact: true }).locator(`[data-quest-open="${id}"]`)
    await expect(row(due.id)).toBeVisible(); await expect(row(pin.id)).toBeVisible()
    await expect(row(past.id)).toHaveCount(0)
    await row(due.id).click()
    const dailyPin = page.getByRole('checkbox', { name: 'My Day', exact: true })
    await expect(dailyPin).not.toBeChecked()
    await expect(dailyPin).toHaveAccessibleDescription(/appears automatically/)
    await page.getByRole('button', { name: 'Close quest details', exact: true }).click()
    await page.getByRole('list', { name: 'Quests', exact: true }).scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath('quest-myday-1280x832.png') })
    page.on('request', observeWrite)
    expect(await localDay('Etc/GMT+12')).not.toBe(today)
    await expect(row(pin.id)).toHaveCount(0)
    await expect(row(due.id)).toBeVisible()
    const filters = page.getByRole('button', { name: /^Filters/ })
    await filters.focus(); await page.keyboard.press('Enter')
    const overdue = page.getByRole('menuitem', { name: /^Overdue/ })
    await overdue.focus(); await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: 'Overdue', exact: true })).toBeVisible()
    await expect(row(past.id)).toBeVisible(); await expect(row(due.id)).toHaveCount(0)
    await expect(row(pin.id)).toHaveCount(0)
    await row(past.id).hover()
    expect((await new AxeBuilder({ page }).include('.quest-workspace-shell').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
    await row(past.id).click()
    await expect(page.getByRole('textbox', { name: 'Quest title', exact: true })).toHaveValue(past.title)
    expect((await new AxeBuilder({ page }).include('.quest-row.is-active').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
    await page.getByRole('button', { name: 'Close quest details', exact: true }).click()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' })
    await row(past.id).hover()
    expect((await new AxeBuilder({ page }).include('.quest-workspace-shell').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
    expect(await page.locator('.quest-workspace-shell').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath('quest-overdue-390x844.png') })
    for (const original of [due, pin, past]) {
      const response = await context.request.get(`/api/v1/quests/${original.id}`)
      expect(response.status()).toBe(200)
      const saved = await response.json() as { quest: DayQuest }
      expect(saved.quest).toMatchObject({ id: original.id, due_date: original.due_date, my_day_date: original.my_day_date })
    }
    expect(writes).toEqual([])
  } finally {
    page.off('request', observeWrite)
    await clock.send('Emulation.setTimezoneOverride', { timezoneId: originalZone }).catch(() => undefined)
    await clock.detach().catch(() => undefined)
  }
}
