import { invoke } from '@tauri-apps/api/core'

export type ProtectionReference = { operation: string; intent_sha256: string }
export type NativeProtectionState =
  | { status: 'uninitialized' | 'blocked' }
  | { status: 'configured'; locked: boolean }
  | { status: 'interrupted'; reference: ProtectionReference }

export const NATIVE_PROTECTION_CHANGED = 'synapse-native-protection-changed'
export function notifyNativeProtectionChanged(source?: 'pin-change' | 'pin-change-complete' | 'pin-setup') {
  window.dispatchEvent(new CustomEvent(NATIVE_PROTECTION_CHANGED, { detail: source }))
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// An unavailable or unfamiliar native result never authorizes fresh setup.
export async function readNativeProtection(): Promise<NativeProtectionState> {
  try {
    const result: unknown = await invoke('get_crypto_protection_state')
    if (!record(result)) return { status: 'blocked' }
    if ((result.status === 'uninitialized' || result.status === 'blocked')
      && Object.keys(result).length === 1) return { status: result.status }
    if (result.status === 'configured' && typeof result.locked === 'boolean' && Object.keys(result).length === 2) {
      return { status: 'configured', locked: result.locked }
    }
    if (result.status === 'interrupted' && Object.keys(result).length === 2 && record(result.reference)) {
      const reference = result.reference
      if (Object.keys(reference).length === 2 && typeof reference.operation === 'string'
        && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(reference.operation)
        && typeof reference.intent_sha256 === 'string' && /^[0-9a-f]{64}$/.test(reference.intent_sha256)) {
        return { status: 'interrupted', reference: { operation: reference.operation, intent_sha256: reference.intent_sha256 } }
      }
    }
  } catch { /* Keep inaccessible protection distinct from absent protection. */ }
  return { status: 'blocked' }
}
