import { useEffect, useRef, useState } from 'react'
import { Check, Download, Share2, X } from 'lucide-react'
import type { Expense, PersistedRoomState, SettlementTransfer } from '@shared/types'
import { formatINR } from '../../../utils/currency'
import { downloadTripPdf, shareTripToWhatsApp } from '../../../utils/reportExport'

interface SettlementModalProps {
  state: PersistedRoomState
  transfers: SettlementTransfer[]
  recordedSettlements: Expense[]
  externalError?: string
  isHost?: boolean
  onToggleSettled: (transfer: SettlementTransfer) => void | Promise<void>
  onUndoSettlement: (expenseId: string) => void | Promise<void>
  onToggleRoomLock: () => void | Promise<void>
  onClose: () => void
}

function getParticipantName(participantId: string, state: PersistedRoomState): string {
  return state.room.participants.find((participant) => participant.id === participantId)
    ?.displayName ?? 'Unknown participant'
}

export default function SettlementModal({
  state,
  transfers,
  recordedSettlements,
  externalError,
  isHost = true,
  onToggleSettled,
  onUndoSettlement,
  onToggleRoomLock,
  onClose,
}: SettlementModalProps) {
  const [shareMessage, setShareMessage] = useState('')
  const [actionError, setActionError] = useState('')
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const busyRef = useRef(false)
  const dialogRef = useRef<HTMLElement>(null)

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    const dialog = dialogRef.current
    const focusableSelector = 'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])'

    function getFocusableElements(): HTMLElement[] {
      return dialog
        ? Array.from(dialog.querySelectorAll<HTMLElement>(focusableSelector))
        : []
    }

    getFocusableElements()[0]?.focus()

    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        onClose()
        return
      }

      if (event.key !== 'Tab') {
        return
      }

      const focusableElements = getFocusableElements()
      if (focusableElements.length === 0) {
        event.preventDefault()
        dialog?.focus()
        return
      }

      const firstElement = focusableElements[0]
      const lastElement = focusableElements[focusableElements.length - 1]
      if (event.shiftKey && document.activeElement === firstElement) {
        event.preventDefault()
        lastElement.focus()
      } else if (!event.shiftKey && document.activeElement === lastElement) {
        event.preventDefault()
        firstElement.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      previousFocus?.focus()
    }
  }, [onClose])

  function handleDownload(): void {
    try {
      downloadTripPdf(state)
      setActionError('')
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not create the PDF report.')
    }
  }

  async function handleShare(): Promise<void> {
    try {
      const result = await shareTripToWhatsApp(state)
      if (result === 'cancelled') {
        setActionError('')
        setShareMessage('')
        return
      }
      setShareMessage(result === 'shared_file'
        ? 'Report shared from your device.'
        : 'WhatsApp opened with the trip summary.')
      setActionError('')
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not share the trip report.')
      setShareMessage('')
    }
  }

  async function runBusyAction(
    key: string,
    action: () => void | Promise<void>,
  ): Promise<void> {
    if (busyRef.current) {
      return
    }
    busyRef.current = true
    setBusyKey(key)
    setActionError('')
    try {
      await action()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not complete the action.')
    } finally {
      busyRef.current = false
      setBusyKey(null)
    }
  }

  const isLocked = state.room.status === 'LOCKED'
  const isBusy = busyKey !== null

  return (
    <div className="settlement-backdrop">
      <section
        className="settlement-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settlement-title"
        aria-describedby="settlement-description"
        tabIndex={-1}
        ref={dialogRef}
      >
        <div className="settlement-dialog-header">
          <div>
            <p className="room-panel-eyebrow">Visual settlement</p>
            <h2 id="settlement-title">Settle the balance</h2>
          </div>
          <button
            className="settlement-close"
            type="button"
            aria-label="Close settlement dialog"
            onClick={onClose}
          >
            <X size={18} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
        <p id="settlement-description" className="settlement-description">
          These suggested transfers settle the shared expenses. Handle payments outside SplitRoom.
        </p>

        {transfers.length === 0
          ? <p className="settlement-empty">Everyone is settled up.</p>
          : (
            <ul className="settlement-transfer-list">
              {transfers.map((transfer) => (
                <li className="settlement-transfer-card" key={transfer.id}>
                  <div className="settlement-transfer-details">
                    <span className="settlement-route">
                      {getParticipantName(transfer.fromParticipantId, state)}
                      <span aria-hidden="true">→</span>
                      {getParticipantName(transfer.toParticipantId, state)}
                    </span>
                    <strong className="currency">{formatINR(transfer.amount)}</strong>
                  </div>
                  <button
                    className="settlement-mark-button btn-success"
                    type="button"
                    disabled={isBusy}
                    onClick={() => void runBusyAction(
                      `settle:${transfer.id}`,
                      () => onToggleSettled(transfer),
                    )}
                  >
                    <Check size={14} strokeWidth={1.75} aria-hidden="true" />
                    {busyKey === `settle:${transfer.id}` ? 'Settling…' : 'Mark as Settled'}
                  </button>
                </li>
              ))}
            </ul>
          )}

        {recordedSettlements.length > 0 && (
          <section className="recorded-settlements" aria-labelledby="recorded-settlements-title">
            <h3 id="recorded-settlements-title">Recorded payments</h3>
            <ul className="settlement-transfer-list">
              {recordedSettlements.map((expense) => (
                <li className="settlement-transfer-card" key={expense.id}>
                  <div className="settlement-transfer-details">
                    <span className="settlement-route">
                      {getParticipantName(expense.paidById, state)}
                      <span aria-hidden="true">→</span>
                      {getParticipantName(expense.splits[0]?.participantId ?? '', state)}
                    </span>
                    <strong className="currency">{formatINR(expense.amount)}</strong>
                  </div>
                  <button
                    className="settlement-mark-button"
                    type="button"
                    disabled={isBusy}
                    onClick={() => void runBusyAction(
                      `undo:${expense.id}`,
                      () => onUndoSettlement(expense.id),
                    )}
                  >
                    {busyKey === `undo:${expense.id}` ? 'Undoing…' : 'Undo'}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {(actionError || externalError) && (
          <p className="settlement-action-error" role="alert">{actionError || externalError}</p>
        )}
        {shareMessage && <p className="settlement-action-message" role="status">{shareMessage}</p>}
        <div className="settlement-action-bar">
          <button className="btn-secondary" type="button" onClick={handleDownload}>
            <Download size={15} strokeWidth={1.75} aria-hidden="true" />
            Download Day-Wise PDF
          </button>
          <button className="btn-secondary" type="button" onClick={() => void handleShare()}>
            <Share2 size={15} strokeWidth={1.75} aria-hidden="true" />
            Share to WhatsApp
          </button>
          {isHost
            ? (
              <button
                className={isLocked ? 'btn-secondary' : 'btn-danger'}
                type="button"
                disabled={isBusy}
                onClick={() => void runBusyAction('room-lock', onToggleRoomLock)}
              >
                {busyKey === 'room-lock'
                  ? 'Updating…'
                  : isLocked ? 'Unlock Room' : 'End Trip & Lock Room'}
              </button>
            )
            : <p className="settlement-host-note">Only the trip host can lock this room.</p>}
        </div>
        <div className="settlement-dialog-footer">
          <button className="btn-secondary" type="button" onClick={onClose}>Done</button>
        </div>
      </section>
    </div>
  )
}
