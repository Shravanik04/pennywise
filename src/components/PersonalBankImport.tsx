import { useEffect, useState } from 'react'
import { Check, LoaderCircle, Upload } from 'lucide-react'
import { bankFingerprint, parseBankAmount, parseBankDate, parseCsv } from '../bankCsv'
import { importBankTransactions, loadPersonalBankTransactions, previewBankTransactions, type PersonalBankTransaction } from '../businessStore'
import { subscribeToApiEvents } from '../api'

type Props = { enabled: boolean; onNotify: (message: string) => void }
type ImportRow = { line: number; date: string; description: string; amount: number; reference: string; fingerprint: string; error: string }
type Columns = { date: number; description: number; amount: number; reference: number }

function guessColumn(headers: string[], pattern: RegExp) {
  return headers.findIndex((header) => pattern.test(header.trim().toLowerCase()))
}

async function buildRows(rows: string[][], columns: Columns): Promise<ImportRow[]> {
  return Promise.all(rows.slice(1).map(async (row, index) => {
    const date = parseBankDate(row[columns.date] ?? '')
    const description = (row[columns.description] ?? '').trim()
    const amount = parseBankAmount(row[columns.amount] ?? '')
    const reference = columns.reference >= 0 ? (row[columns.reference] ?? '').trim() : ''
    const error = !date ? 'Invalid date' : !description ? 'Description is required' : amount === null ? 'Amount must be a non-zero number' : ''
    const fingerprint = date && description && amount !== null
      ? await bankFingerprint({ date, description, amount, reference })
      : ''
    return { line: index + 2, date: date ?? '', description, amount: amount ?? 0, reference, fingerprint, error }
  }))
}

export default function PersonalBankImport({ enabled, onNotify }: Props) {
  const [headers, setHeaders] = useState<string[]>([])
  const [sourceRows, setSourceRows] = useState<string[][]>([])
  const [rows, setRows] = useState<ImportRow[]>([])
  const [columns, setColumns] = useState<Columns>({ date: 0, description: 0, amount: 0, reference: -1 })
  const [duplicates, setDuplicates] = useState<Set<string>>(new Set())
  const [duplicateCount, setDuplicateCount] = useState(0)
  const [previewReady, setPreviewReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [history, setHistory] = useState<PersonalBankTransaction[]>([])
  const [historyError, setHistoryError] = useState('')
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyKey, setHistoryKey] = useState(0)

  useEffect(() => {
    if (!enabled) {
      setHistory([])
      setHistoryError('')
      return
    }
    let active = true
    setHistoryLoading(true)
    setHistoryError('')
    void loadPersonalBankTransactions().then((transactions) => {
      if (active) setHistory(transactions)
    }).catch((caught: unknown) => {
      if (active) setHistoryError(caught instanceof Error ? caught.message : 'Could not load imported bank transactions.')
    }).finally(() => {
      if (active) setHistoryLoading(false)
    })
    return () => { active = false }
  }, [enabled, historyKey])

  useEffect(() => {
    if (!enabled) return
    return subscribeToApiEvents((event) => {
      if (event.resource === 'bank_transaction' && !event.businessId) {
        setHistoryKey((key) => key + 1)
      }
    }, () => undefined)
  }, [enabled])

  const analyze = async (data: string[][], selected: Columns) => {
    setBusy(true)
    setError('')
    setPreviewReady(false)
    try {
      if (selected.date < 0 || selected.description < 0 || selected.amount < 0) {
        setRows([])
        setError('Choose date, description, and amount columns before previewing.')
        return
      }
      const parsed = await buildRows(data, selected)
      setRows(parsed)
      if (parsed.some((row) => row.error)) {
        setError('Correct the column mapping or CSV rows before importing.')
        return
      }
      const result = await previewBankTransactions(null, parsed.map(({ date, description, amount, reference, fingerprint }) => ({
        date, description, amount, reference, fingerprint,
      })))
      setDuplicates(new Set(result.duplicateFingerprints))
      setDuplicateCount(result.duplicateCount)
      setPreviewReady(true)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not validate this bank CSV.')
    } finally {
      setBusy(false)
    }
  }

  const chooseFile = async (file?: File) => {
    setError('')
    setRows([])
    setPreviewReady(false)
    setDuplicates(new Set())
    setDuplicateCount(0)
    if (!file) return
    if (file.size > 10 * 1024 * 1024) {
      setError('CSV files must be 10 MB or smaller.')
      return
    }
    try {
      const parsed = parseCsv(await file.text())
      const nextHeaders = parsed[0].map((header, index) => index === 0 ? header.replace(/^\uFEFF/, '') : header)
      const nextColumns = {
        date: guessColumn(nextHeaders, /date|posted|transaction/),
        description: guessColumn(nextHeaders, /description|details|merchant|narration/),
        amount: guessColumn(nextHeaders, /amount|debit|credit|withdrawal|deposit/),
        reference: guessColumn(nextHeaders, /reference|ref|transaction id/),
      }
      if (nextColumns.date < 0 || nextColumns.description < 0 || nextColumns.amount < 0) {
        setError('Choose the date, description, and amount columns to preview this file.')
      }
      setHeaders(nextHeaders)
      setSourceRows(parsed)
      setColumns(nextColumns)
      if (nextColumns.date >= 0 && nextColumns.description >= 0 && nextColumns.amount >= 0) {
        await analyze(parsed, nextColumns)
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not read this CSV file.')
    }
  }

  const changeColumn = (key: keyof Columns, value: number) => {
    const next = { ...columns, [key]: value }
    setColumns(next)
    if (sourceRows.length) void analyze(sourceRows, next)
  }

  const confirmImport = async () => {
    const importRows = rows.filter((row) => !row.error && !duplicates.has(row.fingerprint))
    if (!previewReady || !importRows.length) return
    if (!window.confirm(`Import ${importRows.length} transaction${importRows.length === 1 ? '' : 's'} into your personal account? ${duplicateCount} duplicate row${duplicateCount === 1 ? ' will' : 's will'} be skipped.`)) return
    setBusy(true)
    setError('')
    try {
      const result = await importBankTransactions(null, importRows.map(({ date, description, amount, reference, fingerprint }) => ({
        date, description, amount, reference, fingerprint,
      })))
      onNotify(`Imported ${result.imported} transaction${result.imported === 1 ? '' : 's'}; skipped ${result.duplicates} duplicate${result.duplicates === 1 ? '' : 's'}.`)
      setRows([])
      setHeaders([])
      setSourceRows([])
      setDuplicates(new Set())
      setDuplicateCount(0)
      setPreviewReady(false)
      setHistoryKey((key) => key + 1)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not import bank transactions.')
    } finally {
      setBusy(false)
    }
  }

  const validCount = rows.filter((row) => !row.error && !duplicates.has(row.fingerprint)).length
  const selectColumn = (label: string, value: number, onChange: (value: number) => void, allowNone = false) => (
    <label className="settings-field"><span>{label}</span><select value={value} onChange={(event) => onChange(Number(event.target.value))}>
      <option value={-1}>{allowNone ? 'Not provided' : 'Select a column'}</option>
      {headers.map((header, index) => <option key={`${label}-${index}`} value={index}>{header || `Column ${index + 1}`}</option>)}
    </select></label>
  )

  return <section className="panel settings-card">
    <div className="settings-card-heading"><div><h3>Personal bank CSV import</h3><p>Preview and map columns before adding transactions to your signed-in account. Existing and repeated rows are skipped.</p></div></div>
    {!enabled && <p className="settings-storage-note">Sign in to import account-scoped bank transactions. Direct bank connections are not configured.</p>}
    {enabled && <>
      <label className="settings-action-row"><span><b>Select a bank statement</b><span>CSV only · up to 10 MB</span></span><span className="secondary-button"><Upload size={15}/> Choose CSV<input type="file" accept=".csv,text/csv" hidden onChange={(event) => { void chooseFile(event.target.files?.[0]); event.currentTarget.value = '' }}/></span></label>
      {headers.length > 0 && <div className="bank-import-columns">
        {selectColumn('Date column', columns.date, (value) => changeColumn('date', value))}
        {selectColumn('Description column', columns.description, (value) => changeColumn('description', value))}
        {selectColumn('Amount column', columns.amount, (value) => changeColumn('amount', value))}
        {selectColumn('Reference column', columns.reference, (value) => changeColumn('reference', value), true)}
      </div>}
      {rows.length > 0 && <><p className="import-summary">{validCount} new · {duplicateCount} duplicate · {rows.filter((row) => row.error).length} invalid</p>
        <div className="import-preview">{rows.slice(0, 6).map((row) => <div key={row.line} className={row.error ? 'invalid' : duplicates.has(row.fingerprint) ? 'duplicate' : ''}><span>Row {row.line}</span><span>{row.date || 'Invalid date'}</span><span>{row.description || row.error}</span><b>{row.amount ? `₹${Math.abs(row.amount).toFixed(2)}` : '—'}</b></div>)}</div>
        <button className="primary-button" disabled={!previewReady || busy || !validCount || rows.some((row) => row.error)} onClick={() => void confirmImport()}>{busy ? <LoaderCircle size={15} className="spin"/> : <Check size={15}/>} Confirm import</button>
      </>}
    </>}
    {busy && rows.length === 0 && <p className="settings-storage-note" role="status">Validating CSV preview…</p>}
    {error && <p className="settings-error" role="alert">{error}</p>}
    {enabled && <div className="personal-bank-history">
      <div className="settings-card-heading"><div><h3>Imported transactions</h3><p>Personal account records only.</p></div></div>
      {historyLoading ? <p className="settings-storage-note" role="status">Loading imported transactions…</p>
        : historyError ? <p className="settings-error" role="alert">{historyError} <button className="secondary-button" onClick={() => setHistoryKey((key) => key + 1)}>Retry</button></p>
          : history.length ? <div className="import-preview">{history.slice(0, 8).map((transaction) => <div key={transaction.id}><span>{transaction.date}</span><span>{transaction.currency}</span><span>{transaction.description}</span><b>{transaction.amount.toLocaleString('en-IN', { style: 'currency', currency: transaction.currency })}</b></div>)}</div>
            : <p className="settings-storage-note">No bank transactions have been imported.</p>}
    </div>}
  </section>
}
