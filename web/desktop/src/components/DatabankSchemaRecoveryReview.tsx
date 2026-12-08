import { useEffect, useState } from 'react'
import { browserSessionGuard } from '../platform/browserSession'
import { listCollections, loadCollection, type Collection } from '../platform/databank'
import { compareDatabankSchema, mergeDatabankSchema, readDatabankSchemaForm, type DatabankSchemaFormValues } from '../platform/databankSchemaRecovery'
import { readDraft, type RecoveryDraft } from '../platform/drafts'
import type { RecoveryField } from '../platform/recoveryMerge'
import RecoveryComparison from './RecoveryComparison'
import DatabankSchemaForm from './DatabankSchemaForm'

export default function DatabankSchemaRecoveryReview({ draft, onBeforeLeave, onSubmitted, onDiscard }: {
  draft: RecoveryDraft; onBeforeLeave: (keep: (() => Promise<void>) | null) => void
  onSubmitted: (draft: RecoveryDraft) => Promise<void>; onDiscard: () => void
}) {
  const [collection, setCollection] = useState<Collection | null>(null)
  const [destinations, setDestinations] = useState<Collection[]>([])
  const [form, setForm] = useState<DatabankSchemaFormValues | null>(null)
  const [resumed, setResumed] = useState<DatabankSchemaFormValues | null>(null)
  const [fields, setFields] = useState<RecoveryField[]>([])
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const scope = draft.key + ':' + draft.generation + ':' + retry
  const [readScope, setReadScope] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const guard = browserSessionGuard()
    const current = () => { try { guard(); return !controller.signal.aborted } catch { return false } }
    void (async () => {
      const retained = await readDraft(draft.key)
      if (!current()) return
      if (!retained || retained.generation !== draft.generation) throw new Error('This draft changed. Close and reopen Recovery drafts.')
      const values = readDatabankSchemaForm(retained)
      const saved = await loadCollection(draft.vaultId, draft.entityId, controller.signal)
      const available = await listCollections(draft.vaultId, false, { signal: controller.signal })
      if (!current()) return
      setForm(values); setCollection(saved); setDestinations(available); setFields(compareDatabankSchema(values, saved)); setReadScope(scope)
    })().catch(failure => { if (current()) setError(failure instanceof Error ? failure.message : 'The schema could not be checked.') })
    return () => controller.abort()
  }, [draft.key, draft.generation, draft.entityId, draft.vaultId, scope])
  if (error && !resumed) return <section><p role="alert">{error}</p><button type="button" onClick={() => { setError(''); setRetry(value => value + 1) }}>Retry schema review</button></section>
  if (readScope !== scope || !collection || !form) return <p role="status">Checking current Collection schema…</p>
  if (resumed) return <DatabankSchemaForm collection={collection} destinations={destinations} saving={false}
    initial={resumed} previous={draft} registerNavigation={false} onBeforeLeave={onBeforeLeave}
    onSave={onSubmitted} />
  const labels = Object.fromEntries([...form.baseline.properties, ...collection.properties, ...form.properties]
    .map(property => [property.id, property.name || 'Unnamed property']))
  return <section>
    <p>This is an unsubmitted schema. Review saved and draft properties, then resume editing. A fresh preview is required before anything is saved.</p>
    {Object.keys(form.numericInputs).length > 0 && <details>
      <summary>Retained number input</summary>
      <ul>{Object.entries(form.numericInputs).map(([path, raw]) => <li key={path}>
        {labels[path.split(':')[0]] ?? 'Formula'}: <span style={{ whiteSpace: 'pre-wrap' }}>{raw || 'Blank'}</span>
      </li>)}</ul>
    </details>}
    {fields.some(field => field.conflict) && <RecoveryComparison fields={fields.filter(field => field.conflict)} fieldLabels={labels} busy={false} identity={draft.key}
      onChoice={(key, choice) => setFields(current => current.map(field => field.key === key ? { ...field, choice } : field))} />}
    <p>Compatible saved changes will be retained.</p>
    <div className="research-dialog-actions">
      <button type="button" disabled={fields.some(field => !field.choice)}
        onClick={() => { try { setResumed(mergeDatabankSchema(form, fields)) } catch (failure) { setError(failure instanceof Error ? failure.message : 'The schema could not be combined.') } }}>Resume schema draft</button>
      <button type="button" onClick={onDiscard}>Discard schema draft</button>
    </div>
  </section>
}
