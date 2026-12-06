import type { FormulaExpression, PropertyDefinition } from '../platform/databank'
import { numericLiteral } from '../platform/databankSchemaRecovery'
import Select from './ui/Select'

const operators = [
  { value: 'constant', label: 'Value' }, { value: 'property', label: 'Property' },
  { value: 'add', label: 'Add' }, { value: 'subtract', label: 'Subtract' },
  { value: 'multiply', label: 'Multiply' }, { value: 'divide', label: 'Divide' },
  { value: 'equal', label: 'Equals' }, { value: 'not_equal', label: 'Does not equal' },
  { value: 'less', label: 'Less than' }, { value: 'less_equal', label: 'Less than or equal' },
  { value: 'greater', label: 'Greater than' }, { value: 'greater_equal', label: 'Greater than or equal' },
  { value: 'if', label: 'If / then / otherwise' },
] satisfies { value: FormulaExpression['op']; label: string }[]
const zero = (): FormulaExpression => ({ op: 'constant', value: 0 })
function initial(op: FormulaExpression['op']): FormulaExpression {
  return op === 'constant' ? zero() : op === 'property' ? { op, property_id: '' }
    : op === 'if' ? { op, condition: { op: 'constant', value: true }, when_true: zero(), when_false: zero() }
      : { op, left: zero(), right: zero() }
}
export type ExpressionChange = (value: FormulaExpression, raw?: { key: string; value: string }, clearPath?: string) => void

/** Typed data tree only. Text entry is limited to numeric literals, never executable expressions. */
export default function DatabankFormulaEditor({ value, path, label, fields, numericInputs, onChange, depth = 1 }: {
  value: FormulaExpression; path: string; label: string; fields: PropertyDefinition[]
  numericInputs: Record<string, string>; onChange: ExpressionChange; depth?: number
}) {
  const child = (name: 'left' | 'right' | 'condition' | 'when_true' | 'when_false', title: string, node: FormulaExpression) =>
    <DatabankFormulaEditor value={node} path={path + '.' + name} label={title} fields={fields}
      numericInputs={numericInputs} depth={depth + 1}
      onChange={(next, raw, clear) => onChange({ ...value, [name]: next }, raw, clear)} />
  const raw = numericInputs[path] ?? (value.op === 'constant' && typeof value.value === 'number' ? String(value.value) : '0')
  return <fieldset className="databank-expression" aria-label={label}>
    <legend>{label}</legend>
    <Select ariaLabel={label + ' operation'} layer="dialog" value={value.op}
      options={operators.filter(option => depth < 16 || option.value === 'constant' || option.value === 'property')}
      onValueChange={op => onChange(initial(op), undefined, path)} />
    {value.op === 'constant' && <>
      <Select ariaLabel={label + ' value type'} layer="dialog"
        value={value.value === null ? 'unset' : typeof value.value === 'boolean' ? 'checkbox' : 'number'}
        options={[{ value: 'number', label: 'Number' }, { value: 'checkbox', label: 'Checkbox' }, { value: 'unset', label: 'Unset' }]}
        onValueChange={kind => onChange({ op: 'constant', value: kind === 'number' ? 0 : kind === 'checkbox' ? true : null }, undefined, path)} />
      {typeof value.value === 'number' && <label>Number
        <input type="text" inputMode="decimal" aria-label={label + ' number'} value={raw} maxLength={256}
          aria-invalid={numericLiteral(raw) === null || undefined}
          onChange={event => onChange({ op: 'constant', value: numericLiteral(event.target.value) ?? value.value },
            { key: path, value: event.target.value })} />
        {numericLiteral(raw) === null && <small>Enter a finite number before previewing.</small>}
      </label>}
      {typeof value.value === 'boolean' && <Select ariaLabel={label + ' checkbox'} layer="dialog" value={String(value.value)}
        options={[{ value: 'true', label: 'Checked' }, { value: 'false', label: 'Unchecked' }]}
        onValueChange={checked => onChange({ op: 'constant', value: checked === 'true' })} />}
    </>}
    {value.op === 'property' && <Select ariaLabel={label + ' property'} layer="dialog" value={value.property_id}
      placeholder="Choose a property" options={[
        ...(!fields.some(field => field.id === value.property_id) && value.property_id
          ? [{ value: value.property_id, label: 'Previous property unavailable', disabled: true }] : []),
        ...fields.map(field => ({ value: field.id, label: field.name || 'Unnamed property' })),
      ]} onValueChange={property_id => onChange({ op: 'property', property_id })} />}
    {'left' in value && <div className="databank-expression-branches">
      {child('left', 'Left value', value.left)}{child('right', 'Right value', value.right)}
    </div>}
    {value.op === 'if' && <div className="databank-expression-branches">
      {child('condition', 'Condition', value.condition)}
      {child('when_true', 'Then', value.when_true)}{child('when_false', 'Otherwise', value.when_false)}
    </div>}
  </fieldset>
}
