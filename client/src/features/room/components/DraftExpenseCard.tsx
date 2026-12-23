import { useState } from 'react'
import { AlertTriangle, Check, X } from 'lucide-react'
import type { DraftExpense, Participant } from '@shared/types'
import { formatINR } from '../../../utils/currency'
import { splitAmountEvenly } from '../utils/splitAmount'

interface DraftExpenseCardProps {
  draft: DraftExpense
  participants: Participant[]
  onConfirm: (draft: DraftExpense) => void
  onCancel: () => void
}

function toCents(value: number): number {
  return Math.round((value + Number.EPSILON) * 100)
}

export default function DraftExpenseCard({
  draft,
  participants,
  onConfirm,
  onCancel,
}: DraftExpenseCardProps) {
  const [amount, setAmount] = useState(String(draft.amount))
  const [description, setDescription] = useState(draft.description)
  const [paidById, setPaidById] = useState(draft.paidById)
  const [splitMode, setSplitMode] = useState(draft.splitMode)
  const [includedParticipantIds, setIncludedParticipantIds] = useState(
    () => new Set(draft.splits.map((split) => split.participantId)),
  )
  const [exactAmounts, setExactAmounts] = useState<Record<string, string>>(
    () => Object.fromEntries(draft.splits.map((split) => [
      split.participantId,
      String(split.owedAmount),
    ])),
  )
  const numericAmount = Number(amount)
  const amountCents = Number.isFinite(numericAmount) ? toCents(numericAmount) : 0
  const roundedAmount = amountCents / 100
  const selectedParticipants = participants.filter((participant) =>
    includedParticipantIds.has(participant.id),
  )
  const exactSplitCents = selectedParticipants.reduce((total, participant) => {
    const splitAmount = Number(exactAmounts[participant.id] ?? '0')
    return total + (Number.isFinite(splitAmount) && splitAmount >= 0 ? toCents(splitAmount) : 0)
  }, 0)
  const remainingCents = amountCents - exactSplitCents
  const isExactBalanced = remainingCents === 0
  const transferRecipient = selectedParticipants.find(
    (participant) => participant.id !== paidById,
  )
  const isConfirmDisabled = !Number.isFinite(numericAmount)
    || roundedAmount <= 0
    || description.trim().length === 0
    || (draft.type === 'transfer' && !transferRecipient)
    || (draft.type === 'expense' && selectedParticipants.length === 0)
    || (draft.type === 'expense' && splitMode === 'exact' && !isExactBalanced)

  function toggleParticipant(participantId: string): void {
    if (draft.type === 'transfer') {
      setIncludedParticipantIds(new Set([participantId]))
      return
    }

    setIncludedParticipantIds((current) => {
      const updated = new Set(current)
      if (updated.has(participantId)) {
        updated.delete(participantId)
      } else {
        updated.add(participantId)
        setExactAmounts((currentAmounts) => ({
          ...currentAmounts,
          [participantId]: currentAmounts[participantId] ?? '0',
        }))
      }
      return updated
    })
  }

  function handleConfirm(): void {
    if (isConfirmDisabled) {
      return
    }

    const splits = draft.type === 'transfer'
      ? [{
        participantId: transferRecipient?.id ?? '',
        owedAmount: roundedAmount,
      }]
      : splitMode === 'equal'
        ? splitAmountEvenly(roundedAmount, selectedParticipants)
        : selectedParticipants.map((participant) => ({
          participantId: participant.id,
          owedAmount: toCents(Number(exactAmounts[participant.id] ?? '0')) / 100,
        }))

    onConfirm({
      ...draft,
      paidById,
      splitMode: draft.type === 'transfer' ? 'exact' : splitMode,
      amount: roundedAmount,
      description: description.trim(),
      splits,
    })
  }

  const payerName = participants.find((participant) => participant.id === paidById)?.displayName
    ?? 'Choose payer'
  const recipientNames = transferRecipient?.displayName ?? ''

  return (
    <article className="draft-expense-card" aria-labelledby={`draft-${draft.clientUuid}`}>
      {draft.duplicateWarning && (
        <p className="draft-duplicate-warning" role="status">
          <AlertTriangle size={14} strokeWidth={1.75} aria-hidden="true" />
          {draft.duplicateWarning}
        </p>
      )}
      {draft.reviewNote && (
        <p className="draft-duplicate-warning" role="status">
          <AlertTriangle size={14} strokeWidth={1.75} aria-hidden="true" />
          {draft.reviewNote}
        </p>
      )}
      <div className="draft-expense-heading">
        <div>
          <h2 id={`draft-${draft.clientUuid}`}>Review expense</h2>
          <p>{draft.rawMessage}</p>
        </div>
        {draft.confidence === 'needs_review' && (
          <span className="expense-warning-pill">
            <AlertTriangle size={13} strokeWidth={1.75} aria-hidden="true" />
            Check details
          </span>
        )}
      </div>

      <div className="draft-edit-fields">
        <label>
          <span>Description</span>
          <input
            type="text"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            aria-label="Expense description"
          />
        </label>
        <label>
          <span>Amount</span>
          <span className="draft-amount-input">
            <span aria-hidden="true">₹</span>
            <input
              type="number"
              min="0.01"
              step="0.01"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              aria-label="Expense amount"
            />
          </span>
        </label>
        <label>
          <span>Paid by</span>
          <select value={paidById} onChange={(event) => setPaidById(event.target.value)}>
            {participants.map((participant) => (
              <option value={participant.id} key={participant.id}>{participant.displayName}</option>
            ))}
          </select>
        </label>
      </div>

      {draft.type === 'transfer'
        ? (
          <div className="draft-transfer-preview">
            <strong>Cash Advance</strong>
            <span>{payerName}</span>
            <span aria-hidden="true">→</span>
            <span>{recipientNames || 'Choose a recipient'}</span>
          </div>
        )
        : (
          <>
            <div className="draft-split-toolbar">
              <span>Split</span>
              <div className="draft-split-toggle" role="group" aria-label="Split mode">
                <button
                  type="button"
                  className={splitMode === 'equal' ? 'is-active' : ''}
                  aria-pressed={splitMode === 'equal'}
                  onClick={() => setSplitMode('equal')}
                >
                  Equal
                </button>
                <button
                  type="button"
                  className={splitMode === 'exact' ? 'is-active' : ''}
                  aria-pressed={splitMode === 'exact'}
                  onClick={() => setSplitMode('exact')}
                >
                  Exact ₹
                </button>
              </div>
            </div>

            <fieldset className="draft-split-members">
              <legend className="visually-hidden">Select members to include</legend>
              {participants.map((participant) => {
                const isIncluded = includedParticipantIds.has(participant.id)
                const equalSplit = splitAmountEvenly(roundedAmount, selectedParticipants)
                  .find((split) => split.participantId === participant.id)?.owedAmount ?? 0
                return (
                  <div className={`draft-split-member${isIncluded ? ' is-selected' : ''}`} key={participant.id}>
                    <label>
                      <input
                        type="checkbox"
                        checked={isIncluded}
                        onChange={() => toggleParticipant(participant.id)}
                      />
                      <span>{participant.displayName}</span>
                    </label>
                    {isIncluded && (splitMode === 'exact'
                      ? (
                        <span className="draft-exact-input">
                          <span aria-hidden="true">₹</span>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            aria-label={`${participant.displayName} exact share`}
                            value={exactAmounts[participant.id] ?? '0'}
                            onChange={(event) => setExactAmounts((current) => ({
                              ...current,
                              [participant.id]: event.target.value,
                            }))}
                          />
                        </span>
                      )
                      : <strong className="currency">{formatINR(equalSplit)}</strong>)}
                  </div>
                )
              })}
            </fieldset>
            {splitMode === 'exact' && (
              <p className={`draft-remaining${isExactBalanced ? ' is-balanced' : ' is-unbalanced'}`}>
                {isExactBalanced
                  ? `${formatINR(0)} left`
                  : `${formatINR(Math.abs(remainingCents) / 100)} left to assign`}
              </p>
            )}
          </>
        )}

      {draft.type === 'transfer' && (
        <fieldset className="draft-split-members draft-recipient-list">
          <legend>Recipient</legend>
          {participants.filter((participant) => participant.id !== paidById).map((participant) => (
            <label className="draft-recipient-option" key={participant.id}>
              <input
                type="radio"
                name={`transfer-recipient-${draft.clientUuid}`}
                checked={includedParticipantIds.has(participant.id)}
                onChange={() => toggleParticipant(participant.id)}
              />
              <span>{participant.displayName}</span>
            </label>
          ))}
        </fieldset>
      )}

      <div className="draft-expense-actions">
        <button
          className="btn-primary"
          type="button"
          disabled={isConfirmDisabled}
          onClick={handleConfirm}
        >
          <Check size={15} strokeWidth={1.75} aria-hidden="true" />
          Confirm Expense
        </button>
        <button className="btn-ghost" type="button" onClick={onCancel}>
          <X size={15} strokeWidth={1.75} aria-hidden="true" />
          Discard
        </button>
      </div>
    </article>
  )
}
