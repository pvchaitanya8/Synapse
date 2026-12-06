import { useEffect, useState } from 'react'
import { loadCollection, type Collection, type PropertyDefinition, type RollupDefinition } from '../platform/databank'
import Select from './ui/Select'

export default function DatabankRollupEditor({ property, fields, collection, onChange }: {
  property: PropertyDefinition; fields: PropertyDefinition[]; collection: Collection
  onChange: (value: RollupDefinition) => void
}) {
  const value = property.rollup ?? { version: 1, operator: 'count', relation_property_id: '' }
  const relation = fields.find(field => field.id === value.relation_property_id && field.kind === 'relation' && !field.target_kind)
  const [retry, setRetry] = useState(0)
  const scope = collection.vault_id + ':' + relation?.target_collection_id + ':' + retry
  const [loaded, setLoaded] = useState<{ scope: string; target: Collection | null; error: boolean } | null>(null)
  const target = loaded?.scope === scope ? loaded.target : null
  const error = loaded?.scope === scope && loaded.error
  useEffect(() => {
    if (!relation?.target_collection_id) return
    const controller = new AbortController()
    void loadCollection(collection.vault_id, relation.target_collection_id, controller.signal)
      .then(next => { if (!controller.signal.aborted) setLoaded({ scope, target: next, error: false }) })
      .catch(() => { if (!controller.signal.aborted) setLoaded({ scope, target: null, error: true }) })
    return () => controller.abort()
  }, [collection.vault_id, relation?.target_collection_id, scope])
  const targets = relation?.target_collection_id === collection.id ? fields : target?.properties ?? []
  const numeric = targets.filter(field => field.kind === 'number' || field.kind === 'rollup'
    || (field.kind === 'formula' && field.formula?.result_kind === 'number'))
  return <fieldset className="databank-rollup" aria-label={(property.name || 'Rollup') + ' calculation'}>
    <legend>Related record calculation</legend>
    <Select ariaLabel="Relation property" layer="dialog" value={value.relation_property_id} placeholder="Choose a Collection relation"
      options={[...(value.relation_property_id && !relation
        ? [{ value: value.relation_property_id, label: 'Previous relation unavailable', disabled: true }] : []),
        ...fields.filter(field => field.kind === 'relation' && !field.target_kind && field.target_collection_id)
          .map(field => ({ value: field.id, label: field.name || 'Unnamed relation' }))]}
      onValueChange={relation_property_id => onChange({ version: 1, operator: value.operator, relation_property_id })} />
    <Select ariaLabel="Rollup calculation" layer="dialog" value={value.operator}
      options={[{ value: 'count', label: 'Count related records' }, { value: 'sum', label: 'Sum' },
        { value: 'min', label: 'Minimum' }, { value: 'max', label: 'Maximum' }, { value: 'average', label: 'Average' }]}
      onValueChange={operator => onChange({ version: 1, relation_property_id: value.relation_property_id, operator,
        ...(operator !== 'count' && value.target_property_id ? { target_property_id: value.target_property_id } : {}) })} />
    {value.operator !== 'count' && <Select ariaLabel="Related number property" layer="dialog" value={value.target_property_id ?? ''}
      placeholder={error ? 'Related schema unavailable' : !target && relation?.target_collection_id !== collection.id ? 'Loading properties…' : 'Choose a number property'}
      options={[...(value.target_property_id && !numeric.some(field => field.id === value.target_property_id)
        ? [{ value: value.target_property_id, label: 'Previous property unavailable', disabled: true }] : []),
        ...numeric.map(field => ({ value: field.id, label: field.name || 'Unnamed property' }))]}
      onValueChange={target_property_id => onChange({ ...value, target_property_id })} />}
    {error && <p role="alert">Related properties could not be loaded. <button type="button" onClick={() => setRetry(current => current + 1)}>Retry properties</button></p>}
    <small>Calculated from currently accessible related records. Preview checks the current schema.</small>
  </fieldset>
}
