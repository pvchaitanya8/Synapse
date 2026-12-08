import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { captureAuthPublicationFence } from '../store/authStore'
import { type NativeProtectionState, readNativeProtection } from '../platform/nativeProtection'
import { Button } from '../components/ui/Button'
import { ShieldCheck } from '../components/ui/icons'
import { SynapseMarkIcon } from '../components/icons'

type Props = { state: NativeProtectionState; onChecked: (state: NativeProtectionState) => void; onSignOut?: () => Promise<void> }

/** Discovery of one original protection operation. This is neither forgotten-PIN
 * recovery nor permission to unlock, reset, replay content or change accounts. */
export default function ProtectionRecoveryScreen({ state, onChecked, onSignOut }: Props) {
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mounted = useRef(true)
  const working = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const errorId = useId()
  const interrupted = state.status === 'interrupted'
  useEffect(() => { mounted.current = true; heading.current?.focus(); return () => { mounted.current = false } }, [])

  const perform = async (repair: boolean) => {
    if (working.current || repair && (!interrupted || !pin)) return
    working.current = true
    setBusy(true); setError(null)
    const current = captureAuthPublicationFence()
    const secret = pin
    setPin('')
    let failed = false
    try {
      if (repair && state.status === 'interrupted') {
        await invoke('recover_crypto_protection', { reference: state.reference, pin: secret })
      }
    } catch { failed = true }
    try {
      const actual = await readNativeProtection()
      if (!mounted.current || !current()) return
      if (actual.status === 'configured') { onChecked(actual); return }
      // A pending operation must never fall through to new protection creation.
      if (actual.status !== 'uninitialized') onChecked(actual)
      setError(failed ? 'Recovery could not be confirmed. Check the PIN chosen for the interrupted operation, then try again. Keep the saved data.'
        : 'Protection is still unavailable. Keep the saved data; no reset was requested.')
    } finally {
      working.current = false
      if (mounted.current && current()) setBusy(false)
    }
  }

  const submit = (event: FormEvent) => { event.preventDefault(); void perform(true) }
  const signOut = async () => {
    if (working.current || !onSignOut) return
    working.current = true; setBusy(true); setPin(''); setError(null)
    try { await onSignOut() }
    catch { if (mounted.current) setError('Sign-out could not be confirmed. Keep the saved data and retry sign-out before sharing this device.') }
    finally { working.current = false; if (mounted.current) setBusy(false) }
  }
  return <main className="research-login">
    <div className="research-wordmark"><SynapseMarkIcon size={26} /><span>Synapse</span></div>
    <section aria-labelledby="protection-recovery-title" aria-busy={busy}>
      <ShieldCheck size={32} className="research-login-icon" aria-hidden="true" />
      <h1 id="protection-recovery-title" ref={heading} tabIndex={-1}>Check saved protection</h1>
      <p>{interrupted ? 'A PIN setup or change did not finish. Complete only that original operation with the PIN you chose for it.'
        : 'Synapse cannot safely open the saved protection. Keep this device’s data. Creating a replacement PIN could make retained work inaccessible.'}</p>
      {interrupted && <form noValidate onSubmit={submit}>
        <label htmlFor="protection-recovery-pin">PIN chosen for the interrupted operation</label>
        <input id="protection-recovery-pin" type="password" autoComplete="off" value={pin} disabled={busy}
          aria-describedby={error ? errorId : undefined} aria-invalid={Boolean(error)}
          onChange={event => setPin(event.target.value)}
          className="my-4 w-full rounded-[var(--radius-md)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--border-focus)]" />
        <Button type="submit" className="research-primary" disabled={busy || !pin}>{busy ? 'Checking protection...' : 'Complete interrupted protection'}</Button>
      </form>}
      <div className="mt-4"><Button className="native-protection-action" variant="ghost" size="lg" disabled={busy} onClick={() => void perform(false)}>Check protection again</Button></div>
      {onSignOut && <div className="mt-4"><Button className="native-protection-action" variant="ghost" size="lg" disabled={busy} onClick={() => void signOut()}>Sign out and keep saved data</Button></div>}
      {error && <div id={errorId} className="research-error" role="alert">{error}</div>}
      <p>Finishing protection keeps the workspace locked. This cannot recover a forgotten PIN, missing keys, an uninstalled app or a lost device. This recovery action does not request deletion or upload.</p>
    </section>
  </main>
}
