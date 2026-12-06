import { openBrowserDraftCipher, type BrowserDraftCipher, type BrowserDraftEnvelope, type BrowserDraftSealer } from './browserDraftCipher'

type AssertCurrent = () => void

let generation = 0
let active: { accountId: string; cipher: BrowserDraftCipher; assertCurrent: AssertCurrent; witness?: string; verify?: () => Promise<void> } | null = null

function identifyWitness(witness: BrowserDraftEnvelope): string {
  return JSON.stringify([witness.format, Array.from(witness.iv), Array.from(new Uint8Array(witness.ciphertext))])
}

export interface BrowserDraftWritePermit {
  sealer: BrowserDraftSealer
  isCurrent: (accountId: string, witness: BrowserDraftEnvelope) => boolean
}

export function retireBrowserDraftKey(): void {
  generation++
  active = null
}

export function retireBrowserDraftKeyForAccount(accountId: string): void {
  if (active?.accountId === accountId) retireBrowserDraftKey()
}

/** Publish a tab-local key only after the caller has verified this browser's enrollment. */
export async function openBrowserDraftKey(
  accountId: string,
  code: string,
  assertSession: AssertCurrent,
  verifyEnrollment: (cipher: BrowserDraftCipher, assertCurrent: AssertCurrent) => Promise<BrowserDraftEnvelope | void>,
  verifySession?: () => Promise<void>,
): Promise<void> {
  assertSession()
  retireBrowserDraftKey()
  const attempt = generation
  const assertCurrent = () => {
    if (generation !== attempt) throw new Error('Browser draft access changed. Reopen protection to continue.')
    assertSession()
  }
  const cipher = await openBrowserDraftCipher(accountId, code, assertCurrent)
  const witness = await verifyEnrollment(cipher, assertCurrent)
  assertCurrent()
  active = { accountId, cipher, assertCurrent, witness: witness ? identifyWitness(witness) : undefined, verify: verifySession }
}

export function requireBrowserDraftKey(accountId: string, witness?: BrowserDraftEnvelope): BrowserDraftCipher {
  const key = active
  if (!key || key.accountId !== accountId || (witness && identifyWitness(witness) !== key.witness)) {
    throw new Error('Unlock browser drafts for this account.')
  }
  key.assertCurrent()
  return key.cipher
}

/** Captures only the encrypt capability while this account is actively unlocked. */
export function retainBrowserDraftWriter(
  accountId: string, current: () => boolean, expired: () => boolean,
): BrowserDraftWritePermit | undefined {
  const key = active
  if (!key?.witness || key.accountId !== accountId || !browserDraftKeyReady(accountId)) return
  const allowed = () => {
    if (!current()) return false
    if (active === key && !expired()) return browserDraftKeyReady(accountId)
    return expired()
  }
  const sealer = key.cipher.retainWriteOnly(() => {
    if (!allowed()) throw new Error('The browser draft write lease ended.')
  })
  return {
    sealer,
    isCurrent: (user, witness) => user === accountId && identifyWitness(witness) === key.witness && allowed(),
  }
}

export function browserDraftKeyReady(accountId: string): boolean {
  try { return Boolean(requireBrowserDraftKey(accountId)) } catch { return false }
}

export async function revalidateBrowserDraftKey(accountId: string, cipher: BrowserDraftCipher): Promise<void> {
  const key = active
  if (!key || key.accountId !== accountId || key.cipher !== cipher) throw new Error('Browser draft access changed.')
  key.assertCurrent()
  await key.verify?.()
  key.assertCurrent()
}
