import { useState, type FormEvent } from 'react'
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react'
import type { Expense, ExpenseSplit } from '@shared/types'
import { formatINR } from '../../../utils/currency'

interface ExpenseCardProps {
  expense: Expense
  payerName: string
  participantId: string
  currentUserName: string
  isLocked: boolean
  onToggleParticipant: (expense: Expense, participantId: string) => void
  onEdit: (expense: Expense, allowDuplicate?: boolean) => string | null | Promise<string | null>
  onDelete: (expenseId: string) => void
}

function initials(name: string): string {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0] ?? '').join('').toLocaleUpperCase()
}

function avatarTone(name: string): number {
  return [...name].reduce((total, character) => total + character.charCodeAt(0), 0) % 5
}

function formatSplitSummary(expense: Expense): string {
  if (expense.type === 'transfer') {
    return expense.rawMessage === 'Marked settled' ? 'Recorded settlement' : 'Cash advance'
  }
  if (expense.splits.length === 0) {
    return 'No participants'
  }
  const firstAmount = expense.splits[0].owedAmount
  const isEven = expense.splits.every((split) => split.owedAmount === firstAmount)
  const splitCount = expense.splits.length === 1 ? '1 person' : `${expense.splits.length} ways`
  return isEven
    ? `Split ${splitCount} · ${formatINR(firstAmount)} each`
    : `Split ${splitCount} · Exact shares`
}

function rescaleSplits(expense: Expense, amount: number): ExpenseSplit[] {
  if (expense.splits.length === 0) {
    return []
  }
  const amountCents = Math.round((amount + Number.EPSILON) * 100)
  if (expense.type === 'transfer') {
    return [{ ...expense.splits[0], owedAmount: amountCents / 100 }]
  }
  const previousTotalCents = expense.splits.reduce(
    (total, split) => total + Math.round((split.owedAmount + Number.EPSILON) * 100),
    0,
  )
  if (previousTotalCents <= 0) {
    const baseCents = Math.floor(amountCents / expense.splits.length)
    const remainderCents = amountCents - baseCents * expense.splits.length
    return expense.splits.map((split, index) => ({
      participantId: split.participantId,
      owedAmount: (baseCents + (index === 0 ? remainderCents : 0)) / 100,
    }))
  }

  const shares = expense.splits.map((split) => {
    const shareCents = Math.round((split.owedAmount + Number.EPSILON) * 100)
    const scaledCents = Math.floor((amountCents * shareCents) / previousTotalCents)
    return { participantId: split.participantId, owedCents: scaledCents }
  })
  const assignedCents = shares.reduce((total, split) => total + split.owedCents, 0)
  shares[0].owedCents += amountCents - assignedCents
  return shares.map((split) => ({
    participantId: split.participantId,
    owedAmount: split.owedCents / 100,
  }))
}

export default function ExpenseCard({
  expense,
  payerName,
  participantId,
  currentUserName,
  isLocked,
  onToggleParticipant,
  onEdit,
  onDelete,
}: ExpenseCardProps) {
  const [isEditing, setIsEditing] = useState(false)
  const [deletePending, setDeletePending] = useState(false)
  const [amount, setAmount] = useState(String(expense.amount))
  const [description, setDescription] = useState(expense.description)
  const [duplicateWarning, setDuplicateWarning] = useState('')
  const [allowDuplicate, setAllowDuplicate] = useState(false)
  const isIncluded = expense.splits.some((split) => split.participantId === participantId)
  const cannotExcludeLastParticipant = isIncluded && expense.splits.length <= 1
  const createdTime = new Date(expense.createdAt).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  })
  const trimmedAmount = Number(amount)
  const isValidAmount = Number.isFinite(trimmedAmount)
    && trimmedAmount > 0
    && expense.splits.length > 0
  const isRecordedSettlement = expense.type === 'transfer'
    && expense.rawMessage === 'Marked settled'

  function beginEdit(): void {
    setAmount(String(expense.amount))
    setDescription(expense.description)
    setDuplicateWarning('')
    setAllowDuplicate(false)
    setIsEditing(true)
    setDeletePending(false)
  }

  async function saveEdit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (!isValidAmount || isLocked) {
      return
    }
    const roundedAmount = Math.round((trimmedAmount + Number.EPSILON) * 100) / 100
    const warning = await onEdit({
      ...expense,
      amount: roundedAmount,
      description: description.trim(),
      splits: rescaleSplits(expense, roundedAmount),
      editedAt: new Date().toISOString(),
      editedByName: currentUserName,
      previousAmount: expense.amount,
    }, allowDuplicate)
    if (warning) {
      setDuplicateWarning(warning)
      setAllowDuplicate(true)
      return
    }
    setIsEditing(false)
    setDuplicateWarning('')
  }

  return (
    <article className={`confirmed-expense-card${isEditing ? ' is-editing' : ''}`}>
      <div className="expense-card-meta">
        <span className={`expense-avatar avatar-tone-${avatarTone(payerName)}`} aria-hidden="true">
          {initials(payerName)}
        </span>
        <strong>{payerName}</strong>
        <time dateTime={expense.createdAt}>{createdTime}</time>
        <span className="expense-raw-quote">“{expense.rawMessage}”</span>
        <span
          className={`expense-sync-dot${expense.syncStatus === 'pending_offline' ? ' is-offline' : ''}`}
          title={expense.syncStatus === 'synced' ? 'Synced' : 'Offline'}
          aria-label={expense.syncStatus === 'synced' ? 'Synced' : 'Offline'}
        />
      </div>

      {isEditing
        ? (
          <form className="expense-inline-editor" onSubmit={saveEdit}>
            <label>
              Description
              <input
                type="text"
                value={description}
                  onChange={(event) => {
                    setDescription(event.target.value)
                    setDuplicateWarning('')
                    setAllowDuplicate(false)
                  }}
              />
            </label>
            <label>
              Amount
              <input
                type="number"
                min="0.01"
                step="0.01"
                value={amount}
                onChange={(event) => {
                  setAmount(event.target.value)
                  setDuplicateWarning('')
                  setAllowDuplicate(false)
                }}
              />
            </label>
            <div className="expense-inline-actions">
              <button className="btn-primary" type="submit" disabled={!isValidAmount || isLocked}>
                <Check size={14} strokeWidth={1.75} aria-hidden="true" />
                {allowDuplicate ? 'Save anyway' : 'Save'}
              </button>
              <button className="btn-ghost" type="button" onClick={() => setIsEditing(false)}>
                <X size={14} strokeWidth={1.75} aria-hidden="true" />
                Cancel
              </button>
            </div>
            {duplicateWarning && (
              <p className="draft-duplicate-warning" role="status">{duplicateWarning}</p>
            )}
          </form>
        )
        : (
          <>
            <div className="expense-card-main">
              <div>
                {expense.type === 'transfer' && (
                  <span className="cash-advance-badge">
                    {isRecordedSettlement ? 'SETTLEMENT' : 'Cash Advance'}
                  </span>
                )}
                <h3>{expense.type === 'transfer' ? expense.description : expense.description || 'Expense'}</h3>
              </div>
              <strong className="currency">{formatINR(expense.amount)}</strong>
            </div>
            {expense.editedAt && (
              <p className="expense-audit-line">
                Edited by {expense.editedByName ?? 'a member'}
                {expense.previousAmount !== undefined && ` · was ${formatINR(expense.previousAmount)}`}
              </p>
            )}
          </>
        )}

      <div className="expense-card-footer">
        <span className="expense-split-summary">{formatSplitSummary(expense)}</span>
        {expense.type === 'expense' && expense.splitMode !== 'exact' && participantId && (
          <button
            className={`expense-participant-toggle${isIncluded ? ' is-included' : ''}`}
            type="button"
            disabled={isLocked || cannotExcludeLastParticipant}
            onClick={() => onToggleParticipant(expense, participantId)}
            aria-label={`${isIncluded ? 'Exclude' : 'Include'} me${cannotExcludeLastParticipant ? ' (at least one member must remain)' : ''}`}
          >
            {isIncluded
              ? <X size={13} strokeWidth={1.75} aria-hidden="true" />
              : <Plus size={13} strokeWidth={1.75} aria-hidden="true" />}
            {isIncluded ? 'Exclude Me' : 'Include Me'}
          </button>
        )}
        {!isRecordedSettlement && <div className="expense-card-actions">
          <button
            type="button"
            aria-label={`Edit ${expense.description || 'expense'}`}
            title="Edit expense"
            disabled={isLocked || isEditing}
            onClick={beginEdit}
          >
            <Pencil size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={`Delete ${expense.description || 'expense'}`}
            title="Delete expense"
            disabled={isLocked || isEditing}
            onClick={() => setDeletePending(true)}
          >
            <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>}
      </div>
      {deletePending && (
        <div className="expense-delete-confirm" role="group" aria-label="Confirm expense deletion">
          <span>Delete this expense?</span>
          <button
            className="expense-delete-action"
            type="button"
            disabled={isLocked}
            onClick={() => onDelete(expense.id)}
          >
            Delete
          </button>
          <button type="button" onClick={() => setDeletePending(false)}>Keep</button>
        </div>
      )}
    </article>
  )
}
