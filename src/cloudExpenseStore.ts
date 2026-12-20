import {
  apiConfiguration,
  apiDeleteExpense,
  apiLoadBudgets,
  apiLoadExpenses,
  apiSaveBudgets,
  apiSaveExpense,
  subscribeToApiEvents,
  type APIUser,
} from './api'
import type { ExpenseRecord, MonthlyBudget } from './expenseStore'

export type CloudConfiguration = ReturnType<typeof apiConfiguration>
export type User = APIUser

export const cloudConfiguration = apiConfiguration
export const loadCloudExpenses = (_userId: string) => apiLoadExpenses()
export const saveCloudExpense = (_expense: ExpenseRecord, _userId: string) => apiSaveExpense(_expense)
export const deleteCloudExpense = (id: string, _userId: string, version: number) => apiDeleteExpense(id, version)
export const loadCloudBudgets = (_userId: string) => apiLoadBudgets()
export const saveCloudBudgets = (budgets: MonthlyBudget[], previous: MonthlyBudget[], _userId: string) => apiSaveBudgets(budgets, previous)

export function subscribeToCloudData(
  _userId: string,
  onChange: () => void,
  onStatus: (connected: boolean, detail?: string) => void,
) {
  return subscribeToApiEvents(() => onChange(), onStatus)
}
