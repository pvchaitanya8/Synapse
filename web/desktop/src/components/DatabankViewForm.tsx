import { useState } from 'react'
import type { Collection, PropertyDefinition, PropertyValue, SavedCollectionView, ViewConfiguration, ViewFilter, ViewSort } from '../platform/databank'

const editableKinds = ['text', 'number', 'date', 'select', 'checkbox']
function comparable(property: PropertyDefinition): PropertyDefinition {
  return property.kind === 'formula' ? { ...property, kind: property.formula?.result_kind ?? 'number' }
    : property.kind === 'rollup' ? { ...property, kind: 'number' } : property
}
const filterLabels: Record<ViewFilter['operator'], string> = {
  equals: 'Equals', contains: 'Contains', greater: 'Greater than', less: 'Less than', empty: 'Is empty',
}
const baseConfig: ViewConfiguration = { layout: 'table', group_property_id: null, date_property_id: null, sort: { property_id: null, direction: 'asc' }, filters: [] }
const layouts: Record<ViewConfiguration['layout'], string> = { table: 'Table', board: 'Board', calendar: 'Calendar' }

function FilterOperand({ property, value, onChange }: {
  property: PropertyDefinition; value: PropertyValue; onChange: (value: PropertyValue) => void
}) {
  if (property.kind === 'select' || property.kind === 'checkbox') return <select aria-label="Match value" value={value === null ? '' : String(value)} required
    onChange={event => onChange(event.target.value === '' ? null : property.kind === 'checkbox' ? event.target.value === 'true' : event.target.value)}>
    <option value="">Choose a value</option>
    {property.kind === 'select' && value !== null && !property.options.some(option => option.id === value)
      && <option value={String(value)} disabled>Previous option unavailable</option>}
    {property.kind === 'checkbox' ? <><option value="true">Checked</option><option value="false">Unchecked</option></>
      : property.options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
  </select>
  return <input required type={property.kind} step={property.kind === 'number' ? 'any' : undefined} value={typeof value === 'boolean' ? '' : value ?? ''}
    onChange={event => {
      const raw = event.target.value
      onChange(raw === '' ? null : property.kind === 'number' ? Number(raw) : raw)
    }} />
}

function FilterConditions({ filters, fields, onChange, grouped = false }: {
  filters: ViewFilter[]; fields: PropertyDefinition[]; onChange: (filters: ViewFilter[]) => void; grouped?: boolean
}) {
  function update(index: number, patch: Partial<ViewFilter>) {
    onChange(filters.map((filter, position) => position === index ? { ...filter, ...patch } : filter))
  }
  return <div className="databank-view-filters">
    {filters.map((filter, index) => {
      const property = fields.find(item => item.id === filter.property_id)
      const allowed = (Object.keys(filterLabels) as ViewFilter['operator'][]).filter(key => key === 'equals' || key === 'empty'
        || (key === 'contains' && property?.kind === 'text')
        || ((key === 'greater' || key === 'less') && (property?.kind === 'number' || property?.kind === 'date')))
      return <div key={index} className="databank-view-filter">
        <label>Filter property<select aria-label="Filter property" required value={filter.property_id} onChange={event => update(index, {
          property_id: event.target.value, operator: 'equals', value: null,
        })}>
          <option value="">Choose a property</option>
          {filter.property_id && !property && <option value={filter.property_id} disabled>Previous filter property unavailable</option>}
          {fields.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <label>Operator<select aria-label="Operator" value={filter.operator} onChange={event => {
          const operator = allowed.find(item => item === event.target.value)
          if (operator) update(index, { operator, value: operator === 'empty' ? null : filter.value })
        }}>
          {!allowed.includes(filter.operator) && <option value={filter.operator} disabled>Previous operator unavailable</option>}
          {allowed.map(key => <option key={key} value={key}>{filterLabels[key]}</option>)}
        </select></label>
        {filter.operator !== 'empty' && property && <label>Match value<FilterOperand property={property} value={filter.value}
          onChange={value => update(index, { value })} /></label>}
        <button type="button" onClick={() => onChange(filters.filter((_, position) => position !== index))}>Remove filter</button>
      </div>
    })}
    <button type="button" disabled={!fields.length || filters.length >= 12} onClick={() => onChange([
      ...filters, { property_id: fields[0].id, operator: 'equals', value: null },
    ])}>{grouped ? 'Add group condition' : 'Add filter'}</button>
  </div>
}

function SortFields({ order, fields, onChange, secondary = false }: {
  order: ViewSort; fields: PropertyDefinition[]; onChange: (order: ViewSort) => void; secondary?: boolean
}) {
  const missing = order.property_id && !fields.some(item => item.id === order.property_id)
  return <>
    <label>{secondary ? 'Then sort by' : 'Sort by'}<select aria-label={secondary ? 'Then sort by' : 'Sort by'} value={order.property_id ?? ''}
      onChange={event => onChange({ ...order, property_id: event.target.value || null })}>
      <option value="">Record title</option>
      {missing && <option value={order.property_id ?? ''} disabled>Previous sort property unavailable</option>}
      {fields.map(property => <option key={property.id} value={property.id}>{property.name}</option>)}
    </select></label>
    <label>{secondary ? 'Then sort direction' : 'Sort direction'}<select aria-label={secondary ? 'Then sort direction' : 'Sort direction'} value={order.direction}
      onChange={event => onChange({ ...order, direction: event.target.value === 'desc' ? 'desc' : 'asc' })}>
      <option value="asc">Ascending</option><option value="desc">Descending</option>
    </select></label>
  </>
}

export default function DatabankViewForm({ collection, view, saving, onSave, onArchive }: {
  collection: Collection
  view?: SavedCollectionView
  saving: boolean
  onSave: (name: string, config: ViewConfiguration) => void
  onArchive: () => void
}) {
  const [name, setName] = useState(view?.name ?? '')
  const [config, setConfig] = useState(view?.config ?? baseConfig)
  const [confirmArchive, setConfirmArchive] = useState(false)
  const fields = collection.properties.map(comparable).filter(item => editableKinds.includes(item.kind))
  const groups = fields
  const dates = fields.filter(item => item.kind === 'date')
  const missingGroup = config.group_property_id && !groups.some(item => item.id === config.group_property_id)
  const missingDate = config.date_property_id && !dates.some(item => item.id === config.date_property_id)
  const orders = [config.sort, ...(config.additional_sorts ?? [])]
  const usedSortFields = new Set(orders.map(order => order.property_id))
  const nextSortField = [null, ...fields.map(field => field.id)].find(id => !usedSortFields.has(id))
  const duplicateSort = usedSortFields.size !== orders.length
  const missingSort = orders.some(order => order.property_id && !fields.some(item => item.id === order.property_id))
  const conditions = [...config.filters, ...(config.filter_groups ?? []).flatMap(group => group.filters)]
  const tooManyFilters = conditions.length > 24
  const missingFilter = conditions.some(filter => !fields.some(item => item.id === filter.property_id))
  const needsFieldReview = Boolean(missingGroup || missingDate || missingSort || missingFilter)


  return <form className="databank-form" onSubmit={event => {
    event.preventDefault()
    if (name.trim() && !needsFieldReview && !duplicateSort && !tooManyFilters) onSave(name.trim(), config)
  }}>
    <fieldset disabled={saving} className="databank-view-fields">
      <label>View name<input required maxLength={160} value={name} onChange={event => setName(event.target.value)} /></label>
      <label>Layout<select value={config.layout} onChange={event => {
        const layout = (Object.keys(layouts) as ViewConfiguration['layout'][]).find(item => item === event.target.value)
        if (layout) setConfig(previous => ({ ...previous, layout,
          group_property_id: layout === 'calendar' ? null : previous.group_property_id,
          date_property_id: layout === 'calendar' ? previous.date_property_id : null }))
      }}>{(Object.entries(layouts)).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      {config.layout !== 'calendar' && <label>Group by<select required={config.layout === 'board'}
        value={config.group_property_id ?? ''} onChange={event => setConfig(previous => ({ ...previous, group_property_id: event.target.value || null }))}>
        <option value="">{config.layout === 'board' ? 'Choose a property' : 'No grouping'}</option>
        {missingGroup && <option value={config.group_property_id ?? ''} disabled>Previous group property unavailable</option>}
        {groups.map(property => <option key={property.id} value={property.id}>{property.name}</option>)}
      </select></label>}
      {config.layout === 'calendar' && <label>Date property<select required value={config.date_property_id ?? ''} onChange={event => setConfig(previous => ({ ...previous, date_property_id: event.target.value || null }))}>
        <option value="">Choose a date property</option>
        {missingDate && <option value={config.date_property_id ?? ''} disabled>Previous date property unavailable</option>}
        {dates.map(property => <option key={property.id} value={property.id}>{property.name}</option>)}
      </select></label>}
      <SortFields order={config.sort} fields={fields} onChange={sort => setConfig(previous => ({ ...previous, sort }))} />
      {(config.additional_sorts ?? []).map((order, index) => <fieldset key={index}>
        <legend>Sort priority {index + 2}</legend>
        <SortFields order={order} fields={fields} secondary onChange={next => setConfig(previous => ({
          ...previous, additional_sorts: (previous.additional_sorts ?? []).map((item, position) => position === index ? next : item),
        }))} />
        <button type="button" onClick={() => setConfig(previous => ({
          ...previous, additional_sorts: (previous.additional_sorts ?? []).filter((_, position) => position !== index),
        }))}>Remove secondary sort</button>
      </fieldset>)}
      <button type="button" disabled={orders.length >= 4 || nextSortField === undefined} onClick={() => {
        if (nextSortField !== undefined) setConfig(previous => ({
          ...previous, additional_sorts: [...(previous.additional_sorts ?? []), { property_id: nextSortField, direction: 'asc' }],
        }))
      }}>Add secondary sort</button>
      <label>Match conditions<select aria-label="Match conditions" value={config.filter_operator ?? 'and'} onChange={event => setConfig(previous => ({
        ...previous, filter_operator: event.target.value === 'or' ? 'or' : 'and',
      }))}><option value="and">All conditions and groups</option><option value="or">Any condition or group</option></select></label>
      <FilterConditions filters={config.filters} fields={fields} onChange={filters => setConfig(previous => ({ ...previous, filters }))} />
      {(config.filter_groups ?? []).map((group, index) => <fieldset key={index}>
        <legend>Condition group {index + 1}</legend>
        <label>Group matching<select aria-label="Group matching" value={group.operator} onChange={event => {
          const operator = event.target.value === 'or' ? 'or' : 'and'
          setConfig(previous => ({ ...previous, filter_groups: (previous.filter_groups ?? []).map((item, position) =>
            position === index ? { ...item, operator } : item) }))
        }}><option value="and">All group conditions</option><option value="or">Any group condition</option></select></label>
        <FilterConditions filters={group.filters} fields={fields} grouped onChange={filters => setConfig(previous => ({
          ...previous, filter_groups: (previous.filter_groups ?? []).flatMap((item, position) =>
            position === index ? filters.length ? [{ ...item, filters }] : [] : [item]),
        }))} />
        <button type="button" onClick={() => setConfig(previous => ({
          ...previous, filter_groups: (previous.filter_groups ?? []).filter((_, position) => position !== index),
        }))}>Remove condition group</button>
      </fieldset>)}
      <button type="button" disabled={!fields.length || (config.filter_groups?.length ?? 0) >= 4} onClick={() => setConfig(previous => ({
        ...previous, filter_groups: [...(previous.filter_groups ?? []), {
          operator: 'and', filters: [{ property_id: fields[0].id, operator: 'equals', value: null }],
        }],
      }))}>Add condition group</button>
    </fieldset>
    {needsFieldReview && <p role="status">One or more saved properties are unavailable. Choose current fields or remove them.</p>}
    {tooManyFilters && <p role="alert">Use at most 24 conditions in a saved view.</p>}
    {duplicateSort && <p role="alert">Choose each sort field once.</p>}
    <div className="databank-form-actions">
      {view && <button type="button" disabled={saving} onClick={() => confirmArchive ? onArchive() : setConfirmArchive(true)}>
        {confirmArchive ? 'Confirm archive view' : 'Archive view'}
      </button>}
      <button type="submit" className="databank-primary" disabled={saving || !name.trim() || needsFieldReview || duplicateSort || tooManyFilters}>{saving ? 'Saving…' : 'Save view'}</button>
    </div>
  </form>
}
