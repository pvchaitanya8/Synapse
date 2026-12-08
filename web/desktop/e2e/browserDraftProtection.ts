import { expect, type BrowserContext, type Page } from '@playwright/test'

export async function settledBrowserDraftState(context: BrowserContext, origin: string) {
  // A recording profile does not hear storage events from its setup profile.
  // Keep the protected enrollment in memory and copy only settled mutations.
  const mutationKey = /^synapse-(?:browser-entity-change|synix-authority):pending:/
  let checkpoint: Awaited<ReturnType<BrowserContext['storageState']>> | undefined
  await expect.poll(async () => {
    const state = await context.storageState({ indexedDB: true })
    const pending = state.origins.filter(entry => entry.origin === origin)
      .flatMap(entry => entry.localStorage)
      .some(entry => mutationKey.test(entry.name) && Number(entry.value) > Date.now())
    if (!pending) checkpoint = state
    return pending
  }, { message: 'The recorded synthetic profile starts after workspace writes settle' }).toBe(false)
  if (!checkpoint) throw new Error('The recorded browser checkpoint is unavailable.')
  return checkpoint
}

export async function enrollBrowserDrafts(page: Page) {
  await expect(page.getByRole('heading', { name: 'Protect browser drafts' })).toBeVisible()
  await page.getByRole('button', { name: 'Generate draft key' }).click()
  const code = await page.getByLabel('Generated draft key').textContent()
  if (!code || !/^[0-9a-f]{64}$/.test(code)) throw new Error('Synthetic draft protection did not offer a key.')
  await page.getByLabel('Confirm saved draft key').fill(code)
  await page.getByRole('button', { name: 'Protect drafts', exact: true }).click()
  return code
}

export async function unlockBrowserDrafts(page: Page, code: string) {
  await expect(page.getByRole('heading', { name: 'Unlock browser drafts' })).toBeVisible()
  await page.getByLabel('Browser draft key', { exact: true }).fill(code)
  await page.getByRole('button', { name: 'Open workspace', exact: true }).click()
}

export function countBrowserDraftEnrollments(page: Page) {
  return page.evaluate(() => new Promise<number>((resolve, reject) => {
    const open = indexedDB.open('synapse-recovery', 2)
    open.onerror = () => reject(new Error('Cannot inspect synthetic browser protection.'))
    open.onsuccess = () => {
      const db = open.result
      const transaction = db.transaction('browser-custody', 'readonly')
      const count = transaction.objectStore('browser-custody').count()
      transaction.oncomplete = () => { db.close(); resolve(count.result) }
      transaction.onabort = () => { db.close(); reject(new Error('Synthetic browser protection check failed.')) }
    }
  }))
}
