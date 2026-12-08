import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useAuthStore } from '../store/authStore'
import { useQuestStore } from '../store/questStore'
import type { Quest } from '../types/workspace'
import { browserDraftLease, type BrowserDraftLease } from './browserSession'
import type { CheckpointState } from './draftCheckpoint'
import { useNavigationWork } from './navigationContext'
import { QuestTextCheckpoints, type TrackedQuestText } from './questTextRecovery'
import { isDesktop } from './runtime'
import { questDetailPayload, questDetailValues, submittedQuestDetails, validateQuestDetails, type QuestDetailValues } from './questDetailValues'

type PendingText = { baseline: Quest; values: QuestDetailValues; generation: string }
const tracked = (pending: PendingText): TrackedQuestText => ({ generation: pending.generation, edit: {
  entityType: 'quest', baseline: { ...pending.baseline }, payload: questDetailPayload(pending.baseline, pending.values),
} })

/** Text owns the revision first edited, never a background refresh's revision. */
export function useQuestTextEditor(quest: Quest | null) {
  const userId = useAuthStore(state => state.user?.id)
  const navigation = useNavigationWork()
  const [editorId] = useState(() => `quest-text-${crypto.randomUUID()}`)
  const pending = useRef<PendingText | null>(null)
  const [edit, setEdit] = useState<PendingText | null>(null)
  const [state, setState] = useState<CheckpointState>({ status: 'idle', error: null })
  const [error, setError] = useState<string | null>(null)
  const [errorField, setErrorField] = useState<keyof QuestDetailValues | null>(null)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [paused, setPaused] = useState(false)
  const composing = useRef(false)
  const running = useRef(false)
  const alive = useRef(false)
  const owner = useRef<{ checkpoint: QuestTextCheckpoints; lease: BrowserDraftLease } | null>(null)
  const questId = quest?.id
  const vaultId = quest?.vault_id

  useLayoutEffect(() => {
    alive.current = true
    const lease = isDesktop() ? null : browserDraftLease()
    if (questId && vaultId && lease && lease.userId === userId) {
      const checkpoint = new QuestTextCheckpoints(lease, vaultId, questId)
      owner.current = { checkpoint, lease }
      const stop = checkpoint.subscribe(() => { if (alive.current) setState(checkpoint.snapshot()) })
      return () => { alive.current = false; stop(); checkpoint.dispose(); owner.current = null }
    }
    return () => { alive.current = false; owner.current = null }
  }, [questId, vaultId, userId])

  const keep = useCallback(async () => {
    const selected = pending.current
    if (!selected) return
    if (composing.current) throw new Error('Finish composing your task details before leaving.')
    const current = owner.current
    if (!current) throw new Error('Device draft storage is unavailable. Keep this tab open.')
    await current.checkpoint.keep([tracked(selected)])
    if (pending.current?.generation !== selected.generation) throw new Error('Your task changed. Review the latest edits before leaving.')
  }, [])

  useLayoutEffect(() => {
    if (!edit || !navigation || isDesktop()) return
    navigation.set(editorId, { generation: edit.generation, label: 'Task details', keep,
      pause: value => { setPaused(value) } })
    return () => navigation.remove(editorId, edit.generation)
  }, [navigation, edit, editorId, keep])

  const change = <K extends keyof QuestDetailValues>(field: K, value: QuestDetailValues[K]) => {
    if (!quest || paused || navigation?.blocked || (!isDesktop() && !owner.current?.lease.isCurrent())) return
    const previous = pending.current
    const selected: PendingText = { baseline: previous?.baseline ?? structuredClone(quest),
      values: { ...(previous?.values ?? questDetailValues(quest)), [field]: value },
      generation: crypto.randomUUID() }
    pending.current = selected; setEdit(selected); setError(null); setErrorField(null); setSaved(false)
    if (!composing.current) owner.current?.checkpoint.stage(tracked(selected))
  }
  const finishComposition = () => {
    composing.current = false
    if (pending.current) owner.current?.checkpoint.stage(tracked(pending.current))
  }
  const save = async () => {
    const selected = pending.current
    if (!quest || !selected || running.current || composing.current || paused || navigation?.blocked) return
    const failure = validateQuestDetails(selected.baseline, selected.values)
    if (failure) { setError(failure.message); setErrorField(failure.field); return }
    running.current = true; setSaving(true); setError(null); setErrorField(null)
    const currentOwner = owner.current
    let submitted = false
    try {
      if (!isDesktop()) await keep()
      const source = !isDesktop() ? currentOwner?.checkpoint.retainedForSubmission('quest', quest.id, selected.generation) : undefined
      submitted = true
      const update = useQuestStore.getState().updateQuest
      const saved = source
        ? await update(submittedQuestDetails(selected.baseline, selected.values), selected.baseline, source)
        : await update(submittedQuestDetails(selected.baseline, selected.values), selected.baseline)
      if (!alive.current || (currentOwner && !currentOwner.lease.isCurrent())) return
      if (pending.current?.generation === selected.generation) {
        pending.current = null; setEdit(null); setSaved(true); navigation?.remove(editorId, selected.generation)
        await currentOwner?.checkpoint.acknowledge('quest', quest.id, selected.generation)
      } else if (pending.current) {
        // Only our acknowledged version can rebase typing made while this save ran.
        const next = { ...pending.current, baseline: saved, generation: crypto.randomUUID() }
        pending.current = next; setEdit(next); currentOwner?.checkpoint.stage(tracked(next))
      }
    } catch (failure) {
      if (alive.current && (!currentOwner || currentOwner.lease.isCurrent())) {
        const message = failure instanceof Error || failure instanceof DOMException
          ? failure.message : submitted ? 'Could not save task details.' : 'Could not retain task details on this device. Keep this tab open.'
        setError(!isDesktop() && submitted
          ? `${message} Task details are not confirmed saved. Retry unchanged, or review Recovery drafts before making a new edit.`
          : message)
      }
    } finally {
      running.current = false
      if (alive.current && (!currentOwner || currentOwner.lease.isCurrent())) setSaving(false)
    }
  }
  return { values: edit?.values ?? questDetailValues(quest),
    dirty: Boolean(edit), state, error, errorField, saving, saved, paused, change, save, keep,
    beginComposition: () => { composing.current = true }, finishComposition,
    retryStorage: () => owner.current?.checkpoint.retry() }
}
