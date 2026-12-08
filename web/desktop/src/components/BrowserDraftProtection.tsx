import { useState, type FormEvent } from 'react'
import { generateBrowserDraftCode } from '../platform/browserDraftCipher'
import { openBrowserDraftStorage } from '../platform/drafts'
import { browserDraftAuthority } from '../platform/browserSession'
import { SynapseMarkIcon } from './icons'
import { Button } from './ui/Button'
import SapphireLock from './ui/SapphireLock'

export default function BrowserDraftProtection({ userId, action, onReady, onRetry }: {
  userId: string
  action: 'enroll' | 'unlock'
  onReady: () => void
  onRetry: () => void
}) {
  const [issuedCode, setIssuedCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const enrolling = action === 'enroll'

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const code = String(new FormData(form).get('code') ?? '').trim().toLowerCase()
    if (enrolling && code !== issuedCode) {
      setError('Enter the browser draft key from your saved copy.')
      return
    }
    form.reset()
    setError('')
    setBusy(true)
    try {
      const authority = browserDraftAuthority(userId)
      await authority.verify()
      await openBrowserDraftStorage(userId, code, action, authority.assertCurrent, authority.verify)
      setIssuedCode('')
      onReady()
    } catch {
      setError(enrolling
        ? 'Could not protect drafts in this browser. Existing drafts were kept. Check browser storage and try again.'
        : 'Could not open protected drafts. Check your saved draft key and connection. Existing drafts were kept.')
    } finally {
      setBusy(false)
    }
  }

  return <main className="sapphire sapphire-lock-page">
    <header><SynapseMarkIcon size={22} /> Synapse</header>
    <SapphireLock title={enrolling ? 'Protect browser drafts' : 'Unlock browser drafts'} expanded>
      {enrolling && <p>Save this browser draft key separately from your App Lock credentials. You need it to reopen pending drafts stored on this browser.</p>}
      {enrolling && !issuedCode
        ? <Button onClick={() => setIssuedCode(generateBrowserDraftCode())}>Generate draft key</Button>
        : <form onSubmit={event => void submit(event)}>
          {enrolling && <output className="browser-recovery-key" aria-label="Generated draft key">{issuedCode}</output>}
          <label>{enrolling ? 'Confirm saved draft key' : 'Browser draft key'}
            <input name="code" type="password" required minLength={64} maxLength={64} autoComplete="off" />
          </label>
          <Button type="submit" disabled={busy}>{enrolling ? 'Protect drafts' : 'Open workspace'}</Button>
        </form>}
      {error && <><p role="alert">{error}</p><Button variant="ghost" disabled={busy} onClick={onRetry}>Check browser protection</Button></>}
    </SapphireLock>
  </main>
}
