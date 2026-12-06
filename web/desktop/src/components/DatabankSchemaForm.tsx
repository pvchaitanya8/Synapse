import { useCallback, useEffect, useRef, useState } from 'react'
import { Plus, Trash2 } from './ui/icons'
import Select from './ui/Select'
import { propertyLabels } from '../utils/databankProperties'
import { previewCollectionSchema, stageDatabankChange, type Collection, type PropertyDefinition, type PropertyKind, type SchemaReview } from '../platform/databank'
import { DatabankSchemaCheckpoint, boundedFormulaExpression, numericLiteral, type DatabankSchemaFormValues } from '../platform/databankSchemaRecovery'
import { useUnsubmittedFormCheckpoint } from '../platform/useUnsubmittedFormCheckpoint'
import type { RecoveryDraft } from '../platform/drafts'
import { equalRecoveryValue } from '../platform/recoveryMerge'
import { browserSessionGuard, type BrowserDraftLease } from '../platform/browserSession'
import DatabankFormulaEditor from './DatabankFormulaEditor'
import DatabankRollupEditor from './DatabankRollupEditor'
import '../styles/sapphire.css'
import '../styles/databank.css'

const kinds = Object.keys(propertyLabels) as PropertyKind[]
export default function DatabankSchemaForm({ collection, destinations, saving, onSave, initial, previous,
  onBeforeLeave, onClose = () => undefined, registerNavigation = true }: {
  collection: Collection; destinations: Collection[]; saving: boolean
  onSave: (draft: RecoveryDraft) => Promise<void>
  initial?: DatabankSchemaFormValues; previous?: RecoveryDraft
  onBeforeLeave?: (keep: (() => Promise<void>) | null) => void
  onClose?: () => void; registerNavigation?: boolean
}) {
  const [values, setValues] = useState<DatabankSchemaFormValues>(() => initial ?? {
    baseline: structuredClone(collection), properties: structuredClone(collection.properties), numericInputs: {},
  })
  const [review, setReview] = useState<SchemaReview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [composing, setComposing] = useState(false)
  const request = useRef<AbortController | null>(null)
  const formElement = useRef<HTMLFormElement>(null)
  const errorElement = useRef<HTMLParagraphElement>(null)
  const writing = useRef(false)
  const properties = values.properties
  const create = useCallback((lease: BrowserDraftLease, vaultId: string, editorId: string) =>
    new DatabankSchemaCheckpoint(lease, vaultId, previous ?? null, editorId), [previous])
  const dirty = !equalRecoveryValue(properties, values.baseline.properties) || Object.keys(values.numericInputs).length > 0
  const checkpoint = useUnsubmittedFormCheckpoint({ vaultId: collection.vault_id, entityId: collection.id,
    values, dirty, composing, frozen: busy || saving || submitted, label: 'Collection schema', prefix: 'databank-schema',
    onLeave: onClose, create, previous, registerNavigation })
  const blocked = busy || saving || submitted || checkpoint.paused
  const keep = checkpoint.keep
  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => {
    if (!error) return
    const invalid = formElement.current?.querySelector<HTMLElement>('[aria-invalid="true"]')
    ;(invalid ?? errorElement.current)?.focus()
  }, [error])
  useEffect(() => {
    onBeforeLeave?.(async () => {
      if (writing.current) throw new Error('Wait for the schema review to finish.')
      if (!submitted && dirty) await keep()
    })
    return () => onBeforeLeave?.(null)
  }, [onBeforeLeave, submitted, dirty, keep])
  function update(change: (current: DatabankSchemaFormValues) => DatabankSchemaFormValues) {
    if (writing.current || saving || submitted || checkpoint.paused) return
    setReview(null); setError(null); setValues(change)
  }
  function patch(id: string, partial: Partial<PropertyDefinition>) {
    update(current => ({ ...current, properties: current.properties.map(item => item.id === id ? { ...item, ...partial } : item) }))
  }
  function changeKind(id: string, kind: PropertyKind) {
    update(current => ({ ...current,
      numericInputs: Object.fromEntries(Object.entries(current.numericInputs).filter(([key]) => !key.startsWith(id + ':'))),
      properties: current.properties.map(item => item.id !== id ? item : {
        id: item.id, name: item.name, kind, options: [], target_collection_id: null,
        ...(kind === 'formula' ? { formula: { version: 1, result_kind: 'number', expression: { op: 'constant', value: 0 } } } : {}),
        ...(kind === 'rollup' ? { rollup: { version: 1, relation_property_id: '', operator: 'count' } } : {}),
      }),
    }))
  }
  async function submit() {
    if (writing.current || blocked || composing || !dirty) return
    if (Object.values(values.numericInputs).some(raw => numericLiteral(raw) === null)) {
      setError('Correct each number before previewing. Your original input is kept.'); return
    }
    if (properties.some(property => !property.name.trim()
      || (property.kind === 'select' && property.options.some(option => !option.label.trim())))) {
      setError('Name each property and option before previewing.'); return
    }
    writing.current = true; setBusy(true); setError(null)
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    const guard = browserSessionGuard()
    const current = () => { try { guard(); return !controller.signal.aborted } catch { return false } }
    try {
      if (!review) {
        await checkpoint.keep()
        const result = await previewCollectionSchema(collection.vault_id, collection.id, collection.revision, properties, controller.signal)
        if (current()) setReview(result)
      } else {
        await checkpoint.beforeSubmit()
        const source = checkpoint.retainedDraft()
        if (!source) throw new Error('Keep the schema draft before applying changes.')
        const staged = await stageDatabankChange(collection.vault_id, collection.id, collection.id, 'schema',
          collection.name, { expected_revision: collection.revision, properties, review_fingerprint: review.review_fingerprint }, source)
        if (!current()) return
        setSubmitted(true)
        checkpoint.transferred(source)
        await onSave(staged)
      }
    } catch (failure) {
      if (current()) {
        try { checkpoint.resume() } catch { return }
        setError(failure instanceof Error ? failure.message : 'The schema could not be reviewed. Your draft remains available.')
      }
    } finally {
      writing.current = false
      if (current()) setBusy(false)
    }
  }
  return <form ref={formElement} noValidate className="sapphire databank-form databank-schema-editor" onCompositionStart={() => setComposing(true)}
    onCompositionEnd={() => setComposing(false)} onSubmit={event => { event.preventDefault(); void submit() }}>
    <fieldset className="databank-schema-fields" aria-label="Collection properties" disabled={blocked}>
      {properties.map(property => <div key={property.id} className="databank-schema-property" role="group" aria-label={property.name || 'Unnamed property'}>
        <label>Property name<input required maxLength={160} value={property.name}
          aria-invalid={Boolean(error && !property.name.trim()) || undefined}
          onChange={event => patch(property.id, { name: event.target.value })} /></label>
        <label>Type<Select ariaLabel="Type" layer="dialog" value={property.kind}
          options={kinds.map(kind => ({ value: kind, label: propertyLabels[kind] }))}
          disabled={blocked} onValueChange={kind => changeKind(property.id, kind)} /></label>
        <button type="button" aria-label={'Remove ' + (property.name || 'property')} onClick={() => update(current => ({
          ...current, properties: current.properties.filter(item => item.id !== property.id),
          numericInputs: Object.fromEntries(Object.entries(current.numericInputs).filter(([key]) => !key.startsWith(property.id + ':'))),
        }))}><Trash2 size={16} /></button>
        {property.kind === 'relation' && <div className="databank-schema-detail">
          <label>Link target<Select ariaLabel="Link target" layer="dialog" value={property.target_kind ?? 'record'}
            options={[{ value: 'record', label: 'Collection records' }, { value: 'page', label: 'Pages in this Vault' }, { value: 'canvas', label: 'Canvases in this Vault' }]}
            onValueChange={kind => patch(property.id, { target_kind: kind === 'record' ? null : kind, target_collection_id: null })} /></label>
          {!property.target_kind && <label>Destination Collection<Select ariaLabel="Destination Collection" layer="dialog"
            value={property.target_collection_id ?? ''} options={destinations.map(item => ({ value: item.id, label: item.name }))}
            onValueChange={target_collection_id => patch(property.id, { target_collection_id })} /></label>}
          <label className="databank-multiple-toggle"><input type="checkbox" checked={property.multiple ?? false}
            onChange={event => patch(property.id, { multiple: event.target.checked })} />Allow multiple linked items</label>
        </div>}
        {property.kind === 'formula' && property.formula && <div className="databank-schema-detail">
          <Select ariaLabel="Formula result type" layer="dialog" value={property.formula.result_kind}
            options={[{ value: 'number', label: 'Number result' }, { value: 'checkbox', label: 'Checkbox result' }]}
            onValueChange={result_kind => patch(property.id, { formula: { ...property.formula!, result_kind } })} />
          <DatabankFormulaEditor value={property.formula.expression} path={property.id + ':root'} label="Expression"
            fields={properties.filter(field => field.id !== property.id && (field.kind === 'number' || field.kind === 'checkbox' || field.kind === 'formula' || field.kind === 'rollup'))}
            numericInputs={values.numericInputs} onChange={(expression, raw, clearPath) => {
              if (!boundedFormulaExpression(expression)) { setError('Use a calculation with at most 128 parts and 16 levels.'); return }
              update(current => ({ ...current, numericInputs: {
                ...Object.fromEntries(Object.entries(current.numericInputs).filter(([key]) => !clearPath || !(key === clearPath || key.startsWith(clearPath + '.')))),
                ...(raw ? { [raw.key]: raw.value } : {}),
              }, properties: current.properties.map(item => item.id !== property.id ? item : {
                ...item, formula: { version: 1, result_kind: item.formula?.result_kind ?? 'number', expression },
              }) }))
            }} />
        </div>}
        {property.kind === 'rollup' && <div className="databank-schema-detail">
          <DatabankRollupEditor property={property} fields={properties} collection={collection}
            onChange={rollup => patch(property.id, { rollup })} />
        </div>}
        {property.kind === 'select' && <div className="databank-schema-detail">
          {property.options.map(option => <div className="databank-schema-option" key={option.id}>
            <label>Option label<input maxLength={160} required value={option.label} aria-invalid={Boolean(error && !option.label.trim()) || undefined} onChange={event => patch(property.id,
              { options: property.options.map(item => item.id === option.id ? { ...item, label: event.target.value } : item) })} /></label>
            <button type="button" aria-label={'Remove option ' + option.label} onClick={() => patch(property.id,
              { options: property.options.filter(item => item.id !== option.id) })}><Trash2 size={16} /></button>
          </div>)}
          <button type="button" disabled={property.options.length >= 64} onClick={() => patch(property.id,
            { options: [...property.options, { id: crypto.randomUUID(), label: '' }] })}><Plus size={15} />Add option</button>
        </div>}
      </div>)}
      <button type="button" disabled={properties.length >= 64} onClick={() => update(current => ({
        ...current, properties: [...current.properties, { id: crypto.randomUUID(), name: '', kind: 'text', options: [], target_collection_id: null }],
      }))}><Plus size={15} />Add property</button>
    </fieldset>
    {review && <div className="databank-feedback" role="status">
      <strong>{review.affected_records} affected {review.affected_records === 1 ? 'record' : 'records'}</strong>
      <span>{review.converted_values} converted · {review.preserved_values} kept for review</span>
    </div>}
    <p aria-live="polite">{submitted ? 'Submitted. Check the original save in Recovery drafts if its acknowledgment is missing.'
      : checkpoint.state.status === 'kept' ? 'Unsubmitted schema kept on this device.'
        : checkpoint.state.status === 'pending' ? 'Keeping schema draft…' : ''}</p>
    {(error || checkpoint.state.error) && <p ref={errorElement} tabIndex={-1} role="alert" className="databank-error">{error ?? checkpoint.state.error}</p>}
    <div className="databank-form-actions"><button className="databank-primary" type="submit" disabled={blocked || !dirty || composing}>
      {busy ? 'Reviewing…' : review ? 'Apply reviewed schema' : 'Preview changes'}
    </button></div>
  </form>
}
