import type { ComputedReading, PropertyDefinition } from '../platform/databank'
import { recordReading } from '../utils/databankProperties'

const errors: Record<string, string> = {
  cycle: 'Circular calculation', division_by_zero: 'Cannot divide by zero', missing_property: 'Property unavailable',
  target_unavailable: 'Related Collection unavailable', work_limit: 'Calculation limit reached',
  dependency_depth: 'Calculation is too deeply connected', number_out_of_range: 'Number exceeds supported range',
  incompatible_types: 'Incompatible value types', number_required: 'Number required', checkbox_required: 'Checkbox required',
}
export default function DatabankComputedValue({ property, reading, explain = false }: {
  property: PropertyDefinition; reading?: ComputedReading; explain?: boolean
}) {
  return <div className="databank-computed">
    <span>{!reading ? 'Available after saving and refreshing' : reading.error
      ? errors[reading.error] ?? 'Calculation unavailable' : recordReading(property, reading.value)}</span>
    {reading?.partial && <small>Partial result — accessible records only</small>}
    {explain && reading && !reading.error && <details>
      <summary>Inspect calculation inputs</summary>
      {reading.inputs.length ? <ul>{reading.inputs.map((input, index) => <li key={index}>
        <strong>{input.record_title}</strong><span>{input.property_id === null ? 'Counted related record' : input.property_name + ': ' + String(input.value ?? 'Unset')}</span>
        <small>Record revision {input.record_revision} · Schema revision {input.schema_revision}</small>
      </li>)}</ul> : <p>This calculation uses no record inputs.</p>}
      {reading.ai_excluded && <small>This result is excluded from AI context.</small>}
    </details>}
  </div>
}
