import { expect, type Page, type TestInfo } from '@playwright/test'
import { unlockBrowserDrafts } from './browserDraftProtection'

export async function chronoTimeZoneJourney(page: Page, info: TestInfo, collectionUrl: string, draftCode: string) {
  const vault = new URL(collectionUrl).pathname.split('/')[2]
  await page.goto(`/workspace/${vault}/calendar`)
  await unlockBrowserDrafts(page, draftCode)
  const zone = page.getByRole('combobox', { name: 'Display timezone', exact: true })
  await expect(zone).toBeVisible()
  await zone.fill('America/New_York')
  await zone.press('Enter')
  const quickAdd = page.getByRole('textbox', { name: 'Quick add event' })
  const dialog = page.getByRole('dialog', { name: 'New event', exact: true })
  const save = dialog.getByRole('button', { name: 'Save event', exact: true })

  await quickAdd.fill('Gap observation 2026-03-08 at 2:30 am for 30 minutes')
  await quickAdd.press('Enter')
  await expect(dialog.getByRole('status')).toContainText('does not exist')
  await expect(save).toBeDisabled()
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()

  const run = async (text: string, offset?: string, explicitEnd?: string) => {
    await quickAdd.fill(text)
    await quickAdd.press('Enter')
    const choice = dialog.getByRole('combobox', { name: 'Start time occurrence' })
    if (offset) {
      await expect(dialog.getByRole('status')).toContainText('occurs twice')
      await expect(save).toBeDisabled()
      await expect(choice.getByRole('option', { name: 'First occurrence · UTC-04:00', exact: true })).toHaveCount(1)
      await expect(choice.getByRole('option', { name: 'Second occurrence · UTC-05:00', exact: true })).toHaveCount(1)
      await choice.selectOption(offset)
    }
    if (explicitEnd) await dialog.getByRole('textbox', { name: 'Ends time', exact: true }).fill(explicitEnd)
    await expect(save).toBeEnabled()
    if (text.startsWith('First optics')) await page.screenshot({ path: info.outputPath('chrono-explicit-repeated-offset-1280x832.png') })
    await save.click()
    await expect(dialog).toBeHidden()
    await page.getByRole('button', { name: 'Close event details', exact: true }).click()
  }
  await run('First optics 2026-11-01 at 1:30 am for 90 minutes', '2026-11-01T05:30:00Z')
  await run('Second optics 2026-11-01 at 1:30 am for 90 minutes', '2026-11-01T06:30:00Z')
  await run('Across the gap 2026-03-08 at 1:30 am for 60 minutes')
  await run('Clock range 2026-11-01 at 1:30 am for 90 minutes', '2026-11-01T05:30:00Z', '03:45')

  await quickAdd.fill('Round trip optics 2026-11-02 9:00-10:30 am')
  await quickAdd.press('Enter')
  const allDay = dialog.getByRole('checkbox', { name: 'All day', exact: true })
  const endTime = dialog.getByRole('textbox', { name: 'Ends time', exact: true })
  await endTime.fill('10:30')
  await allDay.check()
  await allDay.uncheck()
  await expect(endTime).toHaveValue('10:30')
  await save.click()
  await expect(dialog).toBeHidden()
  await page.getByRole('button', { name: 'Close event details', exact: true }).click()

  await quickAdd.fill('Civil optics 2026-11-02 at 11:30 pm for 90 minutes')
  await quickAdd.press('Enter')
  await dialog.getByRole('textbox', { name: 'Starts time', exact: true }).fill('09:00')
  await expect(dialog.getByRole('textbox', { name: 'Ends time', exact: true })).toHaveValue('10:30')
  await allDay.check()
  await save.click()
  await expect(dialog).toBeHidden()

  const saved = await page.context().request.get(`/api/v1/vaults/${vault}/calendar-events`)
  expect(saved.ok()).toBe(true)
  const events = await saved.json() as { title: string; start_time: string; end_time: string; timezone: string; is_all_day: boolean }[]
  for (const [prefix, start, end] of [
    ['First optics', '2026-11-01T05:30:00.000Z', '2026-11-01T07:00:00.000Z'],
    ['Second optics', '2026-11-01T06:30:00.000Z', '2026-11-01T08:00:00.000Z'],
    ['Across the gap', '2026-03-08T06:30:00.000Z', '2026-03-08T07:30:00.000Z'],
    ['Clock range', '2026-11-01T05:30:00.000Z', '2026-11-01T08:45:00.000Z'],
    ['Round trip optics', '2026-11-02T14:00:00.000Z', '2026-11-02T15:30:00.000Z'],
  ]) {
    const event = events.find(item => item.title.startsWith(prefix))
    expect(event, prefix).toBeDefined()
    expect(new Date(event?.start_time ?? '').toISOString()).toBe(start)
    expect(new Date(event?.end_time ?? '').toISOString()).toBe(end)
    expect(event?.timezone).toBe('America/New_York')
  }
  const civil = events.find(item => item.title.startsWith('Civil optics'))
  expect(civil?.is_all_day).toBe(true)
  expect(new Date(civil?.start_time ?? '').toISOString()).toBe('2026-11-02T05:00:00.000Z')
  expect(new Date(civil?.end_time ?? '').toISOString()).toBe('2026-11-03T05:00:00.000Z')
  expect(events.some(item => item.title === 'Gap observation')).toBe(false)
}
