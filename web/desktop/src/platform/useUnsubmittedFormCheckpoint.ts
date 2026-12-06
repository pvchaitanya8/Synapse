import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useAuthStore } from '../store/authStore'
import { browserDraftLease, browserSessionGuard, type BrowserDraftLease } from './browserSession'
import type { CheckpointState, DraftCheckpoint } from './draftCheckpoint'
import { useNavigationWork } from './navigationContext'
import { isDesktop } from './runtime'

/** Shared local-only form lifecycle; domain variants own raw validation and creation identity. */
export function useUnsubmittedFormCheckpoint<T>(options: {
  vaultId: string | null; entityId?: string; values: T | null; composing: boolean; frozen: boolean; dirty: boolean
  label: string; prefix: string; onLeave: () => void
  registerNavigation?: boolean
  create: (lease: BrowserDraftLease, vaultId: string, editorId: string) => DraftCheckpoint<T>
  previous?: import('./drafts').RecoveryDraft | null
}) {
  const { vaultId, entityId, values, composing, frozen, dirty, label, prefix, onLeave, create } = options
  const userId = useAuthStore(state => state.user?.id)
  const sharedNavigation = useNavigationWork()
  const navigation = options.registerNavigation === false ? null : sharedNavigation
  const [editorBase] = useState(() => `${prefix}-${crypto.randomUUID()}`)
  const [serial, setSerial] = useState(0)
  const editorId = serial === 0 && options.previous?.editorId ? options.previous.editorId : `${editorBase}:${serial}`
  const [paused, setPaused] = useState(false)
  const [state, setState] = useState<CheckpointState>({ status: 'idle', error: null })
  const checkpoint = useRef<DraftCheckpoint<T> | null>(null)
  const submitted = useRef<DraftCheckpoint<T> | null>(null)
  const owner = useRef<{ userId: string; vaultId: string } | null>(null)
  const signature = JSON.stringify(values)
  const latestSignature = useRef(signature)
  latestSignature.current = signature
  const ownerChanged = Boolean(owner.current && (owner.current.userId !== userId || owner.current.vaultId !== vaultId))

  useLayoutEffect(() => {
    if (isDesktop() || !userId || !vaultId || !entityId || ownerChanged) return
    const lease = browserDraftLease()
    if (!lease || lease.userId !== userId) return
    const instance = create(lease, vaultId, editorId)
    checkpoint.current = instance
    const stop = instance.subscribe(() => setState(instance.snapshot()))
    setState(instance.snapshot())
    const flush = () => { void instance.flush().catch(() => undefined) }
    const hidden = () => { if (document.hidden) flush() }
    window.addEventListener('pagehide', flush); document.addEventListener('visibilitychange', hidden)
    return () => {
      stop(); instance.dispose()
      if (checkpoint.current === instance) checkpoint.current = null
      window.removeEventListener('pagehide', flush); document.removeEventListener('visibilitychange', hidden)
    }
  }, [userId, vaultId, entityId, editorId, serial, ownerChanged, create])

  useLayoutEffect(() => {
    const instance = checkpoint.current
    if (!instance || !values || composing || frozen || paused || ownerChanged || !userId || !vaultId
      || (!dirty && !instance.hasStaged())) return
    owner.current ??= { userId, vaultId }
    instance.stage(values, signature)
  }, [values, signature, composing, frozen, paused, ownerChanged, userId, vaultId, dirty, serial])

  const keep = useCallback(async () => {
    if (isDesktop()) return
    if (ownerChanged) throw new Error(`Open the original account and vault before keeping ${label.toLocaleLowerCase()}.`)
    if (composing) throw new Error('Finish composing the form before leaving.')
    if (!checkpoint.current) throw new Error('Device draft storage is unavailable. Keep this tab open.')
    const guard = browserSessionGuard()
    const instance = checkpoint.current
    const keepingSignature = latestSignature.current
    await instance.flush(true)
    guard()
    if (checkpoint.current !== instance || keepingSignature !== latestSignature.current) throw new Error('The form changed while keeping it. Review the current form before continuing.')
  }, [composing, ownerChanged, label])
  const reset = useCallback(() => {
    navigation?.remove(editorId); owner.current = null; setPaused(false); setSerial(value => value + 1)
  }, [navigation, editorId])
  useLayoutEffect(() => {
    if (isDesktop() || !navigation || !dirty || !checkpoint.current) return
    const generation = `${serial}:${signature}:${composing}`
    navigation.set(editorId, { generation, label,
      keep: async () => { await keep(); checkpoint.current?.seal(); reset(); onLeave() }, pause: setPaused })
    return () => navigation.remove(editorId, generation)
  }, [navigation, dirty, serial, signature, composing, editorId, keep, reset, onLeave, label])

  const beforeSubmit = async () => {
    const instance = checkpoint.current
    await keep()
    if (signature !== latestSignature.current || instance !== checkpoint.current) throw new Error('The form changed while keeping it. Review the latest values before saving.')
    instance?.seal()
    submitted.current = instance
    return values
  }
  const acknowledge = async () => {
    if (isDesktop()) return
    const instance = submitted.current
    if (!instance || instance !== checkpoint.current) throw new Error('The original form is no longer open. Review its recovery draft before finishing.')
    await instance.discard()
    if (submitted.current === instance) submitted.current = null
  }
  const close = async () => { if (dirty) await keep(); checkpoint.current?.seal(); reset(); onLeave() }
  const discard = async () => {
    if (!isDesktop()) {
      if (ownerChanged) throw new Error('Open the original account and vault before discarding this form.')
      const guard = browserSessionGuard()
      await checkpoint.current?.discard()
      guard()
    }
    reset(); onLeave()
  }
  return { state, paused: paused || ownerChanged, keep, beforeSubmit, acknowledge, reset, close, discard,
    transferred: (draft: import('./drafts').RecoveryDraft) => { checkpoint.current?.transferred(draft); submitted.current = null; reset() },
    resume: () => checkpoint.current?.resume(),
    retainedDraft: () => checkpoint.current?.retained ?? null }
}
