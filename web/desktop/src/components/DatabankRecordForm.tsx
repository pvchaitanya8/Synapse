import { useEffect, useState } from 'react'
import {
  inspectCaptureReference, listRelationOptions, loadRecordHistory, type Collection, type CollectionRecord, type PropertyDefinition,
  type CaptureDisposition, type CaptureReference, type FilingPreview,
  type PropertyValue, type PropertyValues, type RecordHistory,
} from '../platform/databank'

import { propertyLabels } from '../utils/databankProperties'
import DatabankComputedValue from './DatabankComputedValue'

function RelationInput({ property, value, vaultId, collectionId, onChange }: {
  property: PropertyDefinition; value: PropertyValue | undefined; vaultId: string; collectionId: string; onChange: (value: PropertyValue) => void
}) {
  const [choices, setChoices] = useState<{ id: string; title: string }[]>([])
  const [query, setQuery] = useState<{ after?: string } | null>(null)
  const [more, setMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)
  const target = property.id
  const reference = typeof value === 'string' ? value : ''
  const references = Array.isArray(value) ? value : reference ? [reference] : []
  useEffect(() => {
    if (!target || !query) return
    const controller = new AbortController()
    void listRelationOptions(vaultId, collectionId, target, { after: query.after, signal: controller.signal }).then(page => {
      if (controller.signal.aborted) return
      setChoices(previous => query.after ? [...previous, ...page] : page)
      setMore(page.length === 25)
      setError(false)
    }).catch(() => {
      if (!controller.signal.aborted) setError(true)
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [collectionId, query, target, vaultId])
  function read(after?: string) {
    setLoading(true)
    setQuery({ after })
  }
  return <div className="databank-relation-input">
    {!query ? <button type="button" onClick={() => read()}>{references.length ? 'Change linked item' : 'Choose linked item'}</button> : <>
      {property.multiple ? <fieldset aria-label={property.name} disabled={loading || error}>
        <legend>{references.length} selected · up to 64</legend>
        {choices.map(item => <label key={item.id} className="databank-multiple-toggle">
          <input type="checkbox" checked={references.includes(item.id)}
            disabled={!references.includes(item.id) && references.length >= 64}
            onChange={event => onChange(event.target.checked ? [...references, item.id] : references.filter(id => id !== item.id))} />
          {item.title}
        </label>)}
        {!loading && !choices.length && <p>No accessible link targets.</p>}
        {references.length > 0 && <button type="button" onClick={() => onChange(null)}>Clear all links</button>}
      </fieldset> : <select aria-label={property.name} value={reference} disabled={loading || error} onChange={event => onChange(event.target.value || null)}>
        <option value="">{loading ? 'Loading records…' : 'No linked item'}</option>
        {reference && !choices.some(record => record.id === reference) && <option value={reference} disabled>Currently linked</option>}
        {choices.map(record => <option key={record.id} value={record.id}>{record.title}</option>)}
      </select>}
      {error ? <button type="button" onClick={() => read(query.after)}>Retry loading links</button>
        : more && <button type="button" disabled={loading} onClick={() => read(choices.at(-1)?.id)}>More link targets</button>}
    </>}
  </div>
}

function PropertyInput({ property, value, vaultId, collectionId, onChange }: {
  property: PropertyDefinition; value: PropertyValue | undefined; vaultId: string; collectionId: string; onChange: (value: PropertyValue) => void
}) {
  if (property.kind === 'relation') return <RelationInput key={property.target_collection_id}
    property={property} value={value} vaultId={vaultId} collectionId={collectionId} onChange={onChange} />
  if (property.kind === 'select' || property.kind === 'checkbox') {
    const checked = property.kind === 'checkbox'
    return <select aria-label={property.name} value={value == null ? '' : String(value)} onChange={event => {
      const raw = event.target.value
      onChange(raw === '' ? null : checked ? raw === 'true' : raw)
    }}>
      <option value="">Unset</option>
      {checked ? <><option value="true">Checked</option><option value="false">Unchecked</option></> :
        property.options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
    </select>
  }
  return <input aria-label={property.name} type={property.kind} step={property.kind === 'number' ? 'any' : undefined}
    maxLength={property.kind === 'text' ? 16_000 : undefined} value={typeof value === 'boolean' || Array.isArray(value) ? '' : value ?? ''}
    onChange={event => {
      const raw = event.target.value
      onChange(property.kind === 'number' ? (raw ? Number(raw) : null) : (raw || null))
    }} />
}

function SourceCapture({ collection, recordId, onOpen }: {
  collection: Collection; recordId: string; onOpen: (id: string) => void
}) {
  const [reference, setReference] = useState<CaptureReference | null>(null)
  const [request, setRequest] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)
  useEffect(() => {
    if (request === 0) return
    const controller = new AbortController()
    void inspectCaptureReference(collection.vault_id, collection.id, recordId, controller.signal).then(next => {
      if (!controller.signal.aborted) { setReference(next); setError(false) }
    }).catch(() => { if (!controller.signal.aborted) setError(true) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [collection.id, collection.vault_id, recordId, request])
  return <section className="databank-source" aria-label="Capture source">
    {!reference && <button type="button" disabled={loading} onClick={() => {
      setLoading(true)
      setRequest(current => current + 1)
    }}>{loading ? 'Checking source…' : 'Inspect source Capture'}</button>}
    {error && <p role="alert">The source reference could not be loaded.</p>}
    {reference && <div>
      <strong>{reference.title?.trim() || 'Source Capture'}</strong>
      <p>{reference.disposition === 'archive' ? 'Archived when filed.' : 'Kept when filed.'}</p>
      {reference.available ? <button type="button" onClick={() => onOpen(reference.capture_id)}>Open source Capture</button>
        : <p>The original is unavailable in this Vault.</p>}
    </div>}
  </section>
}

export function RecordPropertyForm({ collection, record, filing, saving, onSave, onOpenCapture }: {
  collection: Collection
  record?: CollectionRecord
  filing?: FilingPreview
  saving: boolean
  onSave: (title: string, values: PropertyValues, proposal?: { body: string | null; disposition: CaptureDisposition }) => void
  onOpenCapture?: (id: string) => void
}) {
  const [title, setTitle] = useState(record?.title ?? (filing ? filing.title.trim() || 'Untitled Capture' : ''))
  const [body, setBody] = useState(filing?.body ?? '')
  const [disposition, setDisposition] = useState<CaptureDisposition>('keep')
  const [changes, setChanges] = useState<PropertyValues>({})
  const [history, setHistory] = useState<RecordHistory | null>(null)
  const [historyError, setHistoryError] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyRequest, setHistoryRequest] = useState<{ before?: number } | null>(null)

  useEffect(() => {
    if (!historyRequest || !record) return
    const controller = new AbortController()
    void loadRecordHistory(collection.vault_id, collection.id, record.id, historyRequest.before, controller.signal).then(page => {
      if (!controller.signal.aborted) {
        setHistory(previous => ({ values: [...(previous?.values ?? []), ...page.values], before: page.before }))
        setHistoryError(false)
      }
    }).catch(() => {
      if (!controller.signal.aborted) setHistoryError(true)
    }).finally(() => {
      if (!controller.signal.aborted) setHistoryLoading(false)
    })
    return () => controller.abort()
  }, [collection.id, collection.vault_id, historyRequest, record])

  return <form className="databank-form" onSubmit={event => {
    event.preventDefault()
    if (title.trim() && !saving) onSave(title.trim(), changes, filing ? {
      body: body === filing.body ? null : body, disposition,
    } : undefined)
  }}>
    {!record && <label>Record title<input autoComplete="off" value={title} onChange={event => setTitle(event.target.value)}
      required maxLength={200} placeholder="Name this record" /></label>}
    {filing && <>
      <label>Record content<textarea value={body} maxLength={80_000} onChange={event => setBody(event.target.value)} /></label>
      <fieldset className="databank-filing-disposition" disabled={saving}>
        <legend>Original Capture</legend>
        <label><input type="radio" name="capture-disposition" checked={disposition === 'keep'}
          onChange={() => setDisposition('keep')} />Keep in inbox</label>
        <label><input type="radio" name="capture-disposition" checked={disposition === 'archive'}
          onChange={() => setDisposition('archive')} />Archive as filed</label>
      </fieldset>
    </>}
    <fieldset disabled={saving} className="databank-property-fields">
      <legend>Properties</legend>
      {collection.properties.length === 0 && <p>This Collection has no properties. You can add fields under Edit schema.</p>}
      {collection.properties.map(property => <div className="databank-property-field" key={property.id}>
        <span>{property.name}<small>{propertyLabels[property.kind]}</small></span>
        <div>
          {property.kind === 'formula' || property.kind === 'rollup'
            ? <DatabankComputedValue property={property} reading={record?.computed?.[property.id]} explain />
            : <PropertyInput property={property} vaultId={collection.vault_id} collectionId={collection.id}
            value={Object.hasOwn(changes, property.id) ? changes[property.id] : record?.values[property.id]}
            onChange={value => setChanges(previous => ({ ...previous, [property.id]: value }))} />}
          {property.multiple && record?.unavailable_relations.includes(property.id) && <small>Changing this field also replaces its unavailable links.</small>}
          {record?.unavailable_relations.includes(property.id) && <button type="button"
            onClick={() => setChanges(previous => ({ ...previous, [property.id]: null }))}>
            {property.multiple ? 'Remove all ' + property.name + ' links' : 'Remove unavailable ' + property.name}
          </button>}
        </div>
      </div>)}
    </fieldset>
    {record?.has_capture_source && onOpenCapture && <SourceCapture collection={collection}
      recordId={record.id} onOpen={onOpenCapture} />}
    {Boolean(record?.historical_value_count) && <section aria-label="Preserved values">
      {history && <ul className="databank-history">{history.values.map((value, index) =>
        <li key={index}><strong>{value.property_name}</strong><span>{value.unavailable ? 'Link unavailable' : value.kind === 'relation' ? 'Linked record' : String(value.value ?? 'Unset')}</span></li>)}</ul>}
      {historyError && <p role="alert">Preserved values could not be loaded.</p>}
      {(!history || history.before !== null) && <button type="button" disabled={historyLoading} onClick={() => {
        setHistoryLoading(true)
        setHistoryRequest({ before: history?.before ?? undefined })
      }}>{historyLoading ? 'Loading…' : history ? 'Load older values' : 'Review preserved values'}</button>}
    </section>}
    <div className="databank-form-actions">
      <button className="databank-primary" type="submit" disabled={saving || !title.trim() || Boolean(record && !Object.keys(changes).length)}>
        {saving ? 'Saving…' : record ? 'Save properties' : filing ? 'Confirm filing' : 'Create record'}
      </button>
    </div>
  </form>
}
