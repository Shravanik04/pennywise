import { useState, type FormEvent } from 'react'
import { ArrowLeft, LoaderCircle, LockKeyhole } from 'lucide-react'
import { apiRegister, apiSignIn, apiSignOut, confirmPasswordReset, requestPasswordReset, type APIUser } from '../api'

type Props = {
  user: APIUser | null
  authConfigured: boolean
  configurationMessage: string
  recoveryPending: boolean
  onRecoveryComplete: () => void
  onSignedIn: (user: APIUser) => void
  onSignedOut: () => void
}
type AuthScreen = 'login' | 'signup' | 'reset'

export default function AuthPanel({ user, authConfigured, configurationMessage, recoveryPending, onRecoveryComplete, onSignedIn, onSignedOut }: Props) {
  const [screen, setScreen] = useState<AuthScreen>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [passwordConfirmation, setPasswordConfirmation] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const resetForm = (nextScreen: AuthScreen) => {
    setScreen(nextScreen)
    setPassword('')
    setPasswordConfirmation('')
    setError('')
    setMessage('')
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError('')
    setMessage('')
    if (!authConfigured) {
      setError(configurationMessage || 'Configure the FastAPI service before using account authentication.')
      return
    }
    if ((recoveryPending || screen === 'signup') && password !== passwordConfirmation) {
      setError('The passwords do not match.')
      return
    }
    setBusy(true)
    try {
      if (recoveryPending) {
        const token = new URLSearchParams(window.location.search).get('password_reset')
        if (!token) throw new Error('The password reset link is missing or expired.')
        const result = await confirmPasswordReset(token, password)
        const url = new URL(window.location.href)
        url.searchParams.delete('password_reset')
        window.history.replaceState(null, '', url)
        setPassword('')
        setPasswordConfirmation('')
        setMessage(result.message)
        setScreen('login')
        onRecoveryComplete()
      } else if (screen === 'signup') {
        const created = await apiRegister(email.trim(), password)
        setMessage('Your account was created and you are signed in.')
        onSignedIn(created)
      } else if (screen === 'reset') {
        const result = await requestPasswordReset(email.trim())
        setMessage(result.message)
      } else {
        const signedIn = await apiSignIn(email.trim(), password)
        onSignedIn(signedIn)
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Authentication failed. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const signOut = async () => {
    setError('')
    setBusy(true)
    try {
      await apiSignOut()
      onSignedOut()
      setMessage('You have logged out.')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not log out. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const accountScreen = Boolean(user && !recoveryPending && screen === 'login')
  const title = recoveryPending ? 'Choose a new password' : screen === 'signup' ? 'Create your account' : screen === 'reset' ? 'Reset your password' : 'Log in to Pennywise'

  return <section className="panel auth-card">
    <span className="auth-icon"><LockKeyhole size={21}/></span>
    <span className="eyebrow">{user ? 'ACCOUNT SECURITY' : 'PRIVATE ACCOUNT'}</span>
    <h2>{authConfigured ? accountScreen ? 'Your Pennywise account' : title : 'Account sign-in setup needed'}</h2>
    {!authConfigured ? <>
      <p role="alert">{configurationMessage || 'FastAPI is not configured. No login or sign-up was attempted.'}</p>
      <ol className="auth-setup-steps">
        <li>Start the FastAPI backend and configure its PostgreSQL connection.</li>
        <li>Copy <code>.env.example</code> to <code>.env.local</code> for Vite.</li>
        <li>Set <code>VITE_API_BASE_URL</code> to the backend URL and restart Vite.</li>
        <li>Allow the exact frontend origin in the backend <code>CORS_ORIGINS</code> setting.</li>
      </ol>
      <p className="auth-message">Authentication is unavailable until the API is configured. Browser-only personal data is unchanged.</p>
    </> : accountScreen ? <>
      <p>Logged in as <b>{user?.email}</b>. Your personal records are stored through the Pennywise API.</p>
      {error && <p className="budget-form-error" role="alert">{error}</p>}
      {message && <p className="auth-message" role="status">{message}</p>}
      <div className="auth-account-actions">
        <button className="secondary-button" disabled={busy} onClick={() => resetForm('reset')}>Reset password</button>
        <button className="secondary-button" disabled={busy} onClick={() => void signOut()}>{busy ? <LoaderCircle size={15} className="spin"/> : null} Log out</button>
      </div>
      <small>Passwords are hashed by the server. Your sign-in token is held in this browser tab.</small>
    </> : <>
      {recoveryPending && <p>Choose a new password for {user?.email ?? 'your account'}.</p>}
      {!recoveryPending && screen !== 'login' && <button className="auth-back" onClick={() => resetForm('login')}><ArrowLeft size={14}/> Back to log in</button>}
      {!recoveryPending && screen === 'login' && <p>Log in to access expenses and budgets saved privately to your account.</p>}
      <form className="auth-form" onSubmit={(event) => void submit(event)}>
        {!recoveryPending && <label>Email
          <input type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
        </label>}
        {screen !== 'reset' || recoveryPending ? <label>{recoveryPending ? 'New password' : 'Password'}
          <input type="password" autoComplete={recoveryPending || screen === 'signup' ? 'new-password' : 'current-password'} minLength={8} required value={password} onChange={(event) => setPassword(event.target.value)} />
          {(recoveryPending || screen === 'signup') && <small>Use at least 8 characters.</small>}
        </label> : null}
        {(recoveryPending || screen === 'signup') && <label>{recoveryPending ? 'Confirm new password' : 'Confirm password'}
          <input type="password" autoComplete="new-password" minLength={8} required value={passwordConfirmation} onChange={(event) => setPasswordConfirmation(event.target.value)} />
        </label>}
        {error && <p className="budget-form-error" role="alert">{error}</p>}
        {message && <p className="auth-message" role="status">{message}</p>}
        <button className="primary-button" disabled={busy}>{busy ? <LoaderCircle size={15} className="spin"/> : null}{recoveryPending ? 'Update password' : screen === 'signup' ? 'Sign up' : screen === 'reset' ? 'Send reset link' : 'Log in'}</button>
      </form>
      {!recoveryPending && screen === 'login' && <div className="auth-links"><button className="auth-toggle" onClick={() => resetForm('reset')}>Forgot password?</button><button className="auth-toggle" onClick={() => resetForm('signup')}>Create an account</button></div>}
      {!recoveryPending && screen === 'signup' && <button className="auth-toggle" onClick={() => resetForm('login')}>Already have an account? Log in</button>}
      {!recoveryPending && screen === 'reset' && <button className="auth-toggle" onClick={() => resetForm('login')}>Return to log in</button>}
      <small>Authentication is handled by the Pennywise server. Account passwords are never stored in browser code.</small>
    </>}
  </section>
}
