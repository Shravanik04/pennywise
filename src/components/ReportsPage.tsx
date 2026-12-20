import { useMemo, useState } from 'react'
import { BarChart3, CalendarDays, TrendingDown, TrendingUp } from 'lucide-react'
import type { DateFormat, ExpenseRecord } from '../expenseStore'
import { categoryAllocations, currency, formatDate, todayKey } from '../finance'

type Props = { expenses: ExpenseRecord[]; dateFormat: DateFormat }
type Period = 'day' | 'week' | 'month'

function boundsFor(period: Period) {
  const today = new Date()
  const to = todayKey()
  if (period === 'day') return { from: to, to }
  if (period === 'month') return { from: `${to.slice(0, 7)}-01`, to }
  const weekday = (today.getDay() + 6) % 7
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - weekday)
  const from = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}`
  return { from, to }
}

export default function ReportsPage({ expenses, dateFormat }: Props) {
  const [period, setPeriod] = useState<Period>('week')
  const bounds = boundsFor(period)
  const records = useMemo(() => expenses.filter((expense) => expense.date >= bounds.from && expense.date <= bounds.to), [expenses, bounds.from, bounds.to])
  const outgoing = records.filter((expense) => (expense.entryType ?? 'expense') === 'expense')
  const incoming = records.filter((expense) => expense.entryType === 'income')
  const spent = outgoing.reduce((sum, record) => sum + record.amount, 0)
  const income = incoming.reduce((sum, record) => sum + record.amount, 0)
  const categories = new Map<string, number>()
  outgoing.forEach((expense) => categoryAllocations(expense).forEach(({ category, amount }) => categories.set(category, (categories.get(category) ?? 0) + amount)))
  const categoryRows = [...categories].sort((a, b) => b[1] - a[1])
  const label = period === 'day' ? 'Today' : period === 'week' ? 'This week' : 'This month'

  return <section className="reports-page">
    <header className="reports-heading"><div><span className="eyebrow">PERSONAL FINANCE</span><h2>Reports</h2><p>Summaries use only personal records available to this signed-in account or this browser.</p></div>
      <label className="report-period"><CalendarDays size={16}/><span>Period</span><select value={period} onChange={(event) => setPeriod(event.target.value as Period)}><option value="day">Daily · today</option><option value="week">Weekly · Monday to today</option><option value="month">Monthly · this month</option></select></label>
    </header>
    <div className="report-stat-grid">
      <article className="panel"><span><TrendingDown size={16}/> Spending · {label}</span><b>{currency(spent)}</b><small>{outgoing.length} expense{outgoing.length === 1 ? '' : 's'}</small></article>
      <article className="panel"><span><TrendingUp size={16}/> Income · {label}</span><b>{currency(income)}</b><small>{incoming.length} income record{incoming.length === 1 ? '' : 's'}</small></article>
      <article className="panel"><span><BarChart3 size={16}/> Net · {label}</span><b>{currency(income - spent)}</b><small>Income minus spending</small></article>
    </div>
    <div className="reports-grid">
      <section className="panel report-card"><div className="business-section-heading"><div><h3>Spending by category</h3><p>{formatDate(bounds.from, dateFormat)}{bounds.from !== bounds.to ? ` – ${formatDate(bounds.to, dateFormat)}` : ''}</p></div></div>
        {categoryRows.length ? <div className="report-category-list">{categoryRows.map(([name, total]) => <div key={name}><span>{name}</span><b>{currency(total)}</b></div>)}</div> : <div className="business-empty"><BarChart3 size={22}/><b>No spending in this period</b><p>Confirmed personal expenses will appear here.</p></div>}
      </section>
      <section className="panel report-card"><div className="business-section-heading"><div><h3>Recent activity</h3><p>Personal expenses and income</p></div></div>
        {records.length ? <div className="report-activity">{records.slice().sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt).slice(0, 12).map((record) => <div key={record.id}><span>{record.entryType === 'income' ? 'Income' : 'Expense'}</span><b>{record.merchant}</b><small>{formatDate(record.date, dateFormat)}</small><strong className={record.entryType === 'income' ? 'income-value' : ''}>{record.entryType === 'income' ? '+' : '−'}{currency(record.amount)}</strong></div>)}</div> : <div className="business-empty"><BarChart3 size={22}/><b>No records in this period</b></div>}
      </section>
    </div>
  </section>
}
