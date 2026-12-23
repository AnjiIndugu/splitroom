import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import type {
  ChatNote,
  DraftExpense,
  Expense,
  Participant,
  PersistedRoomState,
  SettlementTransfer,
} from '@shared/types'
import DraftExpenseCard from './components/DraftExpenseCard'
import ExpenseCard from './components/ExpenseCard'
import LedgerPanel from './components/LedgerPanel'
import RoomHeader from './components/RoomHeader'
import SettlementModal from './components/SettlementModal'
import {
  getRoomStateStorageKey,
  getUserIdentity,
  loadRoomState,
  saveRoomState,
  saveUserIdentity,
} from '../../utils/storage'
import { findPotentialDuplicate } from '../../utils/duplicateGuard'
import { parseExpenseMessage } from '../../utils/parser'
import {
  calculateMinSettlements,
  createSettlementExpense,
} from '../../utils/settlement'
import { splitAmountEvenly } from './utils/splitAmount'
import './RoomWorkspace.css'

type RoomTab = 'chat' | 'ledger'
type ChatEntry =
  | { kind: 'expense'; createdAt: string; expense: Expense }
  | { kind: 'note'; createdAt: string; note: ChatNote }

interface ChatDayGroup {
  key: string
  label: string
  entries: ChatEntry[]
}

const EMPTY_PARTICIPANTS: Participant[] = []
const EMPTY_EXPENSES: Expense[] = []
const QUICK_FILL_MESSAGES = ['450 dinner', '800 fuel -Kiran', 'Kiran gave 2000 to Aarav']

function offlineModeKey(roomCode: string): string {
  return `splitroom_offline_${roomCode}`
}

function readOfflineMode(roomCode: string): boolean {
  try {
    return sessionStorage.getItem(offlineModeKey(roomCode)) === 'true'
  } catch (error) {
    console.warn('Could not read the offline-mode preference.', error)
    return false
  }
}

function loadInitialRoomState(roomCode: string): PersistedRoomState | null {
  const state = loadRoomState(roomCode)
  const identity = getUserIdentity(roomCode)
  if (!state || !identity) {
    return state
  }

  if (state.room.participants.some(({ id }) => id === identity.id)) {
    return state
  }

  const ghostMember = state.room.participants.find((participant) => (
    !participant.isClaimed
      && participant.displayName.trim().toLocaleLowerCase()
        === identity.displayName.trim().toLocaleLowerCase()
  ))
  const claimedIdentity = ghostMember
    ? { ...ghostMember, isClaimed: true }
    : identity
  const updatedState: PersistedRoomState = {
    ...state,
    room: {
      ...state.room,
      participants: ghostMember
        ? state.room.participants.map((participant) => (
          participant.id === ghostMember.id ? claimedIdentity : participant
        ))
        : [...state.room.participants, identity],
    },
  }
  if (ghostMember) {
    saveUserIdentity(roomCode, claimedIdentity)
  }
  saveRoomState(roomCode, updatedState)
  return updatedState
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'The room could not be saved.'
}

function dayKey(value: string): string {
  const date = new Date(value)
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
}

function dayLabel(value: string): string {
  const date = new Date(value)
  const today = new Date()
  const yesterday = new Date()
  yesterday.setDate(today.getDate() - 1)
  const dateLabel = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  if (date.toDateString() === today.toDateString()) {
    return `Today · ${dateLabel}`
  }
  if (date.toDateString() === yesterday.toDateString()) {
    return `Yesterday · ${dateLabel}`
  }
  return date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
}

function groupChatEntries(entries: ChatEntry[]): ChatDayGroup[] {
  const groups = new Map<string, ChatDayGroup>()
  for (const entry of entries) {
    const key = dayKey(entry.createdAt)
    const group = groups.get(key)
    if (group) {
      group.entries.push(entry)
    } else {
      groups.set(key, {
        key,
        label: dayLabel(entry.createdAt),
        entries: [entry],
      })
    }
  }
  return [...groups.values()]
}

export default function RoomWorkspace() {
  const { roomCode = '' } = useParams()
  const [identity] = useState(() => getUserIdentity(roomCode))
  const [roomState, setRoomState] = useState(() => loadInitialRoomState(roomCode))
  const [offlineMode, setOfflineMode] = useState(() => readOfflineMode(roomCode))
  const [activeTab, setActiveTab] = useState<RoomTab>('chat')
  const [message, setMessage] = useState('')
  const [draft, setDraft] = useState<DraftExpense | null>(null)
  const [isSettlementOpen, setIsSettlementOpen] = useState(false)
  const [storageError, setStorageError] = useState('')
  const [parseError, setParseError] = useState('')

  const participants = roomState?.room.participants ?? EMPTY_PARTICIPANTS
  const currentParticipantId = participants.find(({ id }) => id === identity?.id)?.id
    ?? participants.find(({ isHost }) => isHost)?.id
    ?? participants[0]?.id
    ?? ''
  const currentParticipantName = participants.find(
    ({ id }) => id === currentParticipantId,
  )?.displayName ?? 'Member'
  const expenses = roomState?.expenses ?? EMPTY_EXPENSES
  const pendingCount = expenses.filter((expense) => expense.syncStatus === 'pending_offline').length
  const isLocked = roomState?.room.status !== 'ACTIVE'
  const settlementTransfers = useMemo(() => {
    if (!roomState) {
      return []
    }
    return calculateMinSettlements(expenses, participants)
  }, [expenses, participants, roomState])
  const recordedSettlements = expenses.filter((expense) => (
    expense.type === 'transfer'
      && expense.description === 'Settlement payment'
      && expense.rawMessage === 'Marked settled'
  ))

  useEffect(() => {
    const roomStorageKey = getRoomStateStorageKey(roomCode)

    function syncRoomState(event: StorageEvent): void {
      if (event.key !== roomStorageKey && event.key !== null) {
        return
      }
      if (event.key === null || event.newValue === null) {
        setRoomState(null)
        setDraft(null)
        return
      }

      try {
        const latestState = loadRoomState(roomCode, false)
        setRoomState(latestState)
        if (latestState?.room.status !== 'ACTIVE') {
          setDraft(null)
        }
        setStorageError('')
      } catch (error) {
        setStorageError(getErrorMessage(error))
      }
    }

    window.addEventListener('storage', syncRoomState)
    return () => window.removeEventListener('storage', syncRoomState)
  }, [roomCode])

  function persistRoomState(updatedState: PersistedRoomState): boolean {
    try {
      saveRoomState(roomCode, updatedState)
      setRoomState(updatedState)
      setStorageError('')
      return true
    } catch (error) {
      setStorageError(getErrorMessage(error))
      return false
    }
  }

  function handleAddGhostMember(displayName: string): boolean {
    if (!roomState || roomState.room.status !== 'ACTIVE') {
      return false
    }
    if (roomState.room.participants.some(
      (participant) => participant.displayName.toLocaleLowerCase() === displayName.toLocaleLowerCase(),
    )) {
      setStorageError('A member with that name already exists in this room.')
      return false
    }
    const participant: Participant = {
      id: crypto.randomUUID(),
      roomId: roomState.room.id,
      displayName,
      isHost: false,
      isClaimed: false,
    }
    return persistRoomState({
      ...roomState,
      room: {
        ...roomState.room,
        participants: [...roomState.room.participants, participant],
      },
    })
  }

  function handleSubmitMessage(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    if (!roomState || isLocked || draft) {
      return
    }
    const rawMessage = message.trim()
    if (!rawMessage || !currentParticipantId) {
      return
    }

    const parseResult = parseExpenseMessage(
      rawMessage,
      roomState.room.id,
      participants,
      currentParticipantId,
    )
    if (parseResult.kind === 'note') {
      const note: ChatNote = {
        id: crypto.randomUUID(),
        roomId: roomState.room.id,
        authorId: currentParticipantId,
        text: rawMessage,
        createdAt: new Date().toISOString(),
      }
      if (persistRoomState({ ...roomState, notes: [...roomState.notes, note] })) {
        setMessage('')
        setParseError('')
      }
      return
    }
    if (parseResult.kind === 'invalid') {
      setParseError(parseResult.reason)
      return
    }

    const parsedDraft = parseResult.draft
    const duplicate = findPotentialDuplicate(parsedDraft.amount, roomState.expenses, {
      paidById: parsedDraft.paidById,
      description: parsedDraft.description,
    })
    setMessage('')
    setParseError('')
    setDraft({
      ...parsedDraft,
      ...(duplicate
        ? { duplicateWarning: `Similar expense "${duplicate.description}" was added recently.` }
        : {}),
    })
  }

  function handleConfirmDraft(confirmedDraft: DraftExpense): void {
    if (!roomState || roomState.room.status !== 'ACTIVE') {
      return
    }
    const expense: Expense = {
      ...confirmedDraft,
      id: crypto.randomUUID(),
      syncStatus: offlineMode ? 'pending_offline' : 'synced',
      createdAt: new Date().toISOString(),
    }
    if (persistRoomState({ ...roomState, expenses: [...roomState.expenses, expense] })) {
      setDraft(null)
    }
  }

  function handleOfflineModeChange(enabled: boolean): void {
    try {
      if (enabled) {
        sessionStorage.setItem(offlineModeKey(roomCode), 'true')
      } else {
        sessionStorage.removeItem(offlineModeKey(roomCode))
      }
    } catch (error) {
      setStorageError(getErrorMessage(error))
      return
    }
    setOfflineMode(enabled)
    setStorageError('')
  }

  function handleToggleParticipant(expense: Expense, participantId: string): void {
    if (!roomState || roomState.room.status !== 'ACTIVE' || !participantId) {
      return
    }
    const isIncluded = expense.splits.some((split) => split.participantId === participantId)
    const includedIds = new Set(expense.splits.map((split) => split.participantId))
    if (isIncluded) {
      if (includedIds.size <= 1) {
        return
      }
      includedIds.delete(participantId)
    } else {
      includedIds.add(participantId)
    }
    const includedParticipants = participants.filter(({ id }) => includedIds.has(id))
    const updatedExpense: Expense = expense.type === 'transfer'
      ? {
        ...expense,
        splits: includedParticipants.slice(0, 1).map((participant) => ({
          participantId: participant.id,
          owedAmount: expense.amount,
        })),
      }
      : {
        ...expense,
        splits: splitAmountEvenly(expense.amount, includedParticipants),
      }
    persistRoomState({
      ...roomState,
      expenses: roomState.expenses.map((roomExpense) =>
        roomExpense.id === expense.id ? updatedExpense : roomExpense,
      ),
    })
  }

  function handleEditExpense(
    updatedExpense: Expense,
    allowDuplicate = false,
  ): string | null {
    if (!roomState || roomState.room.status !== 'ACTIVE') {
      return null
    }
    const duplicate = findPotentialDuplicate(
      updatedExpense.amount,
      roomState.expenses,
      {
        paidById: updatedExpense.paidById,
        description: updatedExpense.description,
        excludeExpenseId: updatedExpense.id,
      },
    )
    if (duplicate && !allowDuplicate) {
      return `Similar expense "${duplicate.description}" was added recently. Save anyway if this is intentional.`
    }
    persistRoomState({
      ...roomState,
      expenses: roomState.expenses.map((expense) =>
        expense.id === updatedExpense.id ? updatedExpense : expense,
      ),
    })
    return null
  }

  function handleDeleteExpense(expenseId: string): void {
    if (!roomState || roomState.room.status !== 'ACTIVE') {
      return
    }
    persistRoomState({
      ...roomState,
      expenses: roomState.expenses.filter((expense) => expense.id !== expenseId),
    })
  }

  function handleToggleSettled(transfer: SettlementTransfer): void {
    if (!roomState) {
      return
    }
    const settlementExpense = createSettlementExpense(
      transfer,
      roomState.room.id,
      offlineMode,
    )
    persistRoomState({
      ...roomState,
      expenses: [...roomState.expenses, settlementExpense],
      settledTransferIds: [],
    })
  }

  function handleUndoSettlement(expenseId: string): void {
    if (!roomState) {
      return
    }
    persistRoomState({
      ...roomState,
      expenses: roomState.expenses.filter((expense) => expense.id !== expenseId),
    })
  }

  function handleToggleRoomLock(): void {
    if (!roomState) {
      return
    }
    const status = roomState.room.status === 'LOCKED' ? 'ACTIVE' : 'LOCKED'
    if (persistRoomState({
      ...roomState,
      room: { ...roomState.room, status },
    })) {
      setDraft(null)
    }
  }

  const chatGroups = useMemo(() => {
    if (!roomState) {
      return []
    }
    const entries: ChatEntry[] = [
      ...roomState.expenses.map((expense) => ({
        kind: 'expense' as const,
        createdAt: expense.createdAt,
        expense,
      })),
      ...roomState.notes.map((note) => ({
        kind: 'note' as const,
        createdAt: note.createdAt,
        note,
      })),
    ].sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt))
    return groupChatEntries(entries)
  }, [roomState])

  if (!roomState) {
    return (
      <main className="room-not-found">
        <section className="room-not-found-card" aria-labelledby="room-not-found-title">
          <p className="room-panel-eyebrow">Room unavailable</p>
          <h1 id="room-not-found-title">This room is not saved on this device.</h1>
          <p>Join a room from its code or return to the SplitRoom home page.</p>
          <Link className="btn-secondary" to="/">Back to SplitRoom</Link>
        </section>
      </main>
    )
  }

  return (
    <div className="room-workspace">
      <RoomHeader
        room={roomState.room}
        offlineMode={offlineMode}
        pendingCount={pendingCount}
        onOfflineModeChange={handleOfflineModeChange}
        participants={participants}
        onAddGhostMember={handleAddGhostMember}
        onOpenSettlements={() => setIsSettlementOpen(true)}
      />

      {storageError && <p className="room-storage-error" role="alert">{storageError}</p>}

      <main className="room-workspace-layout">
        <section
          className={`room-chat-panel room-workspace-panel${activeTab === 'chat' ? ' is-active' : ''}`}
          aria-labelledby="chat-title"
        >
          <div className="room-panel-heading">
            <div>
              <p className="room-panel-eyebrow">{currentParticipantName}</p>
              <h2 id="chat-title">Trip chat</h2>
            </div>
            <span className="room-chat-count">{expenses.length} confirmed</span>
          </div>

          <div className="room-chat-history" role="log" aria-label="Room expense activity">
            {chatGroups.map((group) => (
              <section className="chat-day-group" key={group.key} aria-label={group.label}>
                <h3 className="chat-day-divider"><span>{group.label}</span></h3>
                {group.entries.map((entry) => (
                  entry.kind === 'expense'
                    ? (
                      <ExpenseCard
                        key={entry.expense.id}
                        expense={entry.expense}
                        payerName={participants.find(({ id }) => id === entry.expense.paidById)
                          ?.displayName ?? 'Unknown member'}
                        participantId={currentParticipantId}
                        currentUserName={currentParticipantName}
                        isLocked={isLocked}
                        onToggleParticipant={handleToggleParticipant}
                        onEdit={handleEditExpense}
                        onDelete={handleDeleteExpense}
                      />
                    )
                    : (
                      <article className="room-chat-note" key={entry.note.id}>
                        <span className="chat-note-author">
                          {participants.find(({ id }) => id === entry.note.authorId)?.displayName
                            ?? 'Member'}
                          {' · Note'}
                        </span>
                        <p>{entry.note.text}</p>
                      </article>
                    )
                ))}
              </section>
            ))}
            {draft && (
              <DraftExpenseCard
                key={draft.clientUuid}
                draft={draft}
                participants={participants}
                onConfirm={handleConfirmDraft}
                onCancel={() => setDraft(null)}
              />
            )}
            {chatGroups.length === 0 && !draft && (
              <div className="room-chat-empty">
                <h3>Start with a shared expense</h3>
                <p>Type an expense and review the draft before it enters the ledger.</p>
              </div>
            )}
          </div>

          {isLocked
            ? (
              <div className="room-locked-banner">
                <p>This trip is locked. View settlements or download the final PDF.</p>
                <button className="btn-secondary" type="button" onClick={() => setIsSettlementOpen(true)}>
                  View settlements &amp; export
                </button>
              </div>
            )
            : (
              <div className="room-chat-composer-wrap">
                {parseError && <p className="room-parse-error" role="alert">{parseError}</p>}
                <div className="room-quick-fills" aria-label="Quick-fill expense examples">
                  {QUICK_FILL_MESSAGES.map((quickFill) => (
                    <button
                      type="button"
                      key={quickFill}
                      onClick={() => {
                        setMessage(quickFill)
                        setParseError('')
                      }}
                    >
                      {quickFill}
                    </button>
                  ))}
                </div>
                <form className="room-chat-composer" onSubmit={handleSubmitMessage}>
                  <label className="visually-hidden" htmlFor="expense-message">
                    Describe an expense or add a chat note
                  </label>
                  <input
                    id="expense-message"
                    type="text"
                    placeholder="Add an expense or chat note…"
                    value={message}
                    disabled={draft !== null}
                    autoComplete="off"
                    onChange={(event) => {
                      setMessage(event.target.value)
                      setParseError('')
                    }}
                  />
                  <button className="btn-primary" type="submit" disabled={draft !== null || !message.trim()}>
                    Add
                  </button>
                </form>
              </div>
            )}
        </section>

        <div className={`room-ledger-panel room-workspace-panel${activeTab === 'ledger' ? ' is-active' : ''}`}>
          <LedgerPanel
            state={roomState}
            currentParticipantId={currentParticipantId}
          />
        </div>
      </main>

      <nav className="room-mobile-tabs" aria-label="Room sections">
        <button
          type="button"
          className={activeTab === 'chat' ? 'is-active' : ''}
          aria-current={activeTab === 'chat' ? 'page' : undefined}
          onClick={() => setActiveTab('chat')}
        >
          Chat
        </button>
        <button
          type="button"
          className={activeTab === 'ledger' ? 'is-active' : ''}
          aria-current={activeTab === 'ledger' ? 'page' : undefined}
          onClick={() => setActiveTab('ledger')}
        >
          Ledger
        </button>
      </nav>

      {isSettlementOpen && (
        <SettlementModal
          state={roomState}
          transfers={settlementTransfers}
          recordedSettlements={recordedSettlements}
          onToggleSettled={handleToggleSettled}
          onUndoSettlement={handleUndoSettlement}
          onToggleRoomLock={handleToggleRoomLock}
          onClose={() => setIsSettlementOpen(false)}
        />
      )}
    </div>
  )
}
