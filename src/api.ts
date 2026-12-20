import type { ExpenseRecord, MonthlyBudget } from './expenseStore'

export type APIUser = { id: string; email: string; display_name: string | null }
export type APIConfiguration = { mode: 'configured' } | { mode: 'missing'; message: string } | { mode: 'invalid'; message: string }
export type APIEvent = { resource: string; action: string; objectId: string; businessId: string | null }

const configuredUrl = import.meta.env.VITE_API_BASE_URL?.trim() ?? ''
const TOKEN_KEY = 'pennywise-api-token'
const USER_KEY = 'pennywise-api-user'

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'ApiError'
  }
}

export class ApiNetworkError extends Error {
  constructor(message = 'The Pennywise API could not be reached. Your changes can be queued on this device.') {
    super(message)
    this.name = 'ApiNetworkError'
  }
}

export function apiConfiguration(): APIConfiguration {
  if (!configuredUrl) return { mode: 'missing', message: 'FastAPI is not configured. Personal data stays in this browser; sign-in and business features are unavailable.' }
  try {
    const url = new URL(configuredUrl)
    if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
      throw new Error('Use HTTPS for the Pennywise API.')
    }
    return { mode: 'configured' }
  } catch {
    return { mode: 'invalid', message: 'VITE_API_BASE_URL is invalid. The app will not send account data until it is corrected.' }
  }
}

export const isApiConfigured = () => apiConfiguration().mode === 'configured'
const baseUrl = () => configuredUrl.replace(/\/+$/, '')

export function getAccessToken() {
  return typeof window === 'undefined' ? null : window.sessionStorage.getItem(TOKEN_KEY)
}

export function saveAccessToken(token: string) {
  window.sessionStorage.setItem(TOKEN_KEY, token)
}

export function saveSessionUser(user: APIUser) {
  window.sessionStorage.setItem(USER_KEY, JSON.stringify(user))
}

export function getSessionUser(): APIUser | null {
  const saved = window.sessionStorage.getItem(USER_KEY)
  if (!saved) return null
  try {
    const user = JSON.parse(saved) as Partial<APIUser>
    return typeof user.id === 'string' && typeof user.email === 'string'
      ? { id: user.id, email: user.email, display_name: typeof user.display_name === 'string' ? user.display_name : null }
      : null
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}

export function clearAccessToken() {
  window.sessionStorage.removeItem(TOKEN_KEY)
  window.sessionStorage.removeItem(USER_KEY)
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  const token = getAccessToken()
  if (token) headers.set('Authorization', `Bearer ${token}`)
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  let response: Response
  try {
    response = await fetch(`${baseUrl()}${path}`, { ...init, headers })
  } catch (error) {
    if (error instanceof TypeError) throw new ApiNetworkError()
    throw error
  }
  if (!response.ok) {
    let message = `Pennywise API request failed (${response.status}).`
    try {
      const body = await response.json() as { detail?: unknown }
      if (typeof body.detail === 'string') message = body.detail
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
    }
    throw new ApiError(message, response.status)
  }
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

export async function apiSignIn(email: string, password: string) {
  const response = await apiRequest<{ access_token: string; user: APIUser }>('/auth/token', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  })
  saveAccessToken(response.access_token)
  saveSessionUser(response.user)
  return response.user
}

export async function apiRegister(email: string, password: string, displayName?: string) {
  const response = await apiRequest<{ access_token: string; user: APIUser }>('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email, password, display_name: displayName || null }),
  })
  saveAccessToken(response.access_token)
  saveSessionUser(response.user)
  return response.user
}

export async function apiGetMe() {
  const user = await apiRequest<APIUser>('/auth/me')
  saveSessionUser(user)
  return user
}

export function apiSignOut() {
  clearAccessToken()
}

export const requestPasswordReset = (email: string) => apiRequest<{ message: string }>('/auth/password-reset/request', {
  method: 'POST',
  body: JSON.stringify({ email }),
})

export const confirmPasswordReset = (token: string, password: string) => apiRequest<{ message: string }>('/auth/password-reset/confirm', {
  method: 'POST',
  body: JSON.stringify({ token, password }),
})

type ExpenseDTO = {
  id: string; merchant: string; date: string; amount: number; category: string
  entryType: 'expense' | 'income'; items: ExpenseRecord['items']; tax: number | null
  subtotal: number | null; receiptName?: string | null; receiptType?: string | null
  icon: string; tone: string; createdAt: number; version: number
}
type ExpenseInputDTO = Omit<ExpenseDTO, 'version'> & { version?: number }
type BudgetDTO = { id: string; category: string; limit: number; version: number }

const toExpenseDTO = (item: ExpenseRecord): ExpenseInputDTO => ({
  id: item.id,
  merchant: item.merchant,
  date: item.date,
  amount: item.amount,
  category: item.category,
  entryType: item.entryType ?? 'expense',
  items: item.items,
  tax: item.tax,
  subtotal: item.subtotal,
  receiptName: item.receiptName ?? null,
  receiptType: item.receiptType ?? null,
  icon: item.icon,
  tone: item.tone,
  createdAt: item.createdAt,
  ...(item.serverVersion ? { version: item.serverVersion } : {}),
})

const fromExpenseDTO = (item: ExpenseDTO): ExpenseRecord => ({
  id: item.id,
  merchant: item.merchant,
  date: item.date,
  amount: Number(item.amount),
  category: item.category,
  entryType: item.entryType,
  items: item.items,
  tax: item.tax === null ? null : Number(item.tax),
  subtotal: item.subtotal === null ? null : Number(item.subtotal),
  ...(item.receiptName ? { receiptName: item.receiptName } : {}),
  ...(item.receiptType ? { receiptType: item.receiptType } : {}),
  icon: item.icon,
  tone: item.tone,
  createdAt: item.createdAt,
  serverVersion: item.version,
})

export async function apiLoadExpenses() {
  return (await apiRequest<ExpenseDTO[]>('/expenses')).map(fromExpenseDTO)
}

export async function apiSaveExpense(expense: ExpenseRecord) {
  const saved = await apiRequest<ExpenseDTO>(`/expenses/${encodeURIComponent(expense.id)}`, {
    method: 'PUT',
    body: JSON.stringify(toExpenseDTO(expense)),
  })
  return fromExpenseDTO(saved)
}

export const apiDeleteExpense = (id: string, version: number) => apiRequest<void>(
  `/expenses/${encodeURIComponent(id)}?version=${version}`,
  { method: 'DELETE' },
)

export async function apiLoadBudgets() {
  const budgets = await apiRequest<BudgetDTO[]>('/budgets')
  return budgets.map((item): MonthlyBudget => ({ id: item.id, category: item.category, limit: Number(item.limit), serverVersion: item.version }))
}

export async function apiSaveBudgets(updated: MonthlyBudget[], previous: MonthlyBudget[]) {
  const response = await apiRequest<BudgetDTO[]>('/budgets', {
    method: 'PUT',
    body: JSON.stringify({
      budgets: updated.map((item) => ({
        id: item.id,
        category: item.category,
        limit: item.limit,
        ...(item.serverVersion ? { version: item.serverVersion } : {}),
      })),
      expectedVersions: Object.fromEntries(previous.map((item) => [item.id, item.serverVersion ?? null])),
    }),
  })
  return response.map((item): MonthlyBudget => ({ id: item.id, category: item.category, limit: Number(item.limit), serverVersion: item.version }))
}

export async function apiUploadReceipt(file: File, expenseId?: string, requestId?: string) {
  const body = new FormData()
  body.set('file', file)
  if (expenseId) body.set('expense_id', expenseId)
  if (requestId) body.set('request_id', requestId)
  return apiRequest<{ id: string; file_name: string }>('/receipts', { method: 'POST', body })
}

export const apiGetExpenseReceipt = (id: string) => apiRequest<{ id: string } | null>(`/expenses/${encodeURIComponent(id)}/receipt`)

export async function apiOpenReceipt(receiptId: string) {
  const token = getAccessToken()
  if (!token) throw new ApiError('Sign in to open this private receipt.', 401)
  let response: Response
  try {
    response = await fetch(`${baseUrl()}/receipts/${encodeURIComponent(receiptId)}/file`, {
      headers: { Authorization: `Bearer ${token}` },
    })
  } catch (error) {
    if (error instanceof TypeError) throw new ApiNetworkError('The private receipt could not be reached while offline.')
    throw error
  }
  if (!response.ok) {
    let message = `Receipt request failed (${response.status}).`
    try {
      const body = await response.json() as { detail?: unknown }
      if (typeof body.detail === 'string') message = body.detail
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
    }
    throw new ApiError(message, response.status)
  }
  const url = URL.createObjectURL(await response.blob())
  window.open(url, '_blank', 'noopener,noreferrer')
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export function subscribeToApiEvents(
  onEvent: (event: APIEvent) => void,
  onStatus: (connected: boolean, detail?: string) => void,
) {
  const controller = new AbortController()
  const seen = new Set<number>()
  let lastEventId = 0
  let stopped = false
  let retryDelay = 1000
  const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms))
  const reportFailure = (error: unknown) => {
    if (error instanceof ApiError && error.status === 401) {
      onStatus(false, 'Your sign-in expired. Sign in again to restore live updates.')
      stopped = true
      return
    }
    onStatus(false, error instanceof Error ? error.message : 'Live updates are disconnected; reconnecting…')
  }
  const run = async () => {
    while (!stopped && !controller.signal.aborted) {
      if (!navigator.onLine) {
        onStatus(false, 'This device is offline. Live updates will reconnect when internet access returns.')
        await wait(retryDelay)
        continue
      }
      try {
        const headers = new Headers({ Authorization: `Bearer ${getAccessToken() ?? ''}`, Accept: 'text/event-stream' })
        if (lastEventId) headers.set('Last-Event-ID', String(lastEventId))
        const response = await fetch(`${baseUrl()}/events/stream`, { headers, signal: controller.signal })
        if (!response.ok) {
          let message = `Live updates failed (${response.status}).`
          try {
            const body = await response.json() as { detail?: unknown }
            if (typeof body.detail === 'string') message = body.detail
          } catch (error) {
            if (!(error instanceof SyntaxError)) throw error
          }
          throw new ApiError(message, response.status)
        }
        if (!response.body) throw new ApiError('The server did not start a live-update stream.', 502)
        onStatus(true)
        retryDelay = 1000
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        while (!stopped && !controller.signal.aborted) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let boundary = buffer.indexOf('\n\n')
          while (boundary >= 0) {
            const frame = buffer.slice(0, boundary)
            buffer = buffer.slice(boundary + 2)
            const eventType = frame.match(/^event:\s*(\S+)$/m)?.[1]
            if (eventType === 'auth-expired') {
              throw new ApiError('Your sign-in expired. Sign in again to restore live updates.', 401)
            }
            const idText = frame.match(/^id:\s*(\d+)$/m)?.[1]
            const dataText = frame.match(/^data:\s*(.+)$/m)?.[1]
            if (idText && dataText) {
              const id = Number(idText)
              if (!seen.has(id)) {
                seen.add(id)
                lastEventId = Math.max(lastEventId, id)
                onEvent(JSON.parse(dataText) as APIEvent)
                if (seen.size > 500) seen.delete(seen.values().next().value as number)
              }
            }
            boundary = buffer.indexOf('\n\n')
          }
        }
        if (!stopped && !controller.signal.aborted) throw new ApiNetworkError('The live-update connection closed. Reconnecting…')
      } catch (error) {
        if (controller.signal.aborted) return
        reportFailure(error)
        if (stopped) return
        await wait(retryDelay)
        retryDelay = Math.min(retryDelay * 2, 30_000)
      }
    }
  }
  void run()
  return () => {
    stopped = true
    controller.abort()
    onStatus(false)
  }
}

export type { ExpenseDTO, BudgetDTO }
