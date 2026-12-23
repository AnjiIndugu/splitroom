import { useState } from 'react'
import { Download } from 'lucide-react'
import type { PersistedRoomState } from '@shared/types'
import { formatINR, formatSignedINR } from '../../../utils/currency'
import { downloadTripPdf } from '../../../utils/reportExport'
import { calculateMemberBalances } from '../../../utils/settlement'

interface LedgerPanelProps {
  state: PersistedRoomState
  currentParticipantId: string
}

export default function LedgerPanel({ state, currentParticipantId }: LedgerPanelProps) {
  const [exportError, setExportError] = useState('')
  const expenses = state.expenses
  const participants = state.room.participants
  const today = new Date().toDateString()
  const spendExpenses = expenses.filter((expense) => expense.type === 'expense')
  const todaysSpend = spendExpenses.reduce((total, expense) => (
    new Date(expense.createdAt).toDateString() === today ? total + expense.amount : total
  ), 0)
  const totalSpend = spendExpenses.reduce((total, expense) => total + expense.amount, 0)
  const memberBalances = calculateMemberBalances(expenses, participants)
  const currentBalance = memberBalances.find(
    (balance) => balance.participantId === currentParticipantId,
  )?.netBalance ?? 0

  function handleDownload(): void {
    try {
      downloadTripPdf(state)
      setExportError('')
    } catch (error) {
      setExportError(error instanceof Error ? error.message : 'Could not create the PDF report.')
    }
  }

  return (
    <section className="ledger-panel" aria-labelledby="ledger-title">
      <div className="ledger-panel-heading">
        <div>
          <p className="room-panel-eyebrow">Room overview</p>
          <h2 id="ledger-title">Expense ledger</h2>
        </div>
        <button className="ledger-download-button" type="button" onClick={handleDownload}>
          <Download size={15} strokeWidth={1.75} aria-hidden="true" />
          Download Day-Wise PDF
        </button>
      </div>
      {exportError && <p className="ledger-export-error" role="alert">{exportError}</p>}

      <div className="ledger-kpis">
        <article className="ledger-kpi-card">
          <span>Group Spend Today</span>
          <strong className="currency">{formatINR(todaysSpend)}</strong>
        </article>
        <article className="ledger-kpi-card">
          <span>Total Trip Spend</span>
          <strong className="currency">{formatINR(totalSpend)}</strong>
        </article>
        <article className={`ledger-kpi-card ${currentBalance >= 0 ? 'is-positive' : 'is-negative'}`}>
          <span>Your Net Balance</span>
          <strong className="currency">{formatSignedINR(currentBalance)}</strong>
        </article>
      </div>

      <section className="member-balance-section" aria-labelledby="member-balance-title">
        <h3 id="member-balance-title">Member net balance</h3>
        <div className="member-balance-strip">
          {memberBalances.map((balance) => {
            const participant = participants.find(({ id }) => id === balance.participantId)
            return (
              <article
                className={`member-balance-card${balance.netBalance >= 0 ? ' is-positive' : ' is-negative'}`}
                key={balance.participantId}
              >
                <span>{participant?.displayName ?? 'Member'}</span>
                <strong className="currency">{formatSignedINR(balance.netBalance)}</strong>
              </article>
            )
          })}
        </div>
      </section>

      <div className="ledger-table-heading">
        <h3>Expenses</h3>
        <span className="ledger-expense-count">{expenses.length} entries</span>
      </div>
      {expenses.length === 0
        ? (
          <div className="ledger-empty-state">
            <h3>No expenses yet</h3>
            <p>Confirmed chat expenses will appear here.</p>
          </div>
        )
        : (
          <div className="table-scroll-wrapper">
            <table className="ledger-table">
              <thead>
                <tr>
                  <th scope="col">Entry</th>
                  <th scope="col">Paid by</th>
                  <th scope="col" className="ledger-amount-heading">Amount</th>
                  <th scope="col">Split</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {expenses.map((expense) => (
                  <tr key={expense.id}>
                    <td>{expense.description || 'Expense'}</td>
                    <td>
                      {participants.find(({ id }) => id === expense.paidById)?.displayName
                        ?? 'Unknown'}
                    </td>
                    <td className="currency ledger-amount">{formatINR(expense.amount)}</td>
                    <td>
                      {expense.type === 'transfer'
                        ? 'Direct transfer'
                        : `${expense.splits.length} ${expense.splits.length === 1 ? 'member' : 'members'}`}
                    </td>
                    <td>
                      <span
                        className={`ledger-status-dot${expense.syncStatus === 'pending_offline' ? ' is-offline' : ''}`}
                        aria-label={expense.syncStatus === 'synced' ? 'Synced' : 'Offline'}
                        title={expense.syncStatus === 'synced' ? 'Synced' : 'Offline'}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </section>
  )
}
