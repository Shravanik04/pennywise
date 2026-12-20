import { apiRequest, subscribeToApiEvents, apiUploadReceipt, apiOpenReceipt } from './api'
import type { APIUser } from './api'

export type User = APIUser
export type BusinessRole = 'owner' | 'manager' | 'employee'
export type Business = { id: string; name: string; owner_id: string; role: BusinessRole; created_at: string }
export type BusinessRequest = {
  id: string
  business_id: string
  requester_id: string
  purpose: string
  merchant: string | null
  amount: number
  currency: string
  category: string
  transaction_date: string
  status: 'pending' | 'approved' | 'rejected'
  decided_by: string | null
  decided_at: string | null
  created_at: string
}
export type BusinessMember = { id: string; user_id: string; role: BusinessRole; created_at: string }
export type BankTransaction = {
  id: string
  transaction_date: string
  description: string
  amount: number
  currency: string
  provider_reference: string | null
  transaction_fingerprint: string
  matched_request_id: string | null
}
export type Payment = {
  id: string
  request_id: string
  amount: number
  currency: string
  status: 'pending' | 'successful' | 'failed'
  provider: string | null
  provider_reference: string | null
  updated_at: string
}
export type ReconciliationResult = {
  id: string
  request_id: string | null
  bank_transaction_id: string | null
  reason: string
  details: string
  status: 'open' | 'resolved'
  resolution: string | null
  created_at: string
}
export type BusinessWorkspaceData = {
  requests: BusinessRequest[]
  members: BusinessMember[]
  receipts: Array<{ id: string; request_id: string | null; expense_id: string | null; file_name: string; created_at: string }>
  payments: Payment[]
  transactions: BankTransaction[]
  reconciliations: ReconciliationResult[]
  notifications: Array<{ id: string; kind: string; message: string; read_at: string | null; created_at: string }>
}

export async function loadBusinesses(_userId: string): Promise<Business[]> {
  return apiRequest<Business[]>('/businesses')
}

export async function createBusiness(name: string, _user: User): Promise<Business> {
  return apiRequest<Business>('/businesses', { method: 'POST', body: JSON.stringify({ name: name.trim() }) })
}

export async function loadBusinessWorkspace(businessId: string, _userId: string): Promise<BusinessWorkspaceData> {
  return apiRequest<BusinessWorkspaceData>(`/businesses/${encodeURIComponent(businessId)}/workspace`)
}

export async function submitBusinessRequest(input: {
  businessId: string
  userId: string
  purpose: string
  merchant: string
  amount: number
  category: string
  date: string
}) {
  return apiRequest<BusinessRequest>(`/businesses/${encodeURIComponent(input.businessId)}/requests`, {
    method: 'POST',
    body: JSON.stringify({
      purpose: input.purpose.trim(),
      merchant: input.merchant.trim() || null,
      amount: input.amount,
      currency: 'INR',
      category: input.category,
      date: input.date,
    }),
  })
}

export async function inviteBusinessMember(businessId: string, email: string, role: 'manager' | 'employee') {
  await apiRequest(`/businesses/${encodeURIComponent(businessId)}/invitations`, {
    method: 'POST',
    body: JSON.stringify({ email: email.trim(), role }),
  })
}

export function acceptBusinessInvitation(token: string) {
  return apiRequest<{ businessId: string }>('/invitations/accept', { method: 'POST', body: JSON.stringify({ token }) })
}

export function requestApprovalCode(requestId: string) {
  return apiRequest<{ qrReference: string; expiresAt: string; deliveryConfigured: boolean }>(
    `/requests/${encodeURIComponent(requestId)}/authorization`,
    { method: 'POST' },
  )
}

export async function decideBusinessRequest(requestId: string, decision: 'approved' | 'rejected', otp: string, qrReference: string) {
  return apiRequest(`/requests/${encodeURIComponent(requestId)}/decision`, {
    method: 'POST',
    body: JSON.stringify({ decision, otp, qrReference }),
  })
}

export function resolveQrReview(qrReference: string) {
  return apiRequest<{ requestId: string; expiresAt: string; request: BusinessRequest }>(
    `/authorizations/qr/${encodeURIComponent(qrReference)}`,
  )
}

export async function uploadPrivateReceipt(input: {
  userId: string
  file: File
  expenseId?: string
  requestId?: string
}) {
  if (input.file.size > 15 * 1024 * 1024) throw new Error('Receipt files must be 15 MB or smaller.')
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/bmp', 'application/pdf'].includes(input.file.type)) {
    throw new Error('Unsupported receipt type. Choose a JPG, PNG, WEBP, BMP, or PDF file.')
  }
  if (Boolean(input.expenseId) === Boolean(input.requestId)) throw new Error('Choose exactly one expense or business request for this receipt.')
  return apiUploadReceipt(input.file, input.expenseId, input.requestId)
}

export async function openPrivateReceipt(receiptId: string) {
  await apiOpenReceipt(receiptId)
  return true
}

export function deletePrivateReceipt(receiptId: string) {
  return apiRequest<void>(`/receipts/${encodeURIComponent(receiptId)}`, { method: 'DELETE' })
}

export async function openPrivateExpenseReceipt(expenseId: string) {
  const receipt = await apiRequest<{ id: string } | null>(`/expenses/${encodeURIComponent(expenseId)}/receipt`)
  if (!receipt) return false
  await apiOpenReceipt(receipt.id)
  return true
}

export function subscribeToBusinessData(
  _userId: string,
  _businessIds: string[],
  onChange: () => void,
  onStatus: (connected: boolean, detail?: string) => void,
) {
  return subscribeToApiEvents((event) => {
    if (event.businessId) onChange()
  }, onStatus)
}

type BankImportRow = {
  date: string
  description: string
  amount: number
  reference: string
  fingerprint: string
}
export type PersonalBankTransaction = {
  id: string
  date: string
  description: string
  amount: number
  currency: string
  reference: string | null
  fingerprint: string
}

export async function loadPersonalBankTransactions() {
  return apiRequest<PersonalBankTransaction[]>('/bank-transactions')
}

const bankImportPayload = (businessId: string | null, transactions: BankImportRow[]) => ({
  ...(businessId ? { business_id: businessId } : {}),
  transactions: transactions.map((item) => ({
    date: item.date,
    description: item.description,
    amount: item.amount,
    currency: 'INR',
    reference: item.reference || null,
    fingerprint: item.fingerprint,
  })),
})

export function previewBankTransactions(businessId: string | null, transactions: BankImportRow[]) {
  return apiRequest<{ duplicateFingerprints: string[]; duplicateCount: number; validCount: number }>('/bank-transactions/preview', {
    method: 'POST',
    body: JSON.stringify(bankImportPayload(businessId, transactions)),
  })
}

export async function importBankTransactions(businessId: string | null, transactions: BankImportRow[]) {
  return apiRequest<{ imported: number; duplicates: number; skipped: number }>('/bank-transactions/import', {
    method: 'POST',
    body: JSON.stringify(bankImportPayload(businessId, transactions)),
  })
}

export function runBusinessReconciliation(businessId: string) {
  return apiRequest<{ created: number }>(`/businesses/${encodeURIComponent(businessId)}/reconciliation/run`, { method: 'POST' })
}

export function resolveReconciliationFlag(id: string, resolution: string, requestId: string | null, transactionId: string | null) {
  return apiRequest(`/reconciliation/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ resolution, request_id: requestId, bank_transaction_id: transactionId }),
  })
}

export function markNotificationRead(notificationId: string) {
  return apiRequest(`/notifications/${encodeURIComponent(notificationId)}/read`, { method: 'PATCH' })
}
