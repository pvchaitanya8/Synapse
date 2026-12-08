import { useEffect, useRef, useState } from 'react'
import { useAuthStore, type NativeCredentialIssue } from '../store/authStore'
import { SynapseMarkIcon } from '../components/icons'
import { Button } from '../components/ui/Button'
import { ArrowRight, RefreshCw, ShieldCheck } from '../components/ui/icons'
import ConfirmDialog from '../components/ConfirmDialog'

const recoveryGuidance: Record<NativeCredentialIssue, string> = {
  sign_in_pending: 'A native sign-in is unfinished or its cancellation is pending. Protected evidence has been retained. A protection check will not repeat the request or confirm server revocation. Keep the app files for specialized recovery.',
  legacy_review: 'Existing credential files need a protected migration. Sign-in is blocked. Keep this installation and its files; resetting the app could lose recoverable work.',
  compatibility_blocked: 'This installation has unsupported credential metadata or an old sign-out marker. Keep all files for specialized recovery. The protection check will not remove or reset them.',
  protection_unavailable: 'This device could not provide credential protection. Keep your files and retry the protection check. No account has been opened.',
  storage_blocked: 'Stored credentials could not be safely checked. Keep the app files and retry. No credentials have been deleted or reassigned.',
  invalid_record: 'Stored credentials could not be read safely. Keep the original files for specialized recovery; signing in will not overwrite them.',
  owner_unproven: 'Stored credentials have no verified account binding. They will not be attached to the next account. Specialized recovery is required.',
  refresh_uncertain: 'The last session refresh has an unknown outcome. Credentials remain retained. A protection check will not repeat that request.',
  persistence_blocked: 'Sign-in credentials were received but local protection has not completed. Keep the app open and retry local protection; the sign-in request will not be repeated.',
  session_unavailable: 'The saved session could not be used. Credentials remain retained. Check your connection and retry the protection check.',
}

export default function LoginScreen() {
  const startGoogleOAuth = useAuthStore((state) => state.startGoogleOAuth)
  const pending = useAuthStore(state => state.nativeLogoutPending)
  const signingOut = useAuthStore(state => state.isSigningOut)
  const logoutError = useAuthStore(state => state.logoutError)
  const issue = useAuthStore(state => state.nativeCredentialIssue)
  const recovering = useAuthStore(state => state.isRecoveringCredentials)
  const credentialAction = useAuthStore(state => state.nativeCredentialAction)
  const nativeSignIn = useAuthStore(state => state.nativeSignIn)
  const observingSignIn = useAuthStore(state => state.isObservingNativeSignIn)
  const signInAction = useAuthStore(state => state.nativeSignInAction)
  const [confirmation, setConfirmation] = useState<'sign_out' | 'cancel_sign_in' | 'protect_legacy' | null>(null)
  const signOutTrigger = useRef<HTMLButtonElement>(null)
  const protectTrigger = useRef<HTMLButtonElement>(null)
  const [isConnecting, setIsConnecting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const title = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    document.title = `${pending ? 'Finish signing out' : issue ? 'Credential recovery' : 'Sign in'} - Synapse`
    title.current?.focus()
  }, [pending, issue])

  useEffect(() => {
    if ((pending || issue) && !signingOut && !recovering && logoutError) title.current?.focus()
  }, [pending, issue, signingOut, recovering, logoutError])

  const handleLogin = async () => {
    setIsConnecting(true)
    setError(null)
    try {
      await startGoogleOAuth()
    } catch (e) {
      if (e instanceof Error) {
        setError(e.message)
      } else if (typeof e === 'string') {
        setError(e)
      } else {
        setError('Sign-in did not complete. Please try again.')
      }
    } finally {
      setIsConnecting(false)
    }
  }

  return (
    <main className="research-login">
      <div className="research-wordmark"><SynapseMarkIcon size={26} /><span>Synapse</span></div>
      <section aria-labelledby="native-login-title">
        <ShieldCheck size={32} className="research-login-icon" aria-hidden="true" />
        <h1 ref={title} id="native-login-title" tabIndex={-1}>{pending ? 'Finish signing out' : issue ? 'Credential recovery' : 'Sign in to Synapse'}</h1>
        <p>{pending ? 'Your workspace is closed. Stored credential cleanup still needs confirmation.' : issue && nativeSignIn
          ? 'Your connected workspace stays closed until sign-in is confirmed. Saved vaults and unsynchronized work remain preserved.'
          : issue ? recoveryGuidance[issue] : 'Open your connected workspace with your Google account.'}</p>
        {pending ? <>
          {logoutError && <div className="research-error" role="alert">{logoutError}</div>}
          <Button size="lg" style={{ minWidth: 200 }} aria-busy={signingOut} disabled={signingOut}
            onClick={() => void useAuthStore.getState().logout().catch(() => undefined)}>
            <RefreshCw size={18} aria-hidden="true" />{signingOut ? 'Signing out...' : 'Retry sign out'}
          </Button>
        </> : issue ? <>
          {logoutError && <div className="research-error" role="alert">{logoutError}</div>}
          {nativeSignIn ? <>
            <p role="status" aria-live="polite">{signInAction === 'cancel' ? 'Stopping sign-in and checking session retirement...'
              : nativeSignIn.status === 'waiting' ? 'Waiting for your Google sign-in in the browser.'
              : nativeSignIn.status === 'starting' ? 'Preparing protected sign-in...'
              : nativeSignIn.status === 'protecting' ? 'Protecting the received sign-in...'
              : nativeSignIn.status === 'checking_session' ? 'Confirming the installed session...'
              : nativeSignIn.status === 'cancelling' ? 'Stopping sign-in and checking server cancellation...'
              : nativeSignIn.status === 'retired_preserved' ? 'Server retirement is confirmed. Protected local closure still needs recovery.'
              : 'Sign-in is preserved. Continue its recovery or stop this operation.'}</p>
            <Button size="lg" disabled={observingSignIn || signInAction !== null} aria-busy={observingSignIn || signInAction !== null}
              onClick={() => void useAuthStore.getState().recoverNativeSignIn()}>
              <RefreshCw size={18} aria-hidden="true" />{signInAction === 'cancel' ? 'Checking cancellation...' : observingSignIn ? 'Sign-in in progress...' : nativeSignIn.running || nativeSignIn.status === 'complete' ? 'Check sign-in progress' : 'Recover this sign-in'}
            </Button>
            {nativeSignIn.status === 'waiting' && <div className="mt-4"><Button variant="ghost"
              onClick={() => void useAuthStore.getState().reopenNativeSignIn()}>Open browser again</Button></div>}
            <div className="mt-4"><Button ref={signOutTrigger} variant="ghost" disabled={signInAction === 'cancel' || nativeSignIn.status === 'cancelling' && nativeSignIn.running}
              onClick={() => setConfirmation('cancel_sign_in')}>Stop pending sign-in</Button></div>
          </> : <>
          {issue === 'legacy_review' && <Button ref={protectTrigger} size="lg"
            style={{ width: '100%', fontSize: 'var(--text-base)' }} disabled={recovering} aria-busy={credentialAction === 'protect'}
            onClick={() => setConfirmation('protect_legacy')}>
            <ShieldCheck size={18} aria-hidden="true" />{credentialAction === 'protect' ? 'Protecting credentials...' : 'Protect old credentials'}
          </Button>}
          <Button variant={issue === 'legacy_review' ? 'ghost' : 'primary'} size="lg" style={{ width: '100%', fontSize: 'var(--text-base)' }} disabled={recovering} aria-busy={credentialAction === 'check'}
            onClick={() => void useAuthStore.getState().retryCredentialRecovery()}>
            <RefreshCw size={18} aria-hidden="true" />{credentialAction === 'check' ? 'Checking protection...' : 'Retry protection check'}
          </Button>
          {['sign_in_pending', 'persistence_blocked', 'refresh_uncertain', 'session_unavailable'].includes(issue) &&
            <div className="mt-4"><Button ref={signOutTrigger} variant="ghost" disabled={recovering}
              onClick={() => setConfirmation(issue === 'sign_in_pending' ? 'cancel_sign_in' : 'sign_out')}>
              {issue === 'sign_in_pending' ? 'Stop pending sign-in' : 'Sign out instead'}</Button></div>}
          </>}
        </> : <>
          <Button size="lg" style={{ minWidth: 240 }} onClick={() => void handleLogin()} aria-busy={isConnecting} disabled={isConnecting}>
            {isConnecting ? 'Connecting...' : 'Sign in with Google'}<ArrowRight size={18} aria-hidden="true" />
          </Button>
          {error && <div className="research-error" role="alert">{error}</div>}
          {import.meta.env.DEV && <div className="mt-4"><Button variant="ghost" disabled={isConnecting}
            onClick={() => useAuthStore.getState().skipLoginLocalDev()}>Skip Login (Local QA)</Button></div>}
        </>}
      </section>
      <footer>{pending ? 'Sign-out retries never reopen private content.' : issue ? 'Recovery checks never reset your workspace.' : 'Local vaults stay on your desktop.'}</footer>
      {(confirmation === 'sign_out' || confirmation === 'cancel_sign_in') && <ConfirmDialog
        title={confirmation === 'cancel_sign_in' ? 'Stop this pending sign-in?' : 'Sign out of this saved session?'}
        body={confirmation === 'cancel_sign_in'
          ? 'This blocks sign-in completion on this device and suspends native services. Protected sign-in evidence, saved vaults and unsynchronized work are retained. Server cancellation or revocation may still need specialized recovery. No new sign-in will be started.'
          : 'This retires saved sign-in credentials and any received replacement. Saved vaults and unsynchronized work are preserved. Signing out does not verify server revocation or recover lost keys.'}
        confirmLabel={confirmation === 'cancel_sign_in' ? 'Stop pending sign-in' : 'Sign out'}
        cancelLabel={confirmation === 'cancel_sign_in' ? 'Keep pending sign-in' : 'Keep credentials'} returnFocus={signOutTrigger.current}
        resolveReturnFocus={() => signOutTrigger.current && !signOutTrigger.current.disabled ? signOutTrigger.current : title.current}
        onCancel={() => setConfirmation(null)} onConfirm={() => {
          setConfirmation(null)
          if (confirmation === 'cancel_sign_in' && nativeSignIn) void useAuthStore.getState().cancelNativeSignIn()
          else void useAuthStore.getState().logout().catch(() => undefined)
        }} />}
      {confirmation === 'protect_legacy' && <ConfirmDialog title="Protect legacy credentials?"
        body="This attempts to encrypt eligible old sign-in files for this Windows sign-in. Ownership remains unverified, and private content stays closed. A verified protected copy must exist before replacing the original. Saved vaults and captures are untouched. This does not provide recovery after device or key loss. Unrecognized files or incomplete migrations stay blocked."
        confirmLabel="Protect credentials" cancelLabel="Keep original files" returnFocus={protectTrigger.current}
        onCancel={() => setConfirmation(null)} onConfirm={() => {
          setConfirmation(null)
          void useAuthStore.getState().protectLegacyCredentials()
        }} />}
    </main>
  )
}
