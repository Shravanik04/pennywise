import type { ExpenseRecord, MonthlyBudget } from './expenseStore'

const DATABASE = 'pennywise-local'
const CACHE = 'account-cache'
const PENDING = 'pending-sync'
const sortedExpenses = (items: ExpenseRecord[]) => items.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt)

export type PendingChange = {
  key: string
  ownerId: string
  entity: 'expense' | 'budgets'
  action: 'save' | 'delete' | 'replace' | 'receipt'
  status: 'pending' | 'failed' | 'conflict'
  record?: ExpenseRecord
  receiptFile?: File
  budgets?: MonthlyBudget[]
  previousBudgets?: MonthlyBudget[]
  baseVersion?: number
  error?: string
  createdAt: number
}

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 4)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('expenses')) request.result.createObjectStore('expenses', { keyPath: 'id' })
      if (!request.result.objectStoreNames.contains('receipts')) request.result.createObjectStore('receipts', { keyPath: 'id' })
      if (!request.result.objectStoreNames.contains('metadata')) request.result.createObjectStore('metadata')
      if (!request.result.objectStoreNames.contains(CACHE)) request.result.createObjectStore(CACHE, { keyPath: 'key' })
      if (!request.result.objectStoreNames.contains(PENDING)) request.result.createObjectStore(PENDING, { keyPath: 'key' })
    }
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close()
      resolve(request.result)
    }
    request.onerror = () => reject(request.error ?? new Error('Could not open private account cache.'))
    request.onblocked = () => reject(new Error('Close other Pennywise tabs before upgrading local account storage.'))
  })
}

async function transaction<T>(
  stores: string | string[],
  mode: IDBTransactionMode,
  run: (tx: IDBTransaction) => IDBRequest<T> | undefined,
) {
  const db = await openDatabase()
  return new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(stores, mode)
    let result: T | undefined
    try {
      const request = run(tx)
      if (request) {
        request.onsuccess = () => { result = request.result }
        request.onerror = () => reject(request.error ?? new Error('Could not update private account data.'))
      }
    } catch (error) {
      reject(error)
      return
    }
    tx.oncomplete = () => resolve(result)
    tx.onerror = () => reject(tx.error ?? new Error('Could not update private account data.'))
    tx.onabort = () => reject(tx.error ?? new Error('The local account update was interrupted.'))
  })
}

const expenseKey = (ownerId: string, id: string) => `${ownerId}:expense:${id}`
const budgetKey = (ownerId: string) => `${ownerId}:budgets`
const pendingExpenseKey = (ownerId: string, id: string) => `${ownerId}:expense:${id}`
const pendingBudgetKey = (ownerId: string) => `${ownerId}:budgets`

export async function loadAccountExpenses(ownerId: string): Promise<ExpenseRecord[]> {
  const rows = await transaction<Array<{ ownerId: string; entity: string; data: ExpenseRecord }>>(CACHE, 'readonly', (tx) => tx.objectStore(CACHE).getAll())
  const pending = await loadPendingChanges(ownerId)
  const records = new Map((rows ?? []).filter((row) => row.ownerId === ownerId && row.entity === 'expense').map((row) => [row.data.id, row.data]))
  for (const change of pending) {
    if (change.entity !== 'expense' || change.status === 'conflict' || change.status === 'failed') continue
    if (change.action === 'delete') records.delete(change.key.split(':').pop() ?? '')
    else if (change.record) records.set(change.record.id, change.record)
  }
  return sortedExpenses([...records.values()])
}

export async function loadAccountBudgets(ownerId: string): Promise<MonthlyBudget[]> {
  const row = await transaction<{ ownerId: string; entity: string; data: MonthlyBudget[] }>(CACHE, 'readonly', (tx) => tx.objectStore(CACHE).get(budgetKey(ownerId)))
  const pending = (await loadPendingChanges(ownerId)).find((item) => item.entity === 'budgets')
  if (pending?.status === 'pending' && pending.action === 'replace') return pending.budgets ?? []
  return row?.data ?? []
}

export async function cacheAccountExpenses(ownerId: string, expenses: ExpenseRecord[]) {
  const rows = await transaction<Array<{ key: string; ownerId: string; entity: string }>>(CACHE, 'readonly', (tx) => tx.objectStore(CACHE).getAll())
  const tx = (await openDatabase()).transaction(CACHE, 'readwrite')
  const store = tx.objectStore(CACHE)
  for (const row of rows ?? []) {
    if (row.ownerId === ownerId && row.entity === 'expense') store.delete(row.key)
  }
  for (const expense of expenses) store.put({ key: expenseKey(ownerId, expense.id), ownerId, entity: 'expense', data: expense })
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('Could not cache account expenses.'))
    tx.onabort = () => reject(tx.error ?? new Error('Caching account expenses was interrupted.'))
  })
}

export async function cacheAccountExpense(ownerId: string, expense: ExpenseRecord) {
  await transaction(CACHE, 'readwrite', (tx) => tx.objectStore(CACHE).put({
    key: expenseKey(ownerId, expense.id), ownerId, entity: 'expense', data: expense,
  }))
}

export async function cacheAccountBudgets(ownerId: string, budgets: MonthlyBudget[]) {
  await transaction(CACHE, 'readwrite', (tx) => tx.objectStore(CACHE).put({
    key: budgetKey(ownerId), ownerId, entity: 'budgets', data: budgets,
  }))
}

export async function removeCachedAccountExpense(ownerId: string, id: string) {
  await transaction(CACHE, 'readwrite', (tx) => tx.objectStore(CACHE).delete(expenseKey(ownerId, id)))
}

export async function loadPendingChanges(ownerId: string) {
  const changes = await transaction<PendingChange[]>(PENDING, 'readonly', (tx) => tx.objectStore(PENDING).getAll())
  return (changes ?? []).filter((item) => item.ownerId === ownerId).sort((a, b) => a.createdAt - b.createdAt)
}

async function loadPendingByKey(key: string) {
  return transaction<PendingChange>(PENDING, 'readonly', (tx) => tx.objectStore(PENDING).get(key))
}

export async function queueExpenseSave(ownerId: string, record: ExpenseRecord, receiptFile?: File) {
  const key = pendingExpenseKey(ownerId, record.id)
  const previous = await loadPendingByKey(key)
  const baseVersion = previous?.baseVersion ?? record.serverVersion
  await transaction(PENDING, 'readwrite', (tx) => tx.objectStore(PENDING).put({
    key,
    ownerId,
    entity: 'expense',
    action: receiptFile ? 'save' : previous?.action === 'receipt' ? 'receipt' : 'save',
    status: 'pending',
    record,
    receiptFile: receiptFile ?? previous?.receiptFile,
    baseVersion,
    createdAt: previous?.createdAt ?? Date.now(),
  } satisfies PendingChange))
  await cacheAccountExpense(ownerId, record)
}

export async function queueExpenseDelete(ownerId: string, id: string, version?: number) {
  const key = pendingExpenseKey(ownerId, id)
  const previous = await loadPendingByKey(key)
  if (previous?.baseVersion === undefined && !version) {
    await transaction(PENDING, 'readwrite', (tx) => tx.objectStore(PENDING).delete(key))
    await removeCachedAccountExpense(ownerId, id)
    return
  }
  await transaction(PENDING, 'readwrite', (tx) => tx.objectStore(PENDING).put({
    key,
    ownerId,
    entity: 'expense',
    action: 'delete',
    status: 'pending',
    baseVersion: previous?.baseVersion ?? version,
    createdAt: previous?.createdAt ?? Date.now(),
  } satisfies PendingChange))
  await removeCachedAccountExpense(ownerId, id)
}

export async function queueBudgetReplace(ownerId: string, budgets: MonthlyBudget[], previousBudgets: MonthlyBudget[]) {
  const key = pendingBudgetKey(ownerId)
  const pending = await loadPendingByKey(key)
  await transaction(PENDING, 'readwrite', (tx) => tx.objectStore(PENDING).put({
    key,
    ownerId,
    entity: 'budgets',
    action: 'replace',
    status: 'pending',
    budgets,
    previousBudgets: pending?.previousBudgets ?? previousBudgets,
    createdAt: pending?.createdAt ?? Date.now(),
  } satisfies PendingChange))
  await cacheAccountBudgets(ownerId, budgets)
}

export async function removePendingChange(key: string) {
  await transaction(PENDING, 'readwrite', (tx) => tx.objectStore(PENDING).delete(key))
}

export async function updatePendingChange(change: PendingChange) {
  await transaction(PENDING, 'readwrite', (tx) => tx.objectStore(PENDING).put(change))
}

export async function resetFailedChanges(ownerId: string) {
  const changes = await loadPendingChanges(ownerId)
  for (const change of changes) {
    if (change.status === 'failed') {
      await updatePendingChange({ ...change, status: 'pending', error: undefined })
    }
  }
}

export async function discardConflicts(ownerId: string) {
  const changes = await loadPendingChanges(ownerId)
  for (const change of changes) {
    if (change.status === 'conflict') await removePendingChange(change.key)
  }
}

export async function clearAccountCache(ownerId: string) {
  const [rows, changes] = await Promise.all([
    transaction<Array<{ key: string; ownerId: string }>>(CACHE, 'readonly', (tx) => tx.objectStore(CACHE).getAll()),
    loadPendingChanges(ownerId),
  ])
  const tx = (await openDatabase()).transaction([CACHE, PENDING], 'readwrite')
  for (const row of rows ?? []) if (row.ownerId === ownerId) tx.objectStore(CACHE).delete(row.key)
  for (const change of changes) tx.objectStore(PENDING).delete(change.key)
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('Could not clear this account’s local cache.'))
    tx.onabort = () => reject(tx.error ?? new Error('Clearing the account cache was interrupted.'))
  })
}
