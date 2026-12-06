import { webcrypto } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { generateBrowserDraftCode, openBrowserDraftCipher, type BrowserDraftBinding } from './browserDraftCipher'
import { openBrowserDraftKey, requireBrowserDraftKey, retireBrowserDraftKey } from './browserDraftKeyring'

const binding = { kind: 'draft', key: 'record-operation', generation: 'revision-1', pendingOperationId: 'operation-1' } satisfies BrowserDraftBinding
const testDraft = { title: 'Synthetic bench note', payload: { text: 'An observation' } }
const ready = () => undefined

beforeAll(() => { vi.stubGlobal('crypto', webcrypto) })
afterAll(() => { vi.unstubAllGlobals() })

describe('browser draft cipher', () => {
  it('reopens versioned ciphertext with the same account and saved code after discarding the first cipher', async () => {
    const code = generateBrowserDraftCode()
    expect(code).toMatch(/^[0-9a-f]{64}$/)
    const writer = await openBrowserDraftCipher('account-one', code, ready)
    const first = await writer.seal(binding, testDraft)
    const second = await writer.seal(binding, testDraft)
    expect(first.iv).not.toEqual(second.iv)
    expect(new TextDecoder().decode(first.ciphertext)).not.toContain(testDraft.title)
    const reader = await openBrowserDraftCipher('account-one', code, ready)
    await expect(reader.unseal(binding, first)).resolves.toEqual(testDraft)
  })

  it('rejects the wrong code, another account and a mismatched or modified draft', async () => {
    const code = generateBrowserDraftCode()
    const writer = await openBrowserDraftCipher('account-one', code, ready)
    const data = await writer.seal(binding, testDraft)
    const wrongCode = await openBrowserDraftCipher('account-one', generateBrowserDraftCode(), ready)
    const wrongAccount = await openBrowserDraftCipher('account-two', code, ready)
    await expect(wrongCode.unseal(binding, data)).rejects.toThrow()
    await expect(wrongAccount.unseal(binding, data)).rejects.toThrow()
    await expect(writer.unseal({ kind: 'enrollment' }, data)).rejects.toThrow()
    await expect(writer.unseal({ ...binding, generation: 'revision-2' }, data)).rejects.toThrow()
    await expect(writer.unseal({ ...binding, pendingOperationId: null }, data)).rejects.toThrow()
    const bytes = new Uint8Array(data.ciphertext.slice(0))
    bytes[0] ^= 1
    await expect(writer.unseal(binding, { ...data, ciphertext: bytes.buffer })).rejects.toThrow()
    await expect(openBrowserDraftCipher('account-one', 'incorrect', ready)).rejects.toThrow('saved browser draft key')
  })

  it('does not publish plaintext or ciphertext which finishes after the authority retires', async () => {
    let current = true
    const assertCurrent = () => {
      if (!current) throw new Error('The workspace session changed.')
    }
    const cipher = await openBrowserDraftCipher('account-one', generateBrowserDraftCode(), assertCurrent)
    const envelope = await cipher.seal(binding, testDraft)
    const write = cipher.seal(binding, testDraft)
    const read = cipher.unseal(binding, envelope)
    current = false
    await Promise.all([
      expect(write).rejects.toThrow('workspace session changed'),
      expect(read).rejects.toThrow('workspace session changed'),
    ])
  })
})

describe('browser draft keyring', () => {
  it('publishes only a verified key and retires it for its exact account', async () => {
    const code = generateBrowserDraftCode()
    const verify = vi.fn(async () => {
      expect(() => requireBrowserDraftKey('account-one')).toThrow('Unlock browser drafts')
    })
    try {
      await openBrowserDraftKey('account-one', code, ready, verify)
      expect(verify).toHaveBeenCalledOnce()
      const key = requireBrowserDraftKey('account-one')
      expect(() => requireBrowserDraftKey('account-two')).toThrow('Unlock browser drafts')
      const saved = await key.seal(binding, testDraft)
      retireBrowserDraftKey()
      await expect(key.unseal(binding, saved)).rejects.toThrow('access changed')
      expect(() => requireBrowserDraftKey('account-one')).toThrow('Unlock browser drafts')
    } finally {
      retireBrowserDraftKey()
    }
  })

  it('rejects late enrollment after retirement without publishing a key', async () => {
    let release!: () => void
    const enrolled = new Promise<void>(resolve => { release = resolve })
    let entered!: () => void
    const checking = new Promise<void>(resolve => { entered = resolve })
    const open = openBrowserDraftKey('account-one', generateBrowserDraftCode(), ready, async () => {
      entered()
      await enrolled
    })
    await checking
    retireBrowserDraftKey()
    release()
    await expect(open).rejects.toThrow('access changed')
    expect(() => requireBrowserDraftKey('account-one')).toThrow('Unlock browser drafts')
  })
})
