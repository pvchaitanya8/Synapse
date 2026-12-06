import AxeBuilder from '@axe-core/playwright'
import { expect, type Page, type TestInfo } from '@playwright/test'

export async function pageTemplateInsertionJourney(page: Page, info: TestInfo) {
  const sidebar = page.getByRole('complementary', { name: 'Workspace navigation', exact: true })
  await sidebar.getByRole('button', { name: 'Pages', exact: true }).click()
  await page.getByRole('button', { name: 'New page', exact: true }).click()
  const title = page.getByRole('textbox', { name: 'Page title', exact: true })
  await expect(title).toHaveValue('Untitled')
  const originalUrl = page.url()
  const [, , vaultId, , pageId] = new URL(originalUrl).pathname.split('/')
  const api = page.context().request
  const session = await api.get('/api/v1/auth/web/session')
  expect(session.ok()).toBe(true)
  const { csrf_token: csrf } = await session.json() as { csrf_token: string }
  const headers = { origin: new URL(originalUrl).origin, 'x-csrf-token': csrf }
  const resource = `/api/v1/pages/${pageId}`
  const read = async () => {
    const response = await api.get(resource)
    expect(response.ok()).toBe(true)
    return await response.json() as { page: { title: string }; blocks: { id: string; content: string }[] }
  }
  const paragraph = page.getByRole('textbox', { name: 'Page block: Text', exact: true }).first()
  await paragraph.fill('Existing source notes')
  await paragraph.blur()
  await expect.poll(async () => (await read()).blocks[0].content).toContain('Existing source notes')
  const original = (await read()).blocks[0]
  const trigger = page.getByRole('button', { name: 'Insert template', exact: true })
  const dialog = page.getByRole('dialog', { name: 'Insert Page template', exact: true })
  const select = dialog.getByRole('combobox', { name: 'Template', exact: true })
  const confirm = dialog.getByRole('button', { name: 'Insert blocks', exact: true })
  const choose = async () => {
    await select.click()
    await page.getByRole('option', { name: 'Research Notes', exact: true }).click()
    await expect(dialog.getByRole('list', { name: 'Blocks to append', exact: true })).toContainText('Key Findings')
  }
  await trigger.press('Enter')
  await choose()
  await page.screenshot({ path: info.outputPath('insert-page-template-1280x832.png') })
  const rename = await api.patch(resource, { headers, data: { title: 'Current research Page' } })
  expect(rename.status()).toBe(200)
  await confirm.click()
  await expect(dialog.getByRole('alert')).toContainText('Review a fresh insertion preview.')
  expect((await read()).blocks).toHaveLength(1)
  await dialog.getByRole('button', { name: 'Refresh preview', exact: true }).click()
  await expect(dialog.getByText('Current research Page', { exact: true })).toBeVisible()
  await expect(confirm).toBeEnabled()

  const pending = '**/template-insert/*'
  let originalOperation = ''
  await page.route(pending, async route => {
    expect(route.request().method()).toBe('PUT')
    originalOperation = new URL(route.request().url()).pathname.split('/').at(-1) ?? ''
    const accepted = await route.fetch()
    expect(accepted.ok()).toBe(true)
    await route.abort('failed')
  }, { times: 1 })
  await confirm.click()
  await expect(dialog.getByRole('alert')).toContainText('Check the original template insertion in Recovery.')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()
  const afterFirst = await read()
  expect(afterFirst.blocks[0]).toEqual(original)
  expect(afterFirst.blocks.filter(block => block.content.includes('"Research Notes"'))).toHaveLength(1)
  await page.getByRole('button', { name: /recovery draft/i }).click()
  const recovery = page.getByRole('dialog', { name: 'Recovery drafts', exact: true })
  await recovery.getByRole('button', { name: /Original Page template insertion/ }).click()
  const acknowledgment = page.waitForResponse(response => response.url().endsWith('/template-insert/' + originalOperation)
    && response.request().method() === 'GET')
  await recovery.getByRole('button', { name: 'Check original insertion', exact: true }).click()
  expect((await acknowledgment).status()).toBe(200)
  await expect(recovery.getByText('Changes saved.', { exact: true })).toBeVisible()
  await recovery.getByRole('button', { name: 'Close recovery', exact: true }).click()
  await expect(title).toHaveValue('Current research Page')
  await expect(page.getByRole('heading', { name: 'Research Notes', exact: true })).toBeVisible()

  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' })
  await trigger.click()
  await choose()
  const previewList = dialog.getByRole('list', { name: 'Blocks to append', exact: true })
  await select.focus()
  await page.keyboard.press('Tab')
  await expect(previewList).toBeFocused()
  await page.keyboard.press('End')
  await expect.poll(() => previewList.evaluate(list => list.scrollTop)).toBeGreaterThan(0)
  await page.keyboard.press('Home')
  expect((await new AxeBuilder({ page }).include('.page-template-insert-dialog')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await page.screenshot({ path: info.outputPath('insert-page-template-390x844.png') })
  await confirm.click()
  await expect(dialog.getByRole('status')).toContainText('Template inserted.')
  await dialog.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Research Notes', exact: true })).toHaveCount(2)
  const copies = (await read()).blocks.filter(block => block.content.includes('"Research Notes"'))
  expect(copies).toHaveLength(2)
  expect(copies[0].id).not.toBe(copies[1].id)
  const pages = await api.get(`/api/v1/vaults/${vaultId}/pages`)
  expect(pages.ok()).toBe(true)
  expect((await pages.json() as { id: string }[]).map(item => item.id)).toEqual([pageId])
}
