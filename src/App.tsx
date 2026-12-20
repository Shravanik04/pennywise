import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Bell, CalendarDays, ChevronDown, ChevronRight, LoaderCircle, LogOut, Plus, Search, Sparkles, UserRound, X } from 'lucide-react'
import Sidebar from './components/Sidebar'
import Dashboard, { dashboardRangeLabel, type DashboardRange } from './components/Dashboard'
import ExpenseManager from './components/ExpenseManager'
import BudgetManager from './components/BudgetManager'
import Insights from './components/Insights'
import AskPenny from './components/AskPenny'
import AuthPanel from './components/AuthPanel'
import SettingsPage from './components/SettingsPage'
import HelpSupport from './components/HelpSupport'
import BusinessWorkspace from './components/BusinessWorkspace'
import ReportsPage from './components/ReportsPage'
import PrivacyPage from './components/PrivacyPage'
import { cloudConfiguration, deleteCloudExpense, loadCloudBudgets, loadCloudExpenses, saveCloudBudgets, saveCloudExpense, subscribeToCloudData, type User } from './cloudExpenseStore'
import { acceptBusinessInvitation, openPrivateExpenseReceipt, uploadPrivateReceipt } from './businessStore'
import { clearLocalBrowserData, DEFAULT_PREFERENCES, deleteExpense, deleteLocalReceipt, loadBudgets, loadExpenses, loadPreferences, loadRecurringDecisions, openLocalReceipt, openReceipt, saveBudgets, saveExpense, saveLocalReceipt, savePreferences, saveRecurringDecision, subscribeToStorageChanges, type AppPreferences, type ExpenseRecord, type MonthlyBudget, type RecurringDecision, type RecurringDecisions } from './expenseStore'
import { formatDate } from './finance'
import { ApiError, ApiNetworkError, apiGetExpenseReceipt, apiGetMe, apiSignOut, getAccessToken, getSessionUser } from './api'
import { cacheAccountBudgets, cacheAccountExpense, cacheAccountExpenses, clearAccountCache, loadAccountBudgets, loadAccountExpenses, loadPendingChanges, queueBudgetReplace, queueExpenseDelete, queueExpenseSave, resetFailedChanges, discardConflicts, removeCachedAccountExpense, removePendingChange } from './accountCache'
import { synchronizeAccountChanges } from './offlineSync'

function displayNameFor(user: User | null) {
  if (!user) return ''
  return user.display_name?.trim() || 'Pennywise account'
}

function App() {
  const configuration = cloudConfiguration()
  const authConfigurationMessage = configuration.mode === 'configured' ? '' : configuration.message
  const cloudMode = configuration.mode === 'configured'
  const [active, setActive] = useState(() => {
    const params = new URLSearchParams(window.location.search)
    return params.has('review') || params.has('invite') ? 'Business' : 'Dashboard'
  })
  const [toast, setToast] = useState('')
  const [preferences, setPreferences] = useState<AppPreferences>(DEFAULT_PREFERENCES)
  const [preferencesLoaded, setPreferencesLoaded] = useState(false)
  const [dateFormatError, setDateFormatError] = useState('')
  const [dashboardRange, setDashboardRange] = useState<DashboardRange>({ type: 'this-month' })
  const [monthDraft, setMonthDraft] = useState(() => {
    const now = new Date()
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  })
  const [yearDraft, setYearDraft] = useState(() => String(new Date().getFullYear()))
  const [customRangeDraft, setCustomRangeDraft] = useState({ from: '', to: '' })
  const [customRangeEditorOpen, setCustomRangeEditorOpen] = useState(false)
  const [rangeMenuOpen, setRangeMenuOpen] = useState(false)
  const [records, setRecords] = useState<ExpenseRecord[]>([])
  const [budgets, setBudgets] = useState<MonthlyBudget[]>([])
  const [recurringDecisions, setRecurringDecisions] = useState<RecurringDecisions>({})
  const [user, setUser] = useState<User | null>(() => cloudMode && getAccessToken() ? getSessionUser() : null)
  const [recoveryPending, setRecoveryPending] = useState(() => new URLSearchParams(window.location.search).has('password_reset'))
  const [authReady, setAuthReady] = useState(!cloudMode || !getAccessToken())
  const [cloudVerified, setCloudVerified] = useState(false)
  const [realtimeReady, setRealtimeReady] = useState(false)
  const [realtimeError, setRealtimeError] = useState('')
  const [loading, setLoading] = useState(cloudMode && Boolean(getAccessToken()))
  const [loadError, setLoadError] = useState('')
  const [authError, setAuthError] = useState('')
  const [accountOpen, setAccountOpen] = useState(false)
  const [pendingChanges, setPendingChanges] = useState<{ pending: number; failed: number; conflicts: number }>({ pending: 0, failed: 0, conflicts: 0 })
  const authGeneration = useRef(0)
  const invitationTokenHandled = useRef('')
  const accountMenuRef = useRef<HTMLDivElement>(null)
  const accountTriggerRef = useRef<HTMLButtonElement>(null)
  const accountSettingsRef = useRef<HTMLButtonElement>(null)
  const rangeTriggerRef = useRef<HTMLButtonElement>(null)
  const rangeMenuRef = useRef<HTMLDivElement>(null)
  const selectedRangeRef = useRef<HTMLButtonElement>(null)

  const notify = useCallback((message: string) => {
    setToast(message)
    window.setTimeout(() => setToast(''), 3000)
  }, [])

  useEffect(() => {
    let active = true
    void loadPreferences().then((saved) => {
      if (!active) return
      setPreferences(saved)
      setPreferencesLoaded(true)
      setDateFormatError('')
    }).catch((error: unknown) => {
      if (!active) return
      setDateFormatError(error instanceof Error ? error.message : 'Could not load Pennywise preferences.')
      setPreferencesLoaded(true)
    })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!rangeMenuOpen) return
    selectedRangeRef.current?.focus()
    const handlePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !rangeMenuRef.current?.contains(event.target)) setRangeMenuOpen(false)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setRangeMenuOpen(false)
      rangeTriggerRef.current?.focus()
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [rangeMenuOpen])

  useEffect(() => {
    if (!cloudMode) { setAuthReady(true); return }
    let active = true
    const token = getAccessToken()
    const cachedUser = getSessionUser()
    if (!token) {
      setUser(null)
      setAuthReady(true)
      setLoading(false)
      return () => { active = false }
    }
    if (cachedUser) setUser(cachedUser)
    setAuthReady(true)
    void apiGetMe().then((verifiedUser) => {
      if (!active) return
      setUser(verifiedUser)
      setAuthError('')
      setLoading(false)
    }).catch((error: unknown) => {
      if (!active) return
      if (error instanceof ApiError && error.status === 401) {
        apiSignOut()
        setUser(null)
        setRecords([])
        setBudgets([])
        setAuthError('Your sign-in expired. Please log in again.')
      } else if (error instanceof ApiNetworkError) {
        setUser(cachedUser)
        setRealtimeError(error.message)
      } else setAuthError(error instanceof Error ? error.message : 'Could not verify the Pennywise session.')
      setLoading(false)
    })
    return () => { active = false }
  }, [cloudMode])

  useEffect(() => {
    if (!accountOpen) return
    accountSettingsRef.current?.focus()
    const handlePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !accountMenuRef.current?.contains(event.target)) setAccountOpen(false)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setAccountOpen(false)
      accountTriggerRef.current?.focus()
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [accountOpen])

  const refresh = useCallback(async (showLoading = true) => {
    if (!authReady) return
    const generation = authGeneration.current
    if (showLoading) setLoading(true)
    setLoadError('')
    if (cloudMode && !user) {
      setRecords([])
      setBudgets([])
      setCloudVerified(false)
      setLoading(false)
      return
    }
    try {
      const owner = cloudMode ? user?.id ?? 'signed-out' : 'local'
      const [expenses, savedBudgets, decisions] = await Promise.all([
        cloudMode && user ? loadCloudExpenses(user.id) : loadExpenses(),
        cloudMode && user ? loadCloudBudgets(user.id) : loadBudgets(owner),
        loadRecurringDecisions(owner),
      ])
      if (cloudMode && user) {
        await Promise.all([cacheAccountExpenses(user.id, expenses), cacheAccountBudgets(user.id, savedBudgets)])
        const [visibleExpenses, visibleBudgets, changes] = await Promise.all([
          loadAccountExpenses(user.id),
          loadAccountBudgets(user.id),
          loadPendingChanges(user.id),
        ])
        if (generation !== authGeneration.current) return
        setRecords(visibleExpenses)
        setBudgets(visibleBudgets)
        setPendingChanges({
          pending: changes.filter((change) => change.status === 'pending').length,
          failed: changes.filter((change) => change.status === 'failed').length,
          conflicts: changes.filter((change) => change.status === 'conflict').length,
        })
      } else {
        if (generation !== authGeneration.current) return
        setRecords(expenses)
        setBudgets(savedBudgets)
      }
      if (generation !== authGeneration.current) return
      setRecurringDecisions(decisions)
      setCloudVerified(cloudMode && Boolean(user))
      if (cloudMode) setRealtimeError('')
    } catch (error) {
      if (generation !== authGeneration.current) return
      if (cloudMode && user && error instanceof ApiNetworkError) {
        const [cachedExpenses, cachedBudgets, changes] = await Promise.all([
          loadAccountExpenses(user.id),
          loadAccountBudgets(user.id),
          loadPendingChanges(user.id),
        ])
        if (generation !== authGeneration.current) return
        setRecords(cachedExpenses)
        setBudgets(cachedBudgets)
        setPendingChanges({
          pending: changes.filter((change) => change.status === 'pending').length,
          failed: changes.filter((change) => change.status === 'failed').length,
          conflicts: changes.filter((change) => change.status === 'conflict').length,
        })
        setRealtimeError(error.message)
        setLoadError(cachedExpenses.length || cachedBudgets.length ? '' : 'The API is unavailable and there is no cached account data on this device yet.')
      } else {
        setLoadError(error instanceof Error ? error.message : 'Pennywise could not load browser storage.')
      }
      setCloudVerified(false)
    } finally { if (generation === authGeneration.current) setLoading(false) }
  }, [authReady, cloudMode, user])

  useEffect(() => { void refresh() }, [refresh])

  useEffect(() => {
    if (!cloudMode || !user) return
    const token = new URLSearchParams(window.location.search).get('invite')
    if (!token || invitationTokenHandled.current === token) return
    invitationTokenHandled.current = token
    void acceptBusinessInvitation(token).then(() => {
      const url = new URL(window.location.href)
      url.searchParams.delete('invite')
      window.history.replaceState(null, '', url)
      setActive('Business')
      notify('Business invitation accepted. Your new membership is loading.')
    }).catch((error: unknown) => {
      notify(error instanceof Error ? `Could not accept business invitation: ${error.message}` : 'Could not accept business invitation.')
    })
  }, [cloudMode, user, notify])
  useEffect(() => subscribeToStorageChanges(() => { void refresh(false) }), [refresh])
  useEffect(() => {
    if (!cloudMode || !user) { setRealtimeReady(false); setRealtimeError(''); return }
    const generation = authGeneration.current
    return subscribeToCloudData(user.id, () => { void refresh(false) }, (connected, detail) => {
      if (generation !== authGeneration.current) return
      setRealtimeReady(connected)
      setRealtimeError(detail ?? '')
      if (connected) {
        void refresh(false)
        void synchronizeAccountChanges(user.id).then(() => refresh(false)).catch((error: unknown) => {
          notify(error instanceof Error ? `Could not sync offline changes: ${error.message}` : 'Could not sync offline changes.')
        })
      }
    })
  }, [cloudMode, user, refresh, notify])

  useEffect(() => {
    if (!cloudMode || !user) return
    const sync = async () => {
      if (!navigator.onLine) return
      try {
        const syncResult = await synchronizeAccountChanges(user.id)
        const changes = await loadPendingChanges(user.id)
        setPendingChanges({
          pending: changes.filter((change) => change.status === 'pending').length,
          failed: changes.filter((change) => change.status === 'failed').length,
          conflicts: changes.filter((change) => change.status === 'conflict').length,
        })
        if (syncResult.synced || changes.some((change) => change.status === 'conflict')) void refresh(false)
      } catch (error) {
        notify(error instanceof Error ? `Could not sync offline changes: ${error.message}` : 'Could not sync offline changes.')
      }
    }
    window.addEventListener('online', sync)
    if (navigator.onLine) void sync()
    return () => window.removeEventListener('online', sync)
  }, [cloudMode, user, notify, refresh, pendingChanges.pending, pendingChanges.failed, pendingChanges.conflicts])

  const persistExpense = async (expense: ExpenseRecord, file?: File) => {
    if (cloudMode) {
      if (!user) throw new Error('Sign in before saving account expenses.')
      let saved: ExpenseRecord
      try {
        saved = await saveCloudExpense(expense, user.id)
        await cacheAccountExpense(user.id, saved)
      } catch (error) {
        if (!(error instanceof ApiNetworkError)) throw error
        await queueExpenseSave(user.id, expense, file)
        setRecords(await loadAccountExpenses(user.id))
        const changes = await loadPendingChanges(user.id)
        setPendingChanges({
          pending: changes.filter((change) => change.status === 'pending').length,
          failed: changes.filter((change) => change.status === 'failed').length,
          conflicts: changes.filter((change) => change.status === 'conflict').length,
        })
        notify('Saved on this device. It will sync when the API is reachable.')
        return
      }
      setRecords((current) => [saved, ...current.filter((item) => item.id !== saved.id)].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt))
      if (file) {
        try {
          await uploadPrivateReceipt({ userId: user.id, file, expenseId: expense.id })
        } catch (error) {
          if (error instanceof ApiNetworkError) await queueExpenseSave(user.id, saved, file)
          try {
            await saveLocalReceipt(expense.id, user.id, file)
          } catch (localError) {
            throw new Error(`Expense saved, but its private receipt upload and browser-local fallback both failed. API: ${error instanceof Error ? error.message : 'upload failed'}. Local: ${localError instanceof Error ? localError.message : 'save failed'}.`)
          }
          notify(`Expense saved. Its receipt remains in this browser because private server storage could not be used. ${error instanceof Error ? error.message : ''}`.trim())
        }
      }
    } else await saveExpense(expense, file)
    if (!cloudMode) setRecords((current) => [expense, ...current.filter((item) => item.id !== expense.id)].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt))
  }
  const removeExpense = async (id: string) => {
    if (cloudMode) {
      if (!user) throw new Error('Sign in before deleting account expenses.')
      const current = records.find((item) => item.id === id)
      if (!current) throw new Error('This expense is no longer available. Refresh and try again.')
      try {
        await deleteCloudExpense(id, user.id, current.serverVersion ?? 1)
        await removeCachedAccountExpense(user.id, id)
      } catch (error) {
        if (!(error instanceof ApiNetworkError)) throw error
        await queueExpenseDelete(user.id, id, current.serverVersion)
        notify('Deletion is queued on this device and will sync when the API is reachable.')
      }
      setRecords((current) => current.filter((item) => item.id !== id))
      try { await deleteLocalReceipt(id, user.id) }
      catch (error) { notify(error instanceof Error ? `Expense deleted, but its local receipt could not be removed: ${error.message}` : 'Expense deleted, but the local receipt could not be removed.') }
      return
    } else await deleteExpense(id)
    setRecords((current) => current.filter((item) => item.id !== id))
  }
  const persistBudgets = async (updated: MonthlyBudget[]) => {
    if (cloudMode) {
      if (!user) throw new Error('Sign in before saving account budgets.')
      try {
        const saved = await saveCloudBudgets(updated, budgets, user.id)
        await cacheAccountBudgets(user.id, saved)
        setBudgets(saved)
        return
      } catch (error) {
        if (!(error instanceof ApiNetworkError)) throw error
        await queueBudgetReplace(user.id, updated, budgets)
        setBudgets(updated)
        notify('Budgets are saved on this device and will sync when the API is reachable.')
        return
      }
    } else await saveBudgets(updated, 'local')
    setBudgets(updated)
  }
  const retryPendingSync = async () => {
    if (!user || !navigator.onLine) {
      notify('Connect to the API before retrying account changes.')
      return
    }
    try {
      await resetFailedChanges(user.id)
      await synchronizeAccountChanges(user.id)
      const changes = await loadPendingChanges(user.id)
      setPendingChanges({
        pending: changes.filter((change) => change.status === 'pending').length,
        failed: changes.filter((change) => change.status === 'failed').length,
        conflicts: changes.filter((change) => change.status === 'conflict').length,
      })
      await refresh(false)
    } catch (error) {
      notify(error instanceof Error ? `Could not sync offline changes: ${error.message}` : 'Could not sync offline changes.')
    }
  }
  const discardPendingConflicts = async () => {
    if (!user || !window.confirm('Discard the preserved local copies of conflicting changes? The latest server records will remain unchanged.')) return
    try {
      await discardConflicts(user.id)
      await refresh(false)
    } catch (error) {
      notify(error instanceof Error ? `Could not discard conflicts: ${error.message}` : 'Could not discard conflicts.')
    }
  }
  const handleRecurringDecision = async (key: string, decision: RecurringDecision) => {
    try {
      await saveRecurringDecision(key, decision, cloudMode ? user?.id ?? 'signed-out' : 'local')
      setRecurringDecisions((current) => ({ ...current, [key]: decision }))
      notify(decision === 'confirmed' ? 'Recurring payment confirmed.' : 'Suggestion dismissed.')
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not save this suggestion.')
    }
  }
  const signOut = async () => {
    setAccountOpen(false)
    apiSignOut()
    authGeneration.current += 1
    setUser(null)
    setRecords([])
    setBudgets([])
    setCloudVerified(false)
    setRealtimeReady(false)
    setRealtimeError('')
  }
  const acceptSignedInUser = (signedInUser: User) => {
    authGeneration.current += 1
    setUser(signedInUser)
    setAccountOpen(false)
    setRecords([])
    setBudgets([])
    setCloudVerified(false)
    setRealtimeReady(false)
    setRealtimeError('')
    setAuthError('')
    setAuthReady(true)
    setLoading(true)
  }
  const updatePreferences = async (updated: AppPreferences) => {
    await savePreferences(updated)
    setPreferences(updated)
    setDateFormatError('')
  }
  const clearBrowserData = async () => {
    await clearLocalBrowserData()
    if (cloudMode && user) await clearAccountCache(user.id)
    setPreferences(DEFAULT_PREFERENCES)
    setDateFormatError('')
    setPendingChanges({ pending: 0, failed: 0, conflicts: 0 })
    if (!cloudMode) {
      setRecords([])
      setBudgets([])
      setRecurringDecisions({})
    }
  }
  const handleRangeMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    if (!(event.target instanceof HTMLElement) || event.target.getAttribute('role') !== 'radio') return
    const options = [...(rangeMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? [])]
    if (!options.length) return
    event.preventDefault()
    const currentIndex = options.findIndex((option) => option === document.activeElement)
    const nextIndex = event.key === 'Home' ? 0
      : event.key === 'End' ? options.length - 1
        : (currentIndex + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length
    options[nextIndex].click()
  }
  const selectDashboardRange = (range: DashboardRange) => {
    setDashboardRange(range)
    setRangeMenuOpen(false)
    rangeTriggerRef.current?.focus()
  }
  const applyCustomRange = () => {
    const { from, to } = customRangeDraft
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return
    setCustomRangeEditorOpen(false)
    selectDashboardRange({ type: 'custom', from, to })
  }
  const retryPrivateReceiptUpload = async (id: string) => {
    if (!cloudMode || !user) return
    try {
      if (!navigator.onLine) throw new Error('Connect to the Pennywise API before retrying this receipt upload.')
      await resetFailedChanges(user.id)
      await synchronizeAccountChanges(user.id)
      const pending = await loadPendingChanges(user.id)
      const expenseChange = pending.find((change) => change.entity === 'expense' && change.record?.id === id)
      if (expenseChange) {
        throw new Error(expenseChange.error || 'The expense has a pending or conflicted change. Resolve that sync state before retrying its receipt.')
      }
      if (await apiGetExpenseReceipt(id)) {
        notify('This receipt is already stored privately on the server.')
        return
      }
      const local = await openLocalReceipt(id, user.id)
      if (!local?.receiptFile) throw new Error('No browser-local receipt copy is available to retry.')
      await uploadPrivateReceipt({ userId: user.id, file: local.receiptFile, expenseId: id })
      await removePendingChange(`${user.id}:expense:${id}`)
      notify('Receipt uploaded to private server storage.')
    } catch (error) {
      notify(error instanceof Error ? `Could not retry receipt upload: ${error.message}` : 'Could not retry receipt upload.')
    }
  }
  const showReceipt = async (id: string) => {
    try {
      if (cloudMode && user) {
        try {
          if (await openPrivateExpenseReceipt(id)) return
        } catch (error) {
          if (!(error instanceof ApiNetworkError)) throw error
        }
      }
      const record = cloudMode && user ? await openLocalReceipt(id, user.id) : await openReceipt(id)
      if (!record?.receiptFile) { notify('No receipt file is attached to this record.'); return }
      const url = URL.createObjectURL(record.receiptFile)
      const download = window.document.createElement('a')
      download.href = url
      download.download = records.find((expense) => expense.id === id)?.receiptName ?? 'receipt'
      download.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (error) {
      notify(error instanceof Error ? `Could not open receipt: ${error.message}` : 'Could not open receipt.')
    }
  }

  const pageTitle = active === 'Dashboard' ? 'Your money, at a glance' : active === 'Account' ? 'Account security' : active
  const subtitle = active === 'Dashboard' ? 'Here’s how this month is shaping up.' : active === 'Expenses' ? 'Every receipt, sorted and easy to find.' : `A clearer picture of your money, all in one place.`
  const dateLabel = formatDate(new Date(), preferences.dateFormat, 'long')
  const selectedRangeLabel = dashboardRangeLabel(dashboardRange)
  const accountLabel = cloudMode ? user?.email ?? (authReady ? 'Sign in' : 'Checking…') : 'This browser'
  const displayName = displayNameFor(user)
  const accountHeading = user ? displayName : cloudMode ? (authReady ? 'Signed out' : 'Checking session…') : 'This browser'

  return <div className="app-shell">
    <Sidebar active={active} onNavigate={setActive} accountLabel={accountLabel} accountDetail={cloudMode ? 'Pennywise account' : 'Browser-only data'}/>
    <main className="main-content">
      <header className="topbar"><div className="breadcrumb">Your space <ChevronRight size={13}/> <span>{active}</span></div><div className="top-actions"><button className="icon-button search-button" aria-label="Search expenses" onClick={() => { setActive('Expenses'); window.setTimeout(() => document.getElementById('expense-search')?.focus(), 0) }}><Search size={18}/></button><button className="icon-button notification-button" aria-label="Notifications" onClick={() => notify('You’re all caught up!')}><Bell size={18}/><i/></button><div className="top-divider"/><div className="top-profile-wrap" ref={accountMenuRef} onBlur={(event) => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setAccountOpen(false) }}><button ref={accountTriggerRef} type="button" className="top-profile" aria-haspopup="dialog" aria-expanded={accountOpen} aria-controls="account-dropdown" onClick={() => setAccountOpen((open) => !open)}><span className="profile-avatar small-avatar">{user?.email?.[0]?.toUpperCase() ?? 'P'}</span><span className="account-label">{accountLabel}</span><ChevronDown size={14}/></button>{accountOpen && <div className="account-dropdown" id="account-dropdown" role="dialog" aria-label="Account details" aria-live="polite"><div className="account-dropdown-heading"><span className="profile-avatar"><UserRound size={18}/></span><div><b>{accountHeading}</b><span>{cloudMode && user ? 'Signed-in account' : cloudMode && !authReady ? 'Please wait while your session is checked.' : cloudMode ? 'Sign in to sync your account data.' : 'Your data stays in this browser.'}</span></div></div>{user && <><p className="account-dropdown-email">{user.email}</p><p className="account-dropdown-provider">Account: Pennywise password sign-in</p></>}<div className="account-dropdown-actions">{cloudMode && <button type="button" onClick={() => { setAccountOpen(false); setActive('Account') }}><UserRound size={17}/><span>Account security</span></button>}<button ref={accountSettingsRef} type="button" onClick={() => { setAccountOpen(false); setActive('Settings') }}><UserRound size={17}/><span>Settings</span></button>{user && <button type="button" onClick={() => void signOut()}><LogOut size={17}/><span>Sign out</span></button>}</div></div>}</div></div></header>
      <div className="page-inner">
        <section className="welcome-row"><div><div className="eyebrow">{dateLabel.toUpperCase()} <span className="sun">☀</span></div><h1>{pageTitle}<span className="heading-period">.</span></h1><p className="page-subtitle">{subtitle}</p></div><div className="welcome-actions">{active === 'Dashboard' && <div className="period-filter-wrap" ref={rangeMenuRef} onBlur={(event) => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setRangeMenuOpen(false) }}><button ref={rangeTriggerRef} type="button" className="period-button" aria-haspopup="dialog" aria-expanded={rangeMenuOpen} aria-controls="dashboard-range-menu" onClick={() => setRangeMenuOpen((open) => !open)}><CalendarDays size={16}/>{selectedRangeLabel}<ChevronDown size={14}/></button>{rangeMenuOpen && <div className="period-filter-menu" id="dashboard-range-menu" role="dialog" aria-label="Dashboard date range" onKeyDown={handleRangeMenuKeyDown}><div className="range-presets" role="radiogroup" aria-label="Quick date ranges"><button ref={dashboardRange.type !== 'previous-month' ? selectedRangeRef : undefined} type="button" role="radio" aria-checked={dashboardRange.type === 'this-month'} tabIndex={dashboardRange.type === 'previous-month' ? -1 : 0} onClick={() => selectDashboardRange({ type: 'this-month' })}>This month</button><button ref={dashboardRange.type === 'previous-month' ? selectedRangeRef : undefined} type="button" role="radio" aria-checked={dashboardRange.type === 'previous-month'} tabIndex={dashboardRange.type === 'previous-month' ? 0 : -1} onClick={() => selectDashboardRange({ type: 'previous-month' })}>Previous month</button></div><label className="range-field">Specific month and year<input aria-label="Specific month and year" type="month" value={monthDraft} onChange={(event) => { const value = event.currentTarget.value; setMonthDraft(value); if (/^\d{4}-\d{2}$/.test(value)) setDashboardRange({ type: 'month', value }) }}/></label><label className="range-field">Specific year<input aria-label="Specific year" type="number" min="1900" max="9999" step="1" value={yearDraft} onChange={(event) => { const value = event.currentTarget.value; setYearDraft(value); const year = Number(value); if (/^\d{4}$/.test(value) && year >= 1900 && year <= 9999) setDashboardRange({ type: 'year', value: year }) }}/></label><div className="range-custom"><button className="range-custom-toggle" type="button" aria-expanded={customRangeEditorOpen} onClick={() => { if (!customRangeEditorOpen && dashboardRange.type === 'custom') setCustomRangeDraft({ from: dashboardRange.from, to: dashboardRange.to }); setCustomRangeEditorOpen((open) => !open) }}>Custom date range</button>{customRangeEditorOpen && <div className="range-custom-fields"><label className="range-field">Start date<input aria-label="Start date" type="date" value={customRangeDraft.from} onChange={(event) => { const from = event.currentTarget.value; setCustomRangeDraft((current) => ({ ...current, from })) }}/></label><label className="range-field">End date<input aria-label="End date" type="date" value={customRangeDraft.to} onChange={(event) => { const to = event.currentTarget.value; setCustomRangeDraft((current) => ({ ...current, to })) }}/></label><button className="range-apply-button" type="button" disabled={!customRangeDraft.from || !customRangeDraft.to || customRangeDraft.from > customRangeDraft.to} onClick={applyCustomRange}>Apply dates</button>{customRangeDraft.from && customRangeDraft.to && customRangeDraft.from > customRangeDraft.to && <span className="range-validation" role="alert">Start date must be on or before end date.</span>}</div>}</div></div>}</div>}{(active === 'Dashboard' || active === 'Expenses') && <button className="primary-button" onClick={() => setActive('Expenses')}><Plus size={17}/> Add expense</button>}</div></section>
        {configuration.mode !== 'configured' && <div className="storage-notice" role="status">{configuration.message}</div>}
        {cloudMode && user && <div className={`storage-notice ${cloudVerified && realtimeReady ? 'storage-connected' : ''}`} role="status">{cloudVerified && realtimeReady ? 'Pennywise API and live updates are connected for your account.' : cloudVerified && realtimeError ? `Account data is available, but live updates are disconnected: ${realtimeError}` : cloudVerified ? 'Account data is verified. Connecting to live updates…' : `Using this device’s account cache while the API is unavailable. ${realtimeError || ''}`} Receipt files are stored privately on the server after upload.{pendingChanges.pending > 0 ? ` ${pendingChanges.pending} change${pendingChanges.pending === 1 ? '' : 's'} waiting to sync.` : ''}{pendingChanges.failed > 0 ? ` ${pendingChanges.failed} change${pendingChanges.failed === 1 ? '' : 's'} need retry.` : ''}{pendingChanges.conflicts > 0 ? ` ${pendingChanges.conflicts} conflict${pendingChanges.conflicts === 1 ? '' : 's'} need review; server data is shown and local changes are preserved.` : ''} {(pendingChanges.failed > 0 || pendingChanges.pending > 0) && <button className="text-link" onClick={() => void retryPendingSync()}>Retry sync</button>}{pendingChanges.conflicts > 0 && <button className="text-link" onClick={() => void discardPendingConflicts()}>Discard conflicted local changes</button>}</div>}
        {(loadError || authError) && <div className="app-load-error" role="alert"><span>{loadError || authError}</span>{loadError && <button className="secondary-button" onClick={() => void refresh()}>Retry</button>}</div>}
        {active === 'Privacy' ? <PrivacyPage cloudMode={cloudMode} signedIn={Boolean(user)}/>
          : active === 'Reports' ? <ReportsPage expenses={records} dateFormat={preferences.dateFormat}/>
            : active === 'Business' ? <BusinessWorkspace cloudMode={cloudMode} user={user} onSignIn={() => setActive('Account')}/>
              : active === 'Help & support' ? <HelpSupport cloudMode={cloudMode}/>
                : active === 'Settings' ? <SettingsPage expenses={records} dateFormat={preferences.dateFormat} cloudMode={cloudMode} accountAvailable={Boolean(user && cloudVerified)} expensesReady={!cloudMode || Boolean(user && cloudVerified && !loading)} preferencesLoaded={preferencesLoaded} dateFormatError={dateFormatError} onDateFormatChange={updatePreferences} onClearLocalData={clearBrowserData} onNotify={notify} onNavigate={setActive}/>
                  : active === 'Account' ? <AuthPanel user={user} authConfigured={cloudMode} configurationMessage={authConfigurationMessage} recoveryPending={recoveryPending} onRecoveryComplete={() => setRecoveryPending(false)} onSignedIn={acceptSignedInUser} onSignedOut={signOut}/>
                    : cloudMode && !user ? <AuthPanel user={user} authConfigured={cloudMode} configurationMessage={authConfigurationMessage} recoveryPending={recoveryPending} onRecoveryComplete={() => setRecoveryPending(false)} onSignedIn={acceptSignedInUser} onSignedOut={signOut}/>
                      : loading ? <div className="app-loading" role="status"><LoaderCircle size={22} className="spin"/><span>{cloudMode ? 'Checking your account and saved expenses…' : 'Loading your saved expenses and budgets…'}</span></div> : <>
          {active === 'Dashboard' && <Dashboard expenses={records} budgets={budgets} dateFormat={preferences.dateFormat} range={dashboardRange} onOpenExpenses={() => setActive('Expenses')} onOpenBudgets={() => setActive('Budgets')}/>}
          {active === 'Expenses' && <ExpenseManager expenses={records} cloudMode={cloudMode} dateFormat={preferences.dateFormat} onSave={persistExpense} onDelete={removeExpense} onOpenFile={showReceipt} onRetryReceipt={retryPrivateReceiptUpload} onNotify={notify}/>}
          {active === 'Budgets' && <BudgetManager expenses={records} budgets={budgets} onSave={persistBudgets} onNotify={notify}/>}
          {active === 'Insights' && <Insights expenses={records} recurringDecisions={recurringDecisions} dateFormat={preferences.dateFormat} onRecurringDecision={handleRecurringDecision}/>}
          {active === 'Ask Penny' && <AskPenny expenses={records} dateFormat={preferences.dateFormat}/>}
          {active !== 'Dashboard' && active !== 'Expenses' && active !== 'Budgets' && active !== 'Insights' && active !== 'Ask Penny' && active !== 'Account' && active !== 'Help & support' && active !== 'Privacy' && active !== 'Reports' && active !== 'Business' && <section className="panel empty-page"><span className="ask-sparkle"><Sparkles size={22}/></span><h2>{active}</h2><p>Help resources are not available in this app yet.</p><button className="text-link" onClick={() => setActive('Dashboard')}>Back to dashboard</button></section>}
        </>}
        <footer className="page-footer"><span>© {new Date().getFullYear()} Pennywise</span><span>Made for a little more peace of mind <span className="footer-heart">♥</span></span></footer>
      </div>
    </main>
    {toast && <div className="toast" role="status"><span>✓</span>{toast}<button aria-label="Dismiss notification" onClick={() => setToast('')}><X size={14}/></button></div>}
  </div>
}

export default App
