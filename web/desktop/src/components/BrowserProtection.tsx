import { useState, type FormEvent } from 'react'
import { SynapseMarkIcon } from './icons'
import SapphireLock from './ui/SapphireLock'
import { Button } from './ui/Button'
import { browserRequest } from '../platform/browserSession'

function createRecoveryKey() {
  const material = crypto.getRandomValues(new Uint8Array(32))
  return Array.from(material, value => value.toString(16).padStart(2, '0')).join('')
}

export default function BrowserProtection({ setup, onReady, draftSettlementFailed = false }: {
  setup: boolean; onReady: () => void; draftSettlementFailed?: boolean
}) {
  const [recovery, setRecovery] = useState(false)
  const [nextKey, setNextKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const needsNewKey = setup || recovery

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const input = new FormData(form)
    const passphrase = String(input.get('passphrase') ?? '')
    if (needsNewKey && passphrase !== input.get('confirm_passphrase')) {
      setError('The passphrases do not match.')
      return
    }
    if (needsNewKey && input.get('confirm_recovery_key') !== nextKey) {
      setError('Enter the new recovery key from your saved copy.')
      return
    }
    const action = setup ? 'enroll' : recovery ? 'recover' : 'unlock'
    const payload = needsNewKey ? {
      passphrase,
      recovery_key: nextKey,
      ...(recovery ? { previous_recovery_key: String(input.get('previous_recovery_key') ?? '').trim() } : {}),
    } : { passphrase }
    form.reset()
    setBusy(true)
    setError('')
    try {
      await browserRequest('/auth/web/protection/' + action, { method: 'POST', body: JSON.stringify(payload) })
      setNextKey('')
      onReady()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'App Lock could not verify your request.')
    } finally {
      setBusy(false)
    }
  }

  return <main className="sapphire sapphire-lock-page">
    <header><SynapseMarkIcon size={22} /> Synapse</header>
    <SapphireLock title={setup ? 'Set up App Lock' : recovery ? 'Recover App Lock' : 'Unlock Synapse'}
      verifying={busy && !needsNewKey} expanded={needsNewKey}>
      {draftSettlementFailed && <p role="alert">Some pending edits could not be confirmed saved. Check Recovery after unlocking.</p>}
      {needsNewKey && <p>Save an independent recovery key outside Synapse. You need this key and your signed-in account to recover App Lock if you lose the passphrase.</p>}
      {needsNewKey && !nextKey ? <Button onClick={() => { setNextKey(createRecoveryKey()); setError('') }}>Generate recovery key</Button> :
        <form onSubmit={event => void submit(event)}>
          {recovery && <label>Current recovery key<input name="previous_recovery_key" type="password" required autoComplete="off" /></label>}
          <label>{needsNewKey ? 'New App Lock passphrase' : 'App Lock passphrase'}<input name="passphrase" type="password" required minLength={12} maxLength={128} autoComplete={needsNewKey ? 'new-password' : 'current-password'} /></label>
          {needsNewKey && <>
            <label>Confirm passphrase<input name="confirm_passphrase" type="password" required minLength={12} maxLength={128} autoComplete="new-password" /></label>
            <p>Recovery key</p>
            <output className="browser-recovery-key">{nextKey}</output>
            <label>Confirm your saved recovery key<input name="confirm_recovery_key" type="password" required autoComplete="off" /></label>
          </>}
          <Button type="submit" disabled={busy}>{setup ? 'Enable App Lock' : recovery ? 'Set new App Lock' : 'Unlock'}</Button>
        </form>}
      {!setup && <Button variant="ghost" disabled={busy} onClick={() => { setRecovery(!recovery); setNextKey(''); setError('') }}>
        {recovery ? 'Return to unlock' : 'Use recovery key'}
      </Button>}
      {error && <p className="research-error" role="alert">{error}</p>}
    </SapphireLock>
  </main>
}
