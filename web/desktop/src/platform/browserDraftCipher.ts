/**
 * Authenticated browser draft storage. The user-held recovery code is independent
 * of the server credential. Callers own enrollment, authority and transactions.
 */
const FORMAT = 1
const CODE_BYTES = 32
const IV_BYTES = 12
const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

export interface BrowserDraftEnvelope {
  format: typeof FORMAT
  iv: Uint8Array<ArrayBuffer>
  ciphertext: ArrayBuffer
}

export type BrowserDraftBinding =
  | { kind: 'enrollment' }
  | { kind: 'draft'; key: string; generation: string | null; pendingOperationId: string | null }

export interface BrowserDraftSealer {
  seal(binding: BrowserDraftBinding, value: Record<string, unknown>): Promise<BrowserDraftEnvelope>
}

function additionalData(accountId: string, binding: BrowserDraftBinding) {
  const header = ['synapse.browser-draft', FORMAT, accountId, binding.kind]
  if (binding.kind === 'enrollment') return textEncoder.encode(JSON.stringify(header))
  return textEncoder.encode(JSON.stringify([...header, binding.key, binding.generation, binding.pendingOperationId]))
}

export function generateBrowserDraftCode(): string {
  const material = crypto.getRandomValues(new Uint8Array(CODE_BYTES))
  try {
    return Array.from(material, byte => byte.toString(16).padStart(2, '0')).join('')
  } finally {
    material.fill(0)
  }
}

export async function openBrowserDraftCipher(accountId: string, recoveryCode: string, assertCurrent: () => void) {
  const code = recoveryCode.trim().toLowerCase()
  if (!accountId || !/^[0-9a-f]{64}$/.test(code)) throw new Error('Enter the saved browser draft key.')
  assertCurrent()
  const material = new Uint8Array(CODE_BYTES)
  for (let index = 0; index < material.length; index++) {
    material[index] = Number.parseInt(code.slice(index * 2, index * 2 + 2), 16)
  }
  let source: CryptoKey
  try {
    source = await crypto.subtle.importKey('raw', material, 'HKDF', false, ['deriveKey'])
  } finally {
    material.fill(0)
  }
  assertCurrent()
  const derivation = {
    name: 'HKDF' as const,
    hash: 'SHA-256',
    salt: textEncoder.encode(accountId),
    info: textEncoder.encode('Synapse browser draft custody v1'),
  }
  const target = { name: 'AES-GCM', length: 256 }
  const [encryptKey, decryptKey] = await Promise.all([
    crypto.subtle.deriveKey(derivation, source, target, false, ['encrypt']),
    crypto.subtle.deriveKey(derivation, source, target, false, ['decrypt']),
  ])
  assertCurrent()

  function algorithm(iv: Uint8Array<ArrayBuffer>, binding: BrowserDraftBinding) {
    return { name: 'AES-GCM', iv, additionalData: additionalData(accountId, binding), tagLength: 128 }
  }

  const sealer = (onlyWhile: () => void, key: CryptoKey): BrowserDraftSealer => ({
    async seal(binding, value) {
      onlyWhile()
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
      const bytes = textEncoder.encode(JSON.stringify(value))
      try {
        const ciphertext = await crypto.subtle.encrypt(algorithm(iv, binding), key, bytes)
        onlyWhile()
        return { format: FORMAT, iv, ciphertext }
      } finally {
        bytes.fill(0)
      }
    },
  })
  return {
    ...sealer(assertCurrent, encryptKey),
    retainWriteOnly(onlyWhile: () => void) {
      assertCurrent()
      return sealer(onlyWhile, encryptKey)
    },
    async unseal(binding: BrowserDraftBinding, envelope: BrowserDraftEnvelope): Promise<unknown> {
      assertCurrent()
      if (envelope.format !== FORMAT || envelope.iv.byteLength !== IV_BYTES) {
        throw new Error('This browser draft format is unsupported.')
      }
      const clear = new Uint8Array(await crypto.subtle.decrypt(algorithm(envelope.iv, binding), decryptKey, envelope.ciphertext))
      try {
        assertCurrent()
        return JSON.parse(textDecoder.decode(clear)) as unknown
      } finally {
        clear.fill(0)
      }
    },
  }
}

export type BrowserDraftCipher = Awaited<ReturnType<typeof openBrowserDraftCipher>>
