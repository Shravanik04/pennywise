import { ApiError, ApiNetworkError, apiDeleteExpense, apiSaveBudgets, apiSaveExpense, apiUploadReceipt } from './api'
import {
  cacheAccountBudgets,
  cacheAccountExpense,
  loadPendingChanges,
  removeCachedAccountExpense,
  removePendingChange,
  updatePendingChange,
  type PendingChange,
} from './accountCache'

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : 'The change could not be synchronized.'
}

async function markFailed(change: PendingChange, error: unknown) {
  const conflict = error instanceof ApiError && error.status === 409
  await updatePendingChange({
    ...change,
    status: conflict ? 'conflict' : 'failed',
    error: messageOf(error),
  })
}

export async function synchronizeAccountChanges(ownerId: string) {
  const changes = await loadPendingChanges(ownerId)
  let synced = 0
  for (const change of changes) {
    if (change.status !== 'pending') continue
    let activeChange = change
    try {
      if (change.entity === 'expense') {
        if (change.action === 'delete') {
          if (change.baseVersion !== undefined) {
            try {
              await apiDeleteExpense(change.key.split(':').pop() ?? '', change.baseVersion)
            } catch (error) {
              if (!(error instanceof ApiError && error.status === 404)) throw error
            }
          }
          await removeCachedAccountExpense(ownerId, change.key.split(':').pop() ?? '')
          await removePendingChange(change.key)
          synced += 1
          continue
        }
        if (change.action === 'receipt') {
          if (!change.record || !change.receiptFile) throw new Error('A queued receipt is missing its expense or file.')
          await apiUploadReceipt(change.receiptFile, change.record.id)
          await removePendingChange(change.key)
          synced += 1
          continue
        }
        if (!change.record) throw new Error('A queued expense is missing its saved fields.')
        const toSave = { ...change.record, ...(change.baseVersion ? { serverVersion: change.baseVersion } : { serverVersion: undefined }) }
        const saved = await apiSaveExpense(toSave)
        await cacheAccountExpense(ownerId, saved)
        if (change.receiptFile) {
          activeChange = {
            ...change,
            action: 'receipt',
            record: saved,
            baseVersion: saved.serverVersion,
            status: 'pending',
          }
          await updatePendingChange(activeChange)
          await apiUploadReceipt(change.receiptFile, saved.id)
        }
        await removePendingChange(change.key)
        synced += 1
        continue
      }
      if (change.entity === 'budgets' && change.action === 'replace') {
        const savedBudgets = await apiSaveBudgets(change.budgets ?? [], change.previousBudgets ?? [])
        await cacheAccountBudgets(ownerId, savedBudgets)
        await removePendingChange(change.key)
        synced += 1
      }
    } catch (error) {
      if (error instanceof ApiNetworkError) break
      await markFailed(activeChange, error)
    }
  }
  return { synced, pending: (await loadPendingChanges(ownerId)).length }
}
