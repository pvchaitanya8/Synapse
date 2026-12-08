import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useAuthStore } from '../store/authStore'
import { browserDraftLease, browserSessionGuard } from './browserSession'
import { DraftCheckpoint, type CheckpointState } from './draftCheckpoint'
import { useNavigationWork } from './navigationContext'
import { keepQuestCapture, newQuestCaptureIdentity, type QuestCaptureRecord, type QuestCaptureValues } from './questCaptureRecovery'
import { isDesktop } from './runtime'

export function useQuestCaptureCheckpoint(vaultId: string | null, values: QuestCaptureValues, composing: boolean, frozen: boolean, dirty: boolean, onLeave: () => void) {
  const userId = useAuthStore(state => state.user?.id)
  const navigation = useNavigationWork()
  const [editorId] = useState(() => `quest-capture-${crypto.randomUUID()}`)
  const [serial, setSerial] = useState(0)
  const [paused, setPaused] = useState(false)
  const [state, setState] = useState<CheckpointState>({ status: 'idle', error: null })
  const identity = useRef(newQuestCaptureIdentity())
  const owner = useRef<{ userId: string; vaultId: string } | null>(null)
  const checkpoint = useRef<DraftCheckpoint<QuestCaptureRecord> | null>(null)
  const signature = JSON.stringify(values)
  const ownerChanged = Boolean(owner.current && (owner.current.userId !== userId || owner.current.vaultId !== vaultId))

  useLayoutEffect(() => {
    if (isDesktop() || !userId || !vaultId || ownerChanged) return
    const lease = browserDraftLease()
    if (!lease || lease.userId !== userId) return
    const instance = new DraftCheckpoint<QuestCaptureRecord>(lease, null, (snapshot, previous, current) =>
      keepQuestCapture({ userId, vaultId, editorId, values: snapshot, previous, isCurrent: current, lease }))
    checkpoint.current = instance
    const stop = instance.subscribe(() => setState(instance.snapshot()))
    setState(instance.snapshot())
    const flush = () => { void instance.flush().catch(() => undefined) }
    const hidden = () => { if (document.hidden) flush() }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      stop(); instance.dispose()
      if (checkpoint.current === instance) checkpoint.current = null
      window.removeEventListener('pagehide', flush); document.removeEventListener('visibilitychange', hidden)
    }
  }, [userId, vaultId, editorId, serial, ownerChanged])

  useLayoutEffect(() => {
    const instance = checkpoint.current
    if (!instance || composing || frozen || paused || ownerChanged || !userId || !vaultId || (!dirty && !instance.hasStaged())) return
    owner.current ??= { userId, vaultId }
    instance.stage({ form: values, identity: identity.current }, signature)
  }, [values, signature, composing, frozen, paused, dirty, serial, ownerChanged, userId, vaultId])

  const keep = useCallback(async () => {
    if (ownerChanged) throw new Error('Open the original account and vault before keeping this capture.')
    if (composing) throw new Error('Finish composing the task title before leaving.')
    const instance = checkpoint.current
    if (!instance) throw new Error('Device draft storage is unavailable. Keep this tab open.')
    const guard = browserSessionGuard()
    await instance.flush(true)
    guard()
  }, [composing, ownerChanged])
  useLayoutEffect(() => {
    if (isDesktop() || !navigation || !dirty || !checkpoint.current) return
    const generation = `${serial}:${signature}:${composing}`
    navigation.set(editorId, { generation, label: 'Task capture', keep: async () => {
      await keep(); checkpoint.current?.seal(); navigation.remove(editorId, generation)
      owner.current = null; identity.current = newQuestCaptureIdentity(); setSerial(value => value + 1); onLeave()
    }, pause: setPaused })
    return () => navigation.remove(editorId, generation)
  }, [navigation, dirty, serial, signature, composing, editorId, keep, onLeave])

  const beforeSubmit = async () => {
    if (ownerChanged) throw new Error('Open the original account and vault before saving this capture.')
    if (!checkpoint.current) return null
    await keep()
    checkpoint.current?.seal()
    return identity.current
  }
  const acknowledge = async () => { await checkpoint.current?.discard() }
  const reset = () => {
    navigation?.remove(editorId); owner.current = null; identity.current = newQuestCaptureIdentity(); setSerial(value => value + 1)
  }
  return { state, paused: paused || ownerChanged, keep, beforeSubmit, acknowledge, reset, available: Boolean(checkpoint.current) }
}
