import { recoveryLabel, type RecoveryChoice, type RecoveryField } from '../platform/recoveryMerge'
import ReadOnlyText from './ui/ReadOnlyText'

const technical = new Set(['id', 'user_id', 'vault_id', 'hlc_timestamp', 'created_at', 'updated_at', 'content_hash'])
function valueText(value: unknown): string {
  if (value === undefined) return 'Not recorded'
  if (value === null || value === '') return 'Not set'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'string') return value
  return JSON.stringify(value, null, 2)
}

export default function RecoveryComparison({ fields, busy, identity, onChoice, variant = 'recovery', fieldLabels }: {
  fields: RecoveryField[]; busy: boolean; identity: string;
  onChoice: (key: string, choice: RecoveryChoice) => void;
  variant?: 'recovery' | 'capture-cloud' | 'capture-restore';
  fieldLabels?: Record<string, string>;
}) {
  const readOnly = variant !== 'recovery'
  const originalLabel = variant === 'capture-restore' ? 'Original restore' : readOnly ? 'Original filing' : 'Original'
  const visible = fields.filter(field => !technical.has(field.key))
  return <>
    {visible.map(field => <fieldset key={field.key} className="recovery-field">
      <legend>{fieldLabels?.[field.key] ?? recoveryLabel(field.key)}{!readOnly && field.conflict ? ' · Choose a version' : readOnly || !field.editable ? ' · Read-only' : ''}</legend>
      <div className="recovery-values">
        <div><span>{originalLabel}</span><ReadOnlyText label={`${recoveryLabel(field.key)}: ${originalLabel}`} text={valueText(field.original)} /></div>
        {(['saved', 'draft'] as const).map(choice => <label key={choice}>
          <span>{!readOnly && field.editable && <input type="radio" name={`recovery-${identity}-${field.key}`} checked={field.choice === choice} disabled={busy} onChange={() => onChoice(field.key, choice)} />} {choice === 'saved' ? readOnly ? 'Cloud version' : 'Saved version' : readOnly ? 'This device' : 'Your draft'}</span>
          <ReadOnlyText label={`${recoveryLabel(field.key)}: ${choice === 'saved' ? readOnly ? 'Cloud version' : 'Saved version' : readOnly ? 'This device' : 'Your draft'}`} text={valueText(field[choice])} />
        </label>)}
      </div>
    </fieldset>)}
    {!visible.length && <p>{readOnly ? 'No content differences in these versions. Nothing has been changed.' : 'Your content matches the saved version. You can discard this draft.'}</p>}
  </>
}
