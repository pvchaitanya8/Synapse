import AxeBuilder from '@axe-core/playwright'
import { expect, type Page, type TestInfo } from '@playwright/test'

export async function captureDirectProvenanceJourney(page: Page, info: TestInfo) {
  const nav = page.getByRole('complementary', { name: 'Workspace navigation', exact: true })
  const captureModule = nav.getByRole('button', { name: 'Capture', exact: true })
  const editor = page.getByRole('dialog', { name: 'Capture details', exact: true })
  const destination = editor.getByRole('region', { name: 'Direct filings', exact: true })
  const related = page.getByRole('button', { name: /^Related context/ })
  const original = page.getByRole('region', { name: 'Original Capture', exact: true })
  const create = async (title: string, kind: 'Page' | 'Quest') => {
    await captureModule.click()
    await expect(page).toHaveURL(/\/inbox$/)
    await page.locator('.capture-workspace-heading').getByRole('button', { name: 'New capture', exact: true }).click()
    const form = page.getByRole('dialog', { name: 'New capture', exact: true })
    await form.getByLabel('Title', { exact: true }).fill(title)
    await form.getByLabel('Note', { exact: true }).fill('A synthetic finding about the detector.')
    await form.getByRole('button', { name: 'Save capture', exact: true }).click()
    await expect(form).toBeHidden()
    await page.getByRole('button', { name: `Open ${title}`, exact: true }).click()
    if (kind === 'Quest') await editor.getByRole('button', { name: kind, exact: true }).click()
    await editor.getByRole('button', { name: `Create ${kind.toLowerCase()}`, exact: true }).click()
  }
  const openSource = async (title: string) => {
    await expect(original).toContainText(title)
    await original.getByRole('button', { name: 'Open source Capture', exact: true }).press('Enter')
    await expect(editor.getByLabel('Title', { exact: true })).toHaveValue(title)
    await expect(destination).toContainText(title)
  }

  const pageTitle = 'Optical notebook entry'
  await create(pageTitle, 'Page')
  await expect(page).toHaveURL(/\/page\/[0-9a-f-]+$/)
  const pageUrl = page.url()
  await expect(related).toBeVisible()
  if (await related.getAttribute('aria-expanded') !== 'true') await related.click()
  await original.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('capture-direct-page-1280x832.png') })
  await openSource(pageTitle)
  await destination.getByRole('button', { name: `Open filed Page ${pageTitle}`, exact: true }).press('Enter')
  await expect(page).toHaveURL(pageUrl)

  const questTitle = 'Calibrate detector sensor'
  const readQuestSource = page.waitForResponse(response => response.request().method() === 'GET'
    && new URL(response.url()).pathname.includes('/filing-provenance/targets/quest/'), { timeout: 10_000 })
  await create(questTitle, 'Quest')
  await expect(page).toHaveURL(/\/quests$/)
  await expect(page.getByRole('heading', { name: 'Quest details', exact: true })).toBeVisible()
  const questSource = await readQuestSource
  expect(questSource.status()).toBe(200)
  expect(await questSource.json()).toMatchObject({ title: questTitle, archived: false })
  await openSource(questTitle)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  const openQuest = destination.getByRole('button', { name: `Open filed Quest ${questTitle}`, exact: true })
  await openQuest.scrollIntoViewIfNeeded()
  expect((await new AxeBuilder({ page }).include('.databank-provenance')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await page.screenshot({ path: info.outputPath('capture-direct-quest-390x844.png') })
  await openQuest.press('Enter')
  await expect(page).toHaveURL(/\/quests$/)
  await expect(original).toContainText(questTitle)
}
