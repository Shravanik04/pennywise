import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { Building2, Check, CircleAlert, CircleHelp, FileText, LoaderCircle, MailPlus, RefreshCw, ShieldCheck, Upload, X } from 'lucide-react'
import QRCode from 'qrcode'
import type { User } from '../businessStore'
import {
  createBusiness,
  deletePrivateReceipt,
  decideBusinessRequest,
  inviteBusinessMember,
  loadBusinesses,
  loadBusinessWorkspace,
  markNotificationRead,
  openPrivateReceipt,
  requestApprovalCode,
  importBankTransactions,
  resolveReconciliationFlag,
  runBusinessReconciliation,
  resolveQrReview,
  submitBusinessRequest,
  subscribeToBusinessData,
  uploadPrivateReceipt,
  type Business,
  type BusinessRequest,
  type BusinessWorkspaceData,
  type ReconciliationResult,
} from '../businessStore'
import { bankFingerprint, parseBankAmount, parseBankDate, parseCsv } from '../bankCsv'
import { currency, todayKey } from '../finance'

type Props = { cloudMode: boolean; user: User | null; onSignIn: () => void }
type WorkspaceTab = 'Requests' | 'Bank import' | 'Reconciliation' | 'Payments & reports' | 'Members'
type ImportRow = { line: number; date: string; description: string; amount: number; reference: string; fingerprint: string; error: string }
type Authorization = { requestId: string; qrReference: string; expiresAt: string; image?: string }

const tabs: WorkspaceTab[] = ['Requests', 'Bank import', 'Reconciliation', 'Payments & reports', 'Members']
const categories = ['Food & drink', 'Groceries', 'Personal Care', 'Transport', 'Shopping', 'Bills', 'Health', 'Subscriptions', 'Other']
const readableFlag = (value: string) => value.split('_').join(' ')

function guessColumn(headers: string[], pattern: RegExp) {
  return headers.findIndex((header) => pattern.test(header.trim().toLocaleLowerCase()))
}

function parseImportRows(rows: string[][], columns: { date: number; description: number; amount: number; reference: number }) {
  return Promise.all(rows.slice(1).map(async (row, index): Promise<ImportRow> => {
    const date = parseBankDate(row[columns.date] ?? '')
    const description = (row[columns.description] ?? '').trim()
    const amount = parseBankAmount(row[columns.amount] ?? '')
    const reference = columns.reference >= 0 ? (row[columns.reference] ?? '').trim() : ''
    const error = !date ? 'Invalid date' : !description ? 'Description is required' : amount === null ? 'Amount must be a non-zero number' : ''
    const normalizedDate = date ?? ''
    const normalizedAmount = amount ?? 0
    const fingerprint = date && description && amount !== null
      ? await bankFingerprint({ date, description, amount, reference })
      : ''
    return { line: index + 2, date: normalizedDate, description, amount: normalizedAmount, reference, fingerprint, error }
  }))
}

export default function BusinessWorkspace({ cloudMode, user, onSignIn }: Props) {
  const [businesses, setBusinesses] = useState<Business[]>([])
  const [businessId, setBusinessId] = useState('')
  const [data, setData] = useState<BusinessWorkspaceData | null>(null)
  const [tab, setTab] = useState<WorkspaceTab>('Requests')
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [live, setLive] = useState(false)
  const [liveError, setLiveError] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const refreshTimer = useRef<number | undefined>()
  const refreshRef = useRef<() => void>(() => undefined)
  const selectedBusiness = businesses.find((business) => business.id === businessId) ?? null
  const [businessName, setBusinessName] = useState('')
  const [purpose, setPurpose] = useState('')
  const [merchant, setMerchant] = useState('')
  const [amount, setAmount] = useState('')
  const [requestStatusFilter, setRequestStatusFilter] = useState('all')
  const [requestCategoryFilter, setRequestCategoryFilter] = useState('all')
  const [requestPersonFilter, setRequestPersonFilter] = useState('all')
  const [requestFromFilter, setRequestFromFilter] = useState('')
  const [requestToFilter, setRequestToFilter] = useState('')
  const [category, setCategory] = useState('Other')
  const [requestDate, setRequestDate] = useState(todayKey())
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteRole, setInviteRole] = useState<'manager' | 'employee'>('employee')
  const [authorization, setAuthorization] = useState<Authorization | null>(null)
  const [decisionRequest, setDecisionRequest] = useState<BusinessRequest | null>(null)
  const [otp, setOtp] = useState('')
  const [reviewReference, setReviewReference] = useState('')
  const [qrReviewRequestId, setQrReviewRequestId] = useState('')
  const [receiptRequestId, setReceiptRequestId] = useState('')
  const receiptInput = useRef<HTMLInputElement>(null)
  const importInput = useRef<HTMLInputElement>(null)
  const [csvRows, setCsvRows] = useState<string[][]>([])
  const [importRows, setImportRows] = useState<ImportRow[]>([])
  const [dateColumn, setDateColumn] = useState(0)
  const [descriptionColumn, setDescriptionColumn] = useState(0)
  const [amountColumn, setAmountColumn] = useState(0)
  const [referenceColumn, setReferenceColumn] = useState(-1)
  const [importError, setImportError] = useState('')
  const [resolvingFlag, setResolvingFlag] = useState<ReconciliationResult | null>(null)
  const [resolutionRequestId, setResolutionRequestId] = useState('')
  const [resolutionTransactionId, setResolutionTransactionId] = useState('')
  const [resolutionText, setResolutionText] = useState('')

  const reload = useCallback(async () => {
    if (!user || !businessId) return
    setLoading(true)
    setError('')
    try {
      const workspace = await loadBusinessWorkspace(businessId, user.id)
      setData(workspace)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load business data.')
    } finally {
      setLoading(false)
    }
  }, [businessId, user])

  refreshRef.current = () => {
    if (refreshTimer.current !== undefined) window.clearTimeout(refreshTimer.current)
    refreshTimer.current = window.setTimeout(() => setRefreshKey((current) => current + 1), 250)
  }

  const loadBusinessList = useCallback(async () => {
    if (!user) return
    setLoading(true)
    setError('')
    try {
      const nextBusinesses = await loadBusinesses(user.id)
      setBusinesses(nextBusinesses)
      setBusinessId((current) => nextBusinesses.some((business) => business.id === current) ? current : nextBusinesses[0]?.id ?? '')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load business memberships.')
    } finally {
      setLoading(false)
    }
  }, [user])

  useEffect(() => {
    if (!cloudMode || !user) {
      setBusinesses([])
      setBusinessId('')
      setData(null)
      return
    }
    void loadBusinessList()
  }, [cloudMode, user, loadBusinessList])

  useEffect(() => {
    if (!businessId || !user) {
      setData(null)
      return
    }
    void reload()
  }, [businessId, user, refreshKey, reload])

  useEffect(() => {
    if (!user || !businesses.length) {
      setLive(false)
      return
    }
    const ids = businesses.map((business) => business.id)
    const unsubscribe = subscribeToBusinessData(user.id, ids, () => refreshRef.current(), (connected, detail) => {
      setLive(connected)
      setLiveError(detail ?? '')
      if (connected) refreshRef.current()
    })
    const onOnline = () => refreshRef.current()
    const onOffline = () => { setLive(false); setLiveError('This device is offline. Changes will not sync until connectivity returns.') }
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    if (!navigator.onLine) onOffline()
    return () => {
      unsubscribe()
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      if (refreshTimer.current !== undefined) window.clearTimeout(refreshTimer.current)
    }
  }, [businesses, user])

  useEffect(() => {
    if (!cloudMode || !user) return
    const params = new URLSearchParams(window.location.search)
    const reference = params.get('review')
    if (!reference || reviewReference) return
    setReviewReference(reference)
    void resolveQrReview(reference).then((result) => {
      setQrReviewRequestId(result.requestId)
      setDecisionRequest(result.request)
      setAuthorization({ requestId: result.requestId, qrReference: reference, expiresAt: result.expiresAt })
      setTab('Requests')
      window.history.replaceState(null, '', window.location.pathname)
    }).catch((caught: unknown) => {
      setError(caught instanceof Error ? caught.message : 'This QR review link is invalid or expired.')
      window.history.replaceState(null, '', window.location.pathname)
    })
  }, [cloudMode, user, reviewReference])

  const requests = data?.requests ?? []
  const transactions = data?.transactions ?? []
  const authorizedRequests = selectedBusiness?.role === 'employee'
    ? requests.filter((request) => request.requester_id === user?.id)
    : requests
  const visibleRequests = authorizedRequests.filter((request) =>
    (requestStatusFilter === 'all' || request.status === requestStatusFilter)
    && (requestCategoryFilter === 'all' || request.category === requestCategoryFilter)
    && (requestPersonFilter === 'all' || request.requester_id === requestPersonFilter)
    && (!requestFromFilter || request.transaction_date >= requestFromFilter)
    && (!requestToFilter || request.transaction_date <= requestToFilter))
  const headerList = csvRows[0] ?? []
  const validImportRows = importRows.filter((row) => !row.error)
  const existingFingerprints = new Set(transactions.map((transaction) => transaction.transaction_fingerprint))
  const seenCsvFingerprints = new Set<string>()
  const duplicateFingerprints = new Set<string>()
  for (const row of validImportRows) {
    if (existingFingerprints.has(row.fingerprint) || seenCsvFingerprints.has(row.fingerprint)) duplicateFingerprints.add(row.fingerprint)
    else seenCsvFingerprints.add(row.fingerprint)
  }
  const isDuplicateImportRow = (row: ImportRow) => duplicateFingerprints.has(row.fingerprint)
  const duplicateCount = validImportRows.filter(isDuplicateImportRow).length
  const newImportRows = validImportRows.filter((row) => !isDuplicateImportRow(row))
  const notificationsUnread = (data?.notifications ?? []).filter((item) => !item.read_at).length

  const createNewBusiness = async (event: FormEvent) => {
    event.preventDefault()
    if (!user) return
    setBusy(true)
    setError('')
    try {
      const created = await createBusiness(businessName, user)
      setBusinessName('')
      await loadBusinessList()
      setBusinessId(created.id)
      setNotice('Business created. You are its owner.')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not create the business.')
    } finally {
      setBusy(false)
    }
  }

  const submitRequest = async (event: FormEvent) => {
    event.preventDefault()
    if (!user || !selectedBusiness || !purpose.trim() || !Number.isFinite(Number(amount)) || Number(amount) <= 0) return
    setBusy(true)
    setError('')
    try {
      await submitBusinessRequest({
        businessId: selectedBusiness.id,
        userId: user.id,
        purpose,
        merchant,
        amount: Number(amount),
        category,
        date: requestDate,
      })
      setPurpose('')
      setMerchant('')
      setAmount('')
      setNotice('Request submitted. The business owner has been notified.')
      refreshRef.current()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not submit the request.')
    } finally {
      setBusy(false)
    }
  }

  const inviteMember = async (event: FormEvent) => {
    event.preventDefault()
    if (!selectedBusiness || selectedBusiness.role !== 'owner') return
    setBusy(true)
    setError('')
    try {
      await inviteBusinessMember(selectedBusiness.id, inviteEmail, inviteRole)
      setInviteEmail('')
      setNotice(`Invitation sent to ${inviteEmail.trim()}.`)
      refreshRef.current()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not invite this member.')
    } finally {
      setBusy(false)
    }
  }

  const startApproval = async (request: BusinessRequest) => {
    setBusy(true)
    setError('')
    try {
      const result = await requestApprovalCode(request.id)
      const reviewUrl = new URL(window.location.href)
      reviewUrl.search = ''
      reviewUrl.searchParams.set('review', result.qrReference)
      const image = await QRCode.toDataURL(reviewUrl.toString(), { width: 220, margin: 1, errorCorrectionLevel: 'M' })
      setAuthorization({ requestId: request.id, qrReference: result.qrReference, expiresAt: result.expiresAt, image })
      setDecisionRequest(request)
      setReviewReference(result.qrReference)
      setOtp('')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not start approval.')
    } finally {
      setBusy(false)
    }
  }

  const makeDecision = async (decision: 'approved' | 'rejected') => {
    if (!decisionRequest || !reviewReference || !/^\d{6}$/.test(otp)) return
    setBusy(true)
    setError('')
    try {
      await decideBusinessRequest(decisionRequest.id, decision, otp, reviewReference)
      setDecisionRequest(null)
      setAuthorization(null)
      setReviewReference('')
      setOtp('')
      setQrReviewRequestId('')
      setNotice(`Request ${decision}. The requester has been notified.`)
      refreshRef.current()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not verify or record this decision.')
    } finally {
      setBusy(false)
    }
  }

  const onReceiptFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || !user || !receiptRequestId) return
    setBusy(true)
    setError('')
    try {
      await uploadPrivateReceipt({ userId: user.id, file, requestId: receiptRequestId })
      setNotice('Receipt uploaded to private server storage.')
      refreshRef.current()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not upload this receipt.')
    } finally {
      setBusy(false)
      setReceiptRequestId('')
    }
  }

  const removeReceipt = async (receiptId: string) => {
    if (!window.confirm('Delete this private receipt file? The expense request will remain.')) return
    setBusy(true)
    setError('')
    try {
      await deletePrivateReceipt(receiptId)
      setNotice('Private receipt deleted.')
      refreshRef.current()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not delete the private receipt.')
    } finally {
      setBusy(false)
    }
  }

  const selectCsvFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    setCsvRows([])
    setImportRows([])
    setImportError('')
    if (!file) return
    if (file.size > 10 * 1024 * 1024) {
      setImportError('Choose a CSV file smaller than 10 MB.')
      return
    }
    try {
      const rows = parseCsv(await file.text())
      setCsvRows(rows)
      const headers = rows[0]
      const date = guessColumn(headers, /\b(date|transaction date|posted date)\b/)
      const description = guessColumn(headers, /\b(description|merchant|details|narration|payee)\b/)
      const amount = guessColumn(headers, /\b(amount|transaction amount|debit|credit)\b/)
      const reference = guessColumn(headers, /\b(reference|ref no|transaction id|utr)\b/)
      setDateColumn(Math.max(0, date))
      setDescriptionColumn(Math.max(0, description))
      setAmountColumn(Math.max(0, amount))
      setReferenceColumn(reference)
      if (date < 0 || description < 0 || amount < 0) setImportError('Map date, description, and amount columns before confirming the import.')
    } catch (caught) {
      setImportError(caught instanceof Error ? caught.message : 'Could not read the CSV file.')
    }
  }

  useEffect(() => {
    if (csvRows.length < 2) {
      setImportRows([])
      return
    }
    let active = true
    void parseImportRows(csvRows, { date: dateColumn, description: descriptionColumn, amount: amountColumn, reference: referenceColumn })
      .then((parsed) => { if (active) setImportRows(parsed) })
      .catch((caught: unknown) => { if (active) setImportError(caught instanceof Error ? caught.message : 'Could not validate CSV rows.') })
    return () => { active = false }
  }, [csvRows, dateColumn, descriptionColumn, amountColumn, referenceColumn])

  useEffect(() => {
    if (csvRows.length > 1 && dateColumn >= 0 && descriptionColumn >= 0 && amountColumn >= 0) setImportError('')
  }, [csvRows, dateColumn, descriptionColumn, amountColumn])

  const confirmImport = async () => {
    if (!user || !selectedBusiness || !newImportRows.length) return
    if (!window.confirm(`Import ${newImportRows.length} transaction${newImportRows.length === 1 ? '' : 's'} into ${selectedBusiness.name}? ${duplicateCount} duplicate row${duplicateCount === 1 ? ' will' : 's will'} be skipped.`)) return
    setBusy(true)
    setImportError('')
    try {
      const result = await importBankTransactions(selectedBusiness.id, newImportRows.map((row) => ({
        date: row.date,
        description: row.description,
        amount: row.amount,
        reference: row.reference,
        fingerprint: row.fingerprint,
      })))
      setCsvRows([])
      setImportRows([])
      setNotice(`Imported ${result.imported} transaction${result.imported === 1 ? '' : 's'}; ${result.duplicates + duplicateCount} duplicate row${result.duplicates + duplicateCount === 1 ? ' was' : 's were'} skipped.`)
      refreshRef.current()
    } catch (caught) {
      setImportError(caught instanceof Error ? caught.message : 'Could not import bank transactions.')
    } finally {
      setBusy(false)
    }
  }

  const runReconciliation = async () => {
    if (!selectedBusiness || !data || !user) return
    setBusy(true)
    setError('')
    try {
      const result = await runBusinessReconciliation(selectedBusiness.id)
      setNotice(`Reconciliation complete: ${result.created} item${result.created === 1 ? '' : 's'} flagged for review.`)
      refreshRef.current()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not run reconciliation.')
    } finally {
      setBusy(false)
    }
  }

  const resolveFlag = async () => {
    if (!user || !resolvingFlag || !resolutionText.trim()) return
    setBusy(true)
    setError('')
    try {
      await resolveReconciliationFlag(
        resolvingFlag.id,
        resolutionText.trim(),
        resolutionRequestId || resolvingFlag.request_id,
        resolutionTransactionId || resolvingFlag.bank_transaction_id,
      )
      setResolvingFlag(null)
      setResolutionText('')
      setResolutionRequestId('')
      setResolutionTransactionId('')
      refreshRef.current()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not resolve this flag.')
    } finally {
      setBusy(false)
    }
  }

  const markRead = async (id: string) => {
    try {
      await markNotificationRead(id)
      refreshRef.current()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not mark notification as read.')
    }
  }

  const exportBusinessCsv = () => {
    if (!selectedBusiness || !data || !visibleRequests.length) return
    const records = [
      ['Request ID', 'Date', 'Requester ID', 'Purpose', 'Merchant', 'Category', 'Amount', 'Currency', 'Request status', 'Decision by', 'Decision at', 'Receipt attached', 'Payment status', 'Provider reference', 'Open reconciliation flags'],
      ...visibleRequests.map((request) => {
        const payment = data.payments.find((entry) => entry.request_id === request.id)
        return [
          request.id,
          request.transaction_date,
          request.requester_id,
          request.purpose,
          request.merchant ?? '',
          request.category,
          request.amount,
          request.currency,
          request.status,
          request.decided_by ?? '',
          request.decided_at ?? '',
          data.receipts.some((receipt) => receipt.request_id === request.id) ? 'yes' : 'no',
          payment?.status ?? 'not recorded',
          payment?.provider_reference ?? '',
          data.reconciliations.filter((flag) => flag.request_id === request.id && flag.status === 'open').length,
        ]
      }),
    ]
    const csv = `\uFEFF${records.map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(',')).join('\r\n')}`
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `${selectedBusiness.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-business-requests-${todayKey()}.csv`
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }

  if (!cloudMode) return <section className="panel business-gate">
    <Building2 size={26}/><h2>Business features need the Pennywise API</h2>
    <p>Personal expenses and budgets continue to work in this browser. Configure the FastAPI backend and sign in to create businesses, submit requests, and sync approvals.</p>
    <button className="primary-button" onClick={onSignIn}>Account and sign-in setup</button>
  </section>
  if (!user) return <section className="panel business-gate">
    <Building2 size={26}/><h2>Sign in to use business features</h2>
    <p>Business memberships and requests are stored in your signed-in Pennywise account. Personal browser data is unchanged.</p>
    <button className="primary-button" onClick={onSignIn}>Sign in to Pennywise</button>
  </section>

  const canManage = selectedBusiness?.role === 'owner' || selectedBusiness?.role === 'manager'
  const canDecide = selectedBusiness?.role === 'owner'
  const onBusinessCsv = (event: ChangeEvent<HTMLInputElement>) => { void selectCsvFile(event) }

  return <section className="business-workspace">
    <div className="business-heading">
      <div><span className="eyebrow">TEAM FINANCE</span><h2>Business workspace</h2><p>Requests, approvals, imports, and reconciliation are authorized by the Pennywise API.</p></div>
      <div className={`business-live ${live ? 'is-live' : ''}`} role="status"><span/>{live ? 'Live updates connected' : liveError || 'Connecting to live updates…'}</div>
    </div>
    {error && <div className="business-message error" role="alert"><CircleAlert size={17}/><span>{error}</span><button onClick={() => setError('')} aria-label="Dismiss error"><X size={15}/></button><button className="secondary-button" onClick={() => { void loadBusinessList(); void reload() }}><RefreshCw size={14}/> Retry</button></div>}
    {notice && <div className="business-message success" role="status"><Check size={17}/><span>{notice}</span><button onClick={() => setNotice('')} aria-label="Dismiss notice"><X size={15}/></button></div>}
    {notificationsUnread > 0 && <div className="business-notifications" aria-label="Unread business notifications"><b>{notificationsUnread} unread update{notificationsUnread === 1 ? '' : 's'}</b>{data?.notifications.filter((item) => !item.read_at).slice(0, 3).map((notification) => <button key={notification.id} onClick={() => void markRead(notification.id)}>{notification.message} <span>Mark read</span></button>)}</div>}

    <div className="business-picker">
      <label>Business
        <select value={businessId} onChange={(event) => setBusinessId(event.target.value)} disabled={loading}>
          <option value="">Select a business</option>
          {businesses.map((business) => <option key={business.id} value={business.id}>{business.name} · {business.role}</option>)}
        </select>
      </label>
      {selectedBusiness && <span className="business-role-chip">{selectedBusiness.role}</span>}
      <button className="secondary-button" onClick={() => void loadBusinessList()} disabled={loading}><RefreshCw size={14}/> Refresh</button>
    </div>

    {!businesses.length && !loading && <form className="panel business-create" onSubmit={(event) => void createNewBusiness(event)}>
      <div><h3>Create your first business</h3><p>You will be assigned the owner role. Invite managers and employees after setup.</p></div>
      <label>Business name<input required minLength={2} maxLength={120} value={businessName} onChange={(event) => setBusinessName(event.target.value)} placeholder="e.g. Studio North"/></label>
      <button className="primary-button" disabled={busy || businessName.trim().length < 2}>{busy ? <LoaderCircle size={15} className="spin"/> : <Building2 size={15}/>} Create business</button>
    </form>}

    {selectedBusiness && <>
      <nav className="business-tabs" aria-label="Business workspace sections">{tabs.map((item) => <button key={item} className={tab === item ? 'active' : ''} aria-current={tab === item ? 'page' : undefined} onClick={() => setTab(item)}>{item}</button>)}</nav>
      {loading && <div className="business-loading" role="status"><LoaderCircle size={20} className="spin"/> Loading authorized business records…</div>}
      {!loading && !data && <div className="panel business-empty"><CircleHelp size={22}/><b>Business records could not be loaded</b><button className="secondary-button" onClick={() => void reload()}>Retry</button></div>}
      {!loading && data && tab === 'Requests' && <div className="business-two-column">
        <section className="panel business-form-card">
          <span className="eyebrow">REQUEST REVIEW</span><h3>Submit an expense request</h3>
          <p>Only the signed-in requester and authorized business managers/owners can view this request.</p>
          <form onSubmit={(event) => void submitRequest(event)}>
            <label>Purpose<input required maxLength={500} value={purpose} onChange={(event) => setPurpose(event.target.value)} placeholder="What is this expense for?"/></label>
            <label>Merchant (optional)<input maxLength={160} value={merchant} onChange={(event) => setMerchant(event.target.value)} placeholder="Supplier or merchant"/></label>
            <div className="business-form-grid"><label>Amount (INR)<input type="number" min="0.01" step="0.01" required value={amount} onChange={(event) => setAmount(event.target.value)}/></label>
              <label>Category<select value={category} onChange={(event) => setCategory(event.target.value)}>{categories.map((item) => <option key={item}>{item}</option>)}</select></label></div>
            <label>Expense date<input type="date" required value={requestDate} onChange={(event) => setRequestDate(event.target.value)}/></label>
            <button className="primary-button" disabled={busy || !purpose.trim() || Number(amount) <= 0}>{busy ? <LoaderCircle size={15} className="spin"/> : null} Submit request</button>
          </form>
        </section>
        <section className="panel business-list-card">
          <div className="business-section-heading"><div><h3>Expense requests <span>{visibleRequests.length}</span></h3><p>New and changed requests appear here automatically.</p></div><button className="secondary-button" onClick={() => void reload()}><RefreshCw size={14}/> Refresh</button></div>
          <div className="business-request-filters" aria-label="Filter requests">
            <label>Status<select value={requestStatusFilter} onChange={(event) => setRequestStatusFilter(event.target.value)}><option value="all">All statuses</option><option value="pending">Pending</option><option value="approved">Approved</option><option value="rejected">Rejected</option></select></label>
            <label>Category<select value={requestCategoryFilter} onChange={(event) => setRequestCategoryFilter(event.target.value)}><option value="all">All categories</option>{[...new Set(authorizedRequests.map((request) => request.category))].sort().map((item) => <option key={item}>{item}</option>)}</select></label>
            {selectedBusiness.role !== 'employee' && <label>Person<select value={requestPersonFilter} onChange={(event) => setRequestPersonFilter(event.target.value)}><option value="all">All people</option>{[...new Set(authorizedRequests.map((request) => request.requester_id))].sort().map((person) => <option key={person} value={person}>{person.slice(0, 8)}</option>)}</select></label>}
            <label>From<input type="date" value={requestFromFilter} onChange={(event) => setRequestFromFilter(event.target.value)}/></label>
            <label>To<input type="date" value={requestToFilter} onChange={(event) => setRequestToFilter(event.target.value)}/></label>
            <button type="button" className="secondary-button" onClick={() => { setRequestStatusFilter('all'); setRequestCategoryFilter('all'); setRequestPersonFilter('all'); setRequestFromFilter(''); setRequestToFilter('') }}>Clear</button>
          </div>
          {!visibleRequests.length ? <div className="business-empty"><FileText size={23}/><b>No requests yet</b><p>Submitted requests will appear here with their current status.</p></div> : <div className="business-request-list">{visibleRequests.map((request) => {
            const receipt = data.receipts.find((item) => item.request_id === request.id)
            const payment = data.payments.find((item) => item.request_id === request.id)
            const decisionPending = qrReviewRequestId === request.id
            return <article className={`business-request ${decisionPending ? 'qr-highlight' : ''}`} key={request.id} id={`request-${request.id}`}>
              <div className="business-request-top"><div><b>{request.merchant || request.purpose}</b><small>{request.purpose}</small></div><span className={`request-status ${request.status}`}>{request.status}</span></div>
              <div className="business-request-meta"><span>{currency(request.amount)} {request.currency}</span><span>{request.category}</span><span>{request.transaction_date}</span><span>Requester {request.requester_id.slice(0, 8)}</span></div>
              {request.decided_at && <small className="business-decision">Decision recorded {new Date(request.decided_at).toLocaleString()} · {request.decided_by === user.id ? 'you' : `owner ${request.decided_by?.slice(0, 8)}`}</small>}
              <div className="business-request-actions">
                {receipt ? <><button className="secondary-button" onClick={() => { void openPrivateReceipt(receipt.id).catch((caught: unknown) => setError(caught instanceof Error ? caught.message : 'Could not open private receipt.')) }}><FileText size={14}/> View private receipt</button><button className="secondary-button danger-button" disabled={busy} onClick={() => void removeReceipt(receipt.id)}>Delete receipt</button></> : request.status !== 'rejected' && request.requester_id === user.id ? <button className="secondary-button" disabled={busy} onClick={() => { setReceiptRequestId(request.id); receiptInput.current?.click() }}><Upload size={14}/> Attach receipt</button> : <span className="request-muted">No receipt attached</span>}
                {canDecide && request.status === 'pending' && <button className="primary-button" disabled={busy} onClick={() => void startApproval(request)}><ShieldCheck size={15}/> Review with OTP</button>}
              </div>
              {decisionPending && <div className="qr-review-callout" role="status">This authenticated owner opened a short-lived QR review link. Verify the emailed application code before deciding.</div>}
              {payment && <small className={`payment-status ${payment.status}`}>Payment: {payment.status}{payment.provider_reference ? ` · ${payment.provider_reference}` : ''}</small>}
            </article>
          })}</div>}
          <input ref={receiptInput} type="file" accept="image/jpeg,image/png,image/webp,image/bmp,application/pdf,.pdf" hidden onChange={(event) => void onReceiptFile(event)}/>
        </section>
      </div>}

      {!loading && data && tab === 'Bank import' && <div className="business-two-column">
        <section className="panel business-form-card">
          <span className="eyebrow">CONSENT-BASED CSV IMPORT</span><h3>Import a bank statement</h3>
          <p>No direct bank connection is configured. Import a CSV you downloaded from your bank and review the mapping and duplicates before saving.</p>
          {!canManage && <p className="business-inline-warning">Only a business owner or manager can import business transactions.</p>}
          <button className="secondary-button" disabled={!canManage || busy} onClick={() => importInput.current?.click()}><Upload size={15}/> Choose CSV file</button>
          <input ref={importInput} type="file" accept=".csv,text/csv" hidden onChange={onBusinessCsv}/>
          {csvRows.length > 1 && <div className="csv-column-mapping">
            {[['Date column', dateColumn, setDateColumn], ['Description column', descriptionColumn, setDescriptionColumn], ['Amount column', amountColumn, setAmountColumn], ['Reference column (optional)', referenceColumn, setReferenceColumn]].map(([label, selected, setter]) => <label key={String(label)}>{String(label)}<select value={Number(selected)} onChange={(event) => (setter as (column: number) => void)(Number(event.target.value))}>{String(label).includes('optional') && <option value={-1}>None</option>}{headerList.map((header, index) => <option key={`${header}-${index}`} value={index}>{header || `Column ${index + 1}`}</option>)}</select></label>)}
            <p className="import-summary">{newImportRows.length} new · {duplicateCount} duplicate · {importRows.filter((row) => row.error).length} invalid</p>
            <div className="import-preview">{importRows.slice(0, 6).map((row) => <div key={row.line} className={row.error ? 'invalid' : isDuplicateImportRow(row) ? 'duplicate' : ''}><span>Row {row.line}</span><span>{row.date || 'Invalid date'}</span><span>{row.description || row.error}</span><b>{row.amount ? currency(Math.abs(row.amount)) : '—'}</b></div>)}</div>
            <button className="primary-button" disabled={!canManage || busy || !newImportRows.length || importRows.some((row) => row.error)} onClick={() => void confirmImport()}>{busy ? <LoaderCircle size={15} className="spin"/> : <Check size={15}/>} Review and confirm import</button>
          </div>}
          {importError && <p className="business-inline-error" role="alert">{importError}</p>}
          <p className="business-provider-note">Bank aggregation: unavailable until a consent-based provider is selected and configured.</p>
        </section>
        <section className="panel business-list-card">
          <div className="business-section-heading"><div><h3>Imported transactions <span>{transactions.length}</span></h3><p>Imported only after explicit confirmation.</p></div></div>
          {!transactions.length ? <div className="business-empty"><FileText size={22}/><b>No bank transactions imported</b></div> : <div className="bank-transaction-list">{transactions.slice(0, 30).map((transaction) => <div key={transaction.id}><span>{transaction.transaction_date}</span><b>{transaction.description}</b><strong>{currency(Math.abs(transaction.amount))} <small>{transaction.amount < 0 ? 'debit' : 'credit'}</small></strong></div>)}</div>}
        </section>
      </div>}

      {!loading && data && tab === 'Reconciliation' && <section className="panel business-list-card">
        <div className="business-section-heading"><div><span className="eyebrow">REVIEW BEFORE RESOLVING</span><h3>Reconciliation findings <span>{data.reconciliations.filter((item) => item.status === 'open').length} open</span></h3><p>Compares approved requests, recorded receipts/payments, and imported bank transactions. Suggested matches require human review.</p></div><button className="primary-button" disabled={!canManage || busy} onClick={() => void runReconciliation()}>{busy ? <LoaderCircle size={15} className="spin"/> : <RefreshCw size={15}/>} Run reconciliation</button></div>
        {!data.reconciliations.length ? <div className="business-empty"><Check size={22}/><b>No reconciliation findings</b><p>Run a reconciliation after importing transactions and recording receipts.</p></div> : <div className="reconciliation-list">{data.reconciliations.map((item) => <article key={item.id} className={`reconciliation-item ${item.status}`}><div><span className={`reconciliation-reason ${item.reason}`}>{readableFlag(item.reason)}</span><p>{item.details}</p><small>{item.status === 'resolved' ? `Resolved: ${item.resolution ?? 'Reviewed'}` : 'Needs owner or manager review'}</small></div>{item.status === 'open' && canManage && <button className="secondary-button" onClick={() => { setResolvingFlag(item); setResolutionRequestId(item.request_id ?? ''); setResolutionTransactionId(item.bank_transaction_id ?? ''); setResolutionText('') }}>Review and resolve</button>}</article>)}</div>}
      </section>}

      {!loading && data && tab === 'Payments & reports' && <section className="panel business-list-card">
        <div className="business-section-heading"><div><span className="eyebrow">BUSINESS SUMMARY</span><h3>Requests, payments, and categories</h3><p>Payment initiation is disabled until a provider is configured. Status changes are accepted only from a verified server callback.</p></div><button className="secondary-button" disabled={!visibleRequests.length} onClick={exportBusinessCsv}>Export authorized CSV</button></div>
        <div className="business-stat-grid"><div><span>Pending requests</span><b>{requests.filter((request) => request.status === 'pending').length}</b></div><div><span>Approved requests</span><b>{requests.filter((request) => request.status === 'approved').length}</b></div><div><span>Payment pending</span><b>{data.payments.filter((payment) => payment.status === 'pending').length}</b></div><div><span>Reconciliation flags</span><b>{data.reconciliations.filter((flag) => flag.status === 'open').length}</b></div></div>
        <div className="business-report-grid"><section><h4>Request category totals</h4>{[...requests.reduce((totals, request) => totals.set(request.category, (totals.get(request.category) ?? 0) + request.amount), new Map<string, number>())].map(([name, total]) => <div key={name}><span>{name}</span><b>{currency(total)}</b></div>)}{!requests.length && <p>No requests to summarize.</p>}</section><section><h4>Payment status</h4>{(['pending', 'successful', 'failed'] as const).map((status) => <div key={status}><span>{status}</span><b>{data.payments.filter((payment) => payment.status === status).length}</b></div>)}</section></div>
        <div className="business-provider-note">Payment provider: unavailable. Set up a provider adapter, server-side signing secret, and verified webhook deployment before accepting payment callbacks.</div>
      </section>}

      {!loading && data && tab === 'Members' && <div className="business-two-column">
        <section className="panel business-list-card">
          <div className="business-section-heading"><div><h3>Memberships <span>{data.members.length}</span></h3><p>Access is enforced by server-side business roles.</p></div></div>
          <div className="business-member-list">{data.members.map((member) => <div key={member.id}><span>{member.role === 'owner' ? 'Owner' : member.role === 'manager' ? 'Manager' : 'Employee'}</span><code>{member.user_id}</code><small>{member.created_at.slice(0, 10)}</small></div>)}</div>
        </section>
        {selectedBusiness.role === 'owner' ? <form className="panel business-form-card" onSubmit={(event) => void inviteMember(event)}>
          <span className="eyebrow">OWNER ACTION</span><h3>Invite a team member</h3><p>An invitation email is sent only when server-side SMTP is configured.</p>
          <label>Email<input type="email" required value={inviteEmail} onChange={(event) => setInviteEmail(event.target.value)} placeholder="person@company.com"/></label>
          <label>Role<select value={inviteRole} onChange={(event) => setInviteRole(event.target.value as 'manager' | 'employee')}><option value="employee">Employee</option><option value="manager">Manager</option></select></label>
          <button className="primary-button" disabled={busy || !inviteEmail.trim()}><MailPlus size={15}/> Send invitation</button>
        </form> : <div className="panel business-form-card"><h3>Membership access</h3><p>Only business owners can invite team members or change membership roles.</p></div>}
      </div>}
    </>}

    {authorization && decisionRequest && <div className="expense-modal-backdrop"><section className="panel business-authorization-modal" role="dialog" aria-modal="true" aria-labelledby="authorization-heading">
      <button className="business-modal-close" onClick={() => { setAuthorization(null); setDecisionRequest(null); setReviewReference(''); setQrReviewRequestId(''); setOtp('') }} aria-label="Close approval dialog"><X size={18}/></button>
      <span className="eyebrow">SINGLE-USE REQUEST AUTHORIZATION</span><h2 id="authorization-heading">Review {currency(decisionRequest.amount)} request</h2>
      <p>We sent a 6-digit application code to the owner’s signed-in email. It expires at {new Date(authorization.expiresAt).toLocaleTimeString()} and is limited to five attempts.</p>
      {authorization.image && <img src={authorization.image} alt="Short-lived QR link for authenticated owner review"/>}
      <small>QR contains only a short-lived review reference. Sign-in and the emailed code are still required. Never use a bank OTP, UPI PIN, or banking password.</small>
      <label>Application authorization code<input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={otp} onChange={(event) => setOtp(event.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="6-digit code"/></label>
      <div className="business-decision-actions"><button className="secondary-button" disabled={busy || otp.length !== 6} onClick={() => void makeDecision('rejected')}>Reject</button><button className="primary-button" disabled={busy || otp.length !== 6} onClick={() => void makeDecision('approved')}>{busy ? <LoaderCircle size={15} className="spin"/> : <ShieldCheck size={15}/>} Approve</button></div>
      {error && <p className="business-inline-error" role="alert">{error}</p>}
    </section></div>}

    {resolvingFlag && <div className="expense-modal-backdrop"><section className="panel business-authorization-modal" role="dialog" aria-modal="true" aria-labelledby="resolve-heading">
      <button className="business-modal-close" onClick={() => setResolvingFlag(null)} aria-label="Close resolution dialog"><X size={18}/></button>
      <span className="eyebrow">RECONCILIATION REVIEW</span><h2 id="resolve-heading">Resolve: {readableFlag(resolvingFlag.reason)}</h2><p>{resolvingFlag.details}</p>
      <label>Related request<select value={resolutionRequestId} onChange={(event) => setResolutionRequestId(event.target.value)}><option value="">No request link</option>{requests.map((request) => <option key={request.id} value={request.id}>{request.merchant || request.purpose} · {currency(request.amount)}</option>)}</select></label>
      <label>Related bank transaction<select value={resolutionTransactionId} onChange={(event) => setResolutionTransactionId(event.target.value)}><option value="">No transaction link</option>{transactions.map((transaction) => <option key={transaction.id} value={transaction.id}>{transaction.transaction_date} · {transaction.description} · {currency(Math.abs(transaction.amount))}</option>)}</select></label>
      <label>Resolution notes<textarea required maxLength={1000} value={resolutionText} onChange={(event) => setResolutionText(event.target.value)} placeholder="Explain what was reviewed and how it was resolved."/></label>
      <button className="primary-button" disabled={busy || !resolutionText.trim()} onClick={() => void resolveFlag()}>{busy ? <LoaderCircle size={15} className="spin"/> : <Check size={15}/>} Mark reviewed</button>
    </section></div>}
    <p className="business-footer-note">{notificationsUnread ? `${notificationsUnread} unread notification${notificationsUnread === 1 ? '' : 's'}. ` : ''}Bank aggregation and payment initiation remain unavailable until external providers are configured.</p>
  </section>
}
