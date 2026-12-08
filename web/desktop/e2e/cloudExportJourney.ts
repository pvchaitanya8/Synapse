import { readFile } from 'node:fs/promises'
import AxeBuilder from '@axe-core/playwright'
import { expect, type Page, type TestInfo } from '@playwright/test'
import { unlockBrowserDrafts } from './browserDraftProtection'

export async function cloudExportJourney(page: Page, info: TestInfo, collectionUrl: string, draftCode: string) {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto(collectionUrl)
  await unlockBrowserDrafts(page, draftCode)
  const trigger = page.getByRole('button', { name: 'Export Collection', exact: true })
  await expect(trigger).toBeEnabled()
  await trigger.focus()
  await page.keyboard.press('Enter')
  const selection = page.getByRole('dialog', { name: 'Export Cloud content', exact: true })
  await expect(selection).toBeVisible()
  await expect(selection.getByRole('checkbox', { checked: true })).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(selection).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await page.keyboard.press('Enter')
  await selection.getByRole('button', { name: 'Preview export', exact: true }).click()
  const review = page.getByRole('dialog', { name: 'Review Cloud export', exact: true })
  await expect(review).toContainText('unencrypted Cloud content JSON')
  await expect(review.getByRole('list', { name: 'Excluded from this file' })).toContainText('private Quest-to-Page')
  await page.screenshot({ path: info.outputPath('cloud-export-review-1280x832.png') })
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'light')
  expect((await new AxeBuilder({ page }).include('.cloud-export-dialog')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await page.screenshot({ path: info.outputPath('cloud-export-review-light-390x844.png') })

  const downloading = page.waitForEvent('download')
  await review.getByRole('button', { name: 'Download JSON', exact: true }).click()
  const download = await downloading
  expect(download.suggestedFilename()).toMatch(/^synapse-cloud-[0-9a-f-]{36}-[0-9a-f]{12}\.json$/)
  const path = await download.path()
  const bytes = await readFile(path, 'utf8')
  const artifact = JSON.parse(bytes) as {
    format: string
    selection: { scope: string; items: { kind: string; id: string }[] }
    content: { pages: { id: string; title: string }[]; records: { page_id: string }[] }
  }
  expect(artifact.format).toBe('synapse.cloud-selection.v1')
  expect(artifact.selection).toEqual({ scope: 'items', items: [{ kind: 'collection', id: new URL(collectionUrl).pathname.split('/').at(-1) }] })
  const source = artifact.content.pages.find(item => item.title === 'Reference peak')
  expect(source).toBeDefined()
  expect(artifact.content.records.some(record => record.page_id === source?.id)).toBe(true)
  expect(bytes).not.toContain('Investigate reference peak')
  expect(bytes).not.toContain('Compare the authorized optical readings.')
  expect(bytes).not.toContain('synapse-link://page/')
  await download.delete()
  await expect(review).toHaveCount(0)
  await expect(trigger).toBeFocused()

  await page.getByRole('button', { name: 'Export', exact: true }).click()
  await selection.getByRole('radio', { name: 'Whole Cloud Vault', exact: true }).check()
  await selection.getByRole('button', { name: 'Preview export', exact: true }).click()
  await expect(review).toContainText('Whole Cloud Vault')
  await page.keyboard.press('Escape')
  await expect(selection).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(selection).toHaveCount(0)
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' })
  await page.setViewportSize({ width: 1280, height: 832 })
}
