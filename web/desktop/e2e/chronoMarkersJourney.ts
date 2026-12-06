import AxeBuilder from '@axe-core/playwright'
import { expect, type Locator, type Page, type TestInfo } from '@playwright/test'
import { unlockBrowserDrafts } from './browserDraftProtection'

export async function chronoMarkersJourney(page: Page, info: TestInfo, collectionUrl: string, draftCode: string) {
  const url = new URL(collectionUrl)
  const vaultId = url.pathname.split('/')[2]
  const calendar = new URL(`/workspace/${vaultId}/calendar`, collectionUrl).href
  await page.goto(`/workspace/${vaultId}/quests`)
  await unlockBrowserDrafts(page, draftCode)
  await page.getByRole('button', { name: 'Collections', exact: true }).click()
  await page.getByRole('menuitem', { name: /^Trash/ }).click()
  await expect(page.getByRole('heading', { name: 'Deleted quests', exact: true })).toBeVisible()
  const navigation = page.getByRole('complementary', { name: 'Workspace navigation', exact: true })
  await expect(navigation).toBeVisible()
  await navigation.getByRole('button', { name: 'Calendar', exact: true }).click()
  await expect(page).toHaveURL(calendar)
  const zone = page.getByRole('combobox', { name: 'Display timezone', exact: true })
  await expect(zone).toBeVisible()
  await zone.fill('UTC')
  await zone.press('Enter')
  await page.getByRole('button', { name: 'Today', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Calendar schedule' })).toBeVisible()
  await expect(page.getByText('Updating schedule', { exact: true })).toBeHidden()

  // Create both sources externally after this workspace has loaded its original snapshot.
  const api = page.context().request
  const session = await api.get('/api/v1/auth/web/session')
  expect(session.ok()).toBe(true)
  const { csrf_token: csrf } = await session.json() as { csrf_token: string }
  const headers = { origin: url.origin, 'x-csrf-token': csrf }
  const today = new Date().toISOString().slice(0, 10)
  const collectionId = crypto.randomUUID(), recordId = crypto.randomUUID(), propertyId = crypto.randomUUID()
  const collection = `/api/v1/vaults/${vaultId}/databank/collections/${collectionId}`
  expect((await api.put(collection, { headers, data: { operation_id: crypto.randomUUID(),
    name: 'Chrono specimens', properties: [{ id: propertyId, name: 'Retest date', kind: 'date' }] } })).status()).toBe(200)
  expect((await api.put(`${collection}/records/${recordId}`, { headers, data: { operation_id: crypto.randomUUID(),
    title: 'Quartz plate', expected_schema_revision: 1, values: { [propertyId]: today } } })).status()).toBe(200)
  const note = 'Retest after optical realignment'
  expect((await api.post(`/api/v1/pages/${recordId}/blocks`, { headers, data: {
    block_type: 'text', ordering_index: '0|hzzzzz:',
    content: JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: note }] }] }),
  } })).status()).toBe(201)
  const questTitle = 'Inspect quartz deadline'
  expect((await api.post(`/api/v1/vaults/${vaultId}/quests`, { headers,
    data: { title: questTitle, due_date: `${today}T09:15:00Z` } })).status()).toBe(201)

  const quest = page.getByRole('button', { name: `Open ${questTitle}, Quest deadline`, exact: true })
  const record = page.getByRole('button', { name: 'Open Quartz plate, Retest date', exact: true })
  const currentDayLabel = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric',
  }).format(new Date(`${today}T00:00:00Z`))
  const monthOverflow = page.getByRole('gridcell', { name: currentDayLabel, exact: true })
    .getByRole('button', { name: /^\+\d+ more$/ })
  const popover = page.locator(`[role="dialog"][data-date="${today}"]`)
  const revealMonthMarker = async (target: Locator) => {
    await expect.poll(async () => await target.first().isVisible() || await monthOverflow.isVisible()).toBe(true)
    if (!await target.first().isVisible()) {
      await monthOverflow.click()
      await expect(popover).toBeVisible()
    }
    await expect(target.first()).toBeVisible()
  }
  for (const mode of ['Week', 'Month', 'Agenda', 'Day']) {
    await page.getByRole('tab', { name: mode, exact: true }).click()
    if (mode === 'Month') {
      await revealMonthMarker(quest)
      await revealMonthMarker(record)
      if (await popover.isVisible()) {
        await page.keyboard.press('Escape')
        await expect(popover).toBeHidden()
      }
    } else {
      await expect(quest).toBeVisible()
      await expect(record).toBeVisible()
    }
  }
  await page.getByRole('tab', { name: 'Day', exact: true }).click()
  const pointTitle = quest.locator('.calendar-event-title')
  await expect(pointTitle).toBeVisible()
  await expect(pointTitle).toHaveText(questTitle)
  await page.screenshot({ path: info.outputPath('chrono-linked-dates-1280x832.png') })
  await pointTitle.click()
  await expect(page.getByRole('textbox', { name: 'Quest title', exact: true })).toHaveValue(questTitle)
  await page.goBack()
  await expect(page).toHaveURL(calendar)

  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Sectograph', exact: true }).click()
  const dayRhythm = page.getByRole('dialog', { name: 'Day rhythm' })
  const linked = dayRhythm.getByRole('region', { name: 'Linked dates' })
  await expect(linked).toContainText('Retest date')
  await expect(linked).toContainText('Quest deadline')
  expect((await new AxeBuilder({ page }).include('.calendar-source-list')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await page.screenshot({ path: info.outputPath('chrono-sectograph-linked-dates-390x844.png') })
  await linked.getByRole('button', { name: /Inspect quartz deadline/ }).focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp(`/workspace/${vaultId}/quests[?]scope=all$`))
  await expect(page.getByRole('textbox', { name: 'Quest title', exact: true })).toHaveValue(questTitle)

  await page.setViewportSize({ width: 1280, height: 832 })
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' })
  await page.goBack()
  await expect(page).toHaveURL(calendar)
  await page.getByRole('tab', { name: 'Month', exact: true }).click()
  await revealMonthMarker(record)
  await record.first().focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp(`/workspace/${vaultId}/page/${recordId}$`))
  await expect(page.getByRole('textbox', { name: 'Page title', exact: true })).toHaveValue('Quartz plate')
  await expect(page.getByText(note, { exact: true })).toBeVisible()
  await navigation.getByRole('button', { name: 'Quests', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Deleted quests', exact: true })).toBeVisible()
}
