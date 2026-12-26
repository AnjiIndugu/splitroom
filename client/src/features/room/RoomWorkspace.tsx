import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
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
  ApiError,
  addParticipant,
  createExpense,
  createNote,
  deleteExpense,
  editExpense,
  getHostAuth,
  getRoomSnapshot,
  getSettlement,
  isCloudRoom,
  resetParticipantClaim,
  toggleSelfExpense,
  updateRoomSettings,
} from '../../utils/api'
import {
  enqueueMutation,
  flushOutbox,
  getOutbox,
  pendingCreateUuids,
  pendingExpenseIds,
} from '../../utils/outbox'
import {
  getRoomToken,
  getRoomStateStorageKey,
  getUserIdentity,
  loadRoomState,
  mergeServerSnapshot,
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
  const [identity, setIdentity] = useState(() => getUserIdentity(roomCode))
  const [roomState, setRoomState] = useState(() => loadInitialRoomState(roomCode))
  const roomStateRef = useRef(roomState)
  const syncingRef = useRef(false)
  const [offlineMode, setOfflineMode] = useState(() => readOfflineMode(roomCode))
  const [networkOnline, setNetworkOnline] = useState(() => navigator.onLine)
  const [outboxCount, setOutboxCount] = useState(() => getOutbox(roomCode).length)
  const [isInitialLoading, setIsInitialLoading] = useState(
    () => roomState === null && isCloudRoom(roomCode),
  )
  const [activeTab, setActiveTab] = useState<RoomTab>('chat')
  const [message, setMessage] = useState('')
  const [draft, setDraft] = useState<DraftExpense | null>(null)
  const [isSettlementOpen, setIsSettlementOpen] = useState(false)
  const [storageError, setStorageError] = useState('')
  const [parseError, setParseError] = useState('')
  const [remoteTransfers, setRemoteTransfers] = useState<SettlementTransfer[] | null>(null)

  const participants = roomState?.room.participants ?? EMPTY_PARTICIPANTS
  const activeParticipant = participants.find(({ id }) => id === identity?.id)
  const isCurrentUserHost = activeParticipant?.isHost === true
    || Boolean(roomState?.room.hostId
      && getHostAuth()?.host.id === roomState.room.hostId)
  const currentParticipantId = participants.find(({ id }) => id === identity?.id)?.id
    ?? participants.find(({ isHost }) => isHost)?.id
    ?? participants[0]?.id
    ?? ''
  const currentParticipantName = participants.find(
    ({ id }) => id === currentParticipantId,
  )?.displayName ?? 'Member'
  const expenses = roomState?.expenses ?? EMPTY_EXPENSES
  const queuedExpenseIds = pendingExpenseIds(roomCode)
  const queuedCreateUuids = pendingCreateUuids(roomCode)
  const pendingCount = outboxCount + expenses.filter((expense) => (
    expense.syncStatus === 'pending_offline'
      && !queuedCreateUuids.has(expense.clientUuid)
      && !queuedExpenseIds.has(expense.id)
  )).length
  const isCloud = isCloudRoom(roomCode)
  const syncStatusText = !isCloud
    ? 'Local only'
    : !networkOnline || offlineMode || pendingCount > 0
      ? `Offline · ${pendingCount} pending`
      : roomState?.lastSyncedAt
        ? `Synced · ${new Date(roomState.lastSyncedAt).toLocaleTimeString([], {
          hour: 'numeric',
          minute: '2-digit',
        })}`
        : 'Offline · 0 pending'
  const isLocked = roomState?.room.status !== 'ACTIVE'
  const settlementTransfers = useMemo(() => {
    if (!roomState) {
      return []
    }
    return remoteTransfers ?? calculateMinSettlements(expenses, participants)
  }, [expenses, participants, remoteTransfers, roomState])
  const recordedSettlements = expenses.filter((expense) => (
    expense.type === 'transfer'
      && expense.description === 'Settlement payment'
      && expense.rawMessage === 'Marked settled'
  ))

  const refreshOutboxCount = useCallback((): void => {
    setOutboxCount(getOutbox(roomCode).length)
  }, [roomCode])

  function queueMutation(
    mutation: Parameters<typeof enqueueMutation>[1],
    relatedClientUuid?: string,
  ): boolean {
    try {
      enqueueMutation(roomCode, mutation, relatedClientUuid)
      refreshOutboxCount()
      return true
    } catch (error) {
      setStorageError(`Could not save this change for sync: ${getErrorMessage(error)}`)
      return false
    }
  }

  const syncRoomFromServer = useCallback(async (flushQueue = false): Promise<void> => {
    if (!isCloudRoom(roomCode) || offlineMode || !navigator.onLine || syncingRef.current) {
      if (offlineMode || !navigator.onLine) {
        setIsInitialLoading(false)
      }
      return
    }
    if (!getRoomToken(roomCode) && !getHostAuth()) {
      setIsInitialLoading(false)
      setStorageError('Room access is not available on this device. Rejoin with the room code.')
      return
    }

    syncingRef.current = true
    let conflictMessage = ''
    try {
      if (flushQueue) {
        const result = await flushOutbox(roomCode)
        refreshOutboxCount()
        if (result.conflict) {
          conflictMessage = `Sync paused: ${result.conflict}`
        }
      }

      const currentState = roomStateRef.current
      const snapshot = await getRoomSnapshot(roomCode, currentState?.lastSyncedAt ?? undefined)
      const mergedState = mergeServerSnapshot(roomCode, currentState, snapshot)
      saveRoomState(roomCode, mergedState)
      roomStateRef.current = mergedState
      setRoomState(mergedState)
      const storedIdentity = getUserIdentity(roomCode)
      const identityInRoom = storedIdentity
        ? mergedState.room.participants.find(({ id }) => id === storedIdentity.id)
        : undefined
      const nextIdentity = identityInRoom
        ?? (getHostAuth()
          ? mergedState.room.participants.find(({ isHost }) => isHost)
          : undefined)
        ?? mergedState.room.participants[0]
      if (nextIdentity) {
        saveUserIdentity(roomCode, nextIdentity)
        setIdentity(nextIdentity)
      }
      setNetworkOnline(true)
      setIsInitialLoading(false)
      setStorageError(conflictMessage)
      refreshOutboxCount()
    } catch (error) {
      if (error instanceof ApiError && error.status === 0) {
        setNetworkOnline(false)
        setStorageError('')
      } else {
        setIsInitialLoading(false)
        setStorageError(conflictMessage || getErrorMessage(error))
      }
    } finally {
      syncingRef.current = false
    }
  }, [offlineMode, refreshOutboxCount, roomCode])

  useEffect(() => {
    const roomStorageKey = getRoomStateStorageKey(roomCode)
    const outboxStorageKey = `splitroom_outbox_${roomCode.toUpperCase()}`

    function syncRoomState(event: StorageEvent): void {
      if (event.key !== roomStorageKey && event.key !== outboxStorageKey && event.key !== null) {
        return
      }
      refreshOutboxCount()
      if (event.key === outboxStorageKey) {
        return
      }
      if (event.key === null || event.newValue === null) {
        roomStateRef.current = null
        setRoomState(null)
        setDraft(null)
        return
      }

      try {
        const latestState = loadRoomState(roomCode, false)
        roomStateRef.current = latestState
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
  }, [refreshOutboxCount, roomCode])

  useEffect(() => {
    const refresh = (): void => {
      if (navigator.onLine && document.visibilityState === 'visible') {
        void syncRoomFromServer(true)
      }
    }
    const handleOnline = (): void => {
      setNetworkOnline(true)
      void syncRoomFromServer(true)
    }
    const handleOffline = (): void => setNetworkOnline(false)
    const intervalId = window.setInterval(refresh, 30000)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    const initialSyncTimer = navigator.onLine
      ? window.setTimeout(() => {
        void syncRoomFromServer(true)
      }, 0)
      : undefined
    return () => {
      if (initialSyncTimer !== undefined) {
        window.clearTimeout(initialSyncTimer)
      }
      window.clearInterval(intervalId)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
  }, [syncRoomFromServer])

  function persistRoomState(updatedState: PersistedRoomState): boolean {
    try {
      saveRoomState(roomCode, updatedState)
      roomStateRef.current = updatedState
      setRoomState(updatedState)
      setStorageError('')
      return true
    } catch (error) {
      if (error instanceof ApiError && error.status === 0) {
        setNetworkOnline(false)
      }
      setStorageError(getErrorMessage(error))
      return false
    }
  }

  async function handleAddGhostMember(displayName: string): Promise<boolean> {
    if (!roomState || roomState.room.status !== 'ACTIVE') {
      return false
    }
    if (roomState.room.participants.some(
      (participant) => participant.displayName.toLocaleLowerCase() === displayName.toLocaleLowerCase(),
    )) {
      setStorageError('A member with that name already exists in this room.')
      return false
    }
    let participant: Participant = {
      id: crypto.randomUUID(),
      roomId: roomState.room.id,
      displayName,
      isHost: false,
      isClaimed: false,
    }
    if (isCloud) {
      if (!navigator.onLine || !networkOnline || offlineMode) {
        setStorageError('Reconnect to add a member to a cloud room.')
        return false
      }
      try {
        const result = await addParticipant(roomCode, displayName, true)
        participant = result.participant
      } catch (error) {
        setStorageError(getErrorMessage(error))
        return false
      }
    }
    const saved = persistRoomState({
      ...(roomStateRef.current ?? roomState),
      room: {
        ...(roomStateRef.current ?? roomState).room,
        participants: [...(roomStateRef.current ?? roomState).room.participants, participant],
      },
    })
   if (saved && isCloud) {
      setRemoteTransfers(null)
      void syncRoomFromServer(false)
    }
    return saved
  }

  async function handleResetMemberClaim(participantId: string): Promise<boolean> {
    if (!roomState || roomState.room.status !== 'ACTIVE') {
      return false
    }
    if (isCloud) {
      if (!navigator.onLine || !networkOnline || offlineMode) {
        setStorageError('Reconnect to reset a member claim in a cloud room.')
        return false
      }
      try {
        await resetParticipantClaim(roomCode, participantId)
      } catch (error) {
        setStorageError(getErrorMessage(error))
        return false
      }
    }
    const current = roomStateRef.current ?? roomState
    const saved = persistRoomState({
      ...current,
      room: {
        ...current.room,
        participants: current.room.participants.map((participant) => (
          participant.id === participantId
            ? { ...participant, isClaimed: false }
            : participant
        )),
      },
    })
    if (saved && isCloud) {
      void syncRoomFromServer(false)
    }
    return saved
  }

  async function handleSubmitMessage(event: FormEvent<HTMLFormElement>): Promise<void> {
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
      const clientUuid = crypto.randomUUID()
      let note: ChatNote = {
        id: crypto.randomUUID(),
        roomId: roomState.room.id,
        authorId: currentParticipantId,
        text: rawMessage,
        createdAt: new Date().toISOString(),
      }
      const canSend = isCloud && navigator.onLine && networkOnline && !offlineMode
      const shouldQueue = isCloud && !canSend
      if (canSend) {
        try {
          note = await createNote(roomCode, { clientUuid, text: rawMessage })
        } catch (error) {
          if (error instanceof ApiError && error.status === 0) {
            if (!queueMutation({
              type: 'create_note',
              payload: { clientUuid, text: rawMessage },
            })) {
              return
            }
          } else {
            setStorageError(getErrorMessage(error))
            return
          }
        }
      } else if (shouldQueue) {
        if (!queueMutation({
          type: 'create_note',
          payload: { clientUuid, text: rawMessage },
        })) {
          return
        }
      }
      const currentState = roomStateRef.current ?? roomState
      if (persistRoomState({ ...currentState, notes: [...currentState.notes, note] })) {
        setMessage('')
        setParseError('')
      }
      if (canSend) {
        void syncRoomFromServer(false)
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

  async function handleConfirmDraft(confirmedDraft: DraftExpense): Promise<void> {
    if (!roomState || roomState.room.status !== 'ACTIVE') {
      return
    }
    const canSend = isCloud && navigator.onLine && networkOnline && !offlineMode
    const shouldQueue = isCloud && !canSend
    const payload = {
      clientUuid: confirmedDraft.clientUuid,
      type: confirmedDraft.type,
      splitMode: confirmedDraft.splitMode,
      paidById: confirmedDraft.paidById,
      amount: confirmedDraft.amount,
      description: confirmedDraft.description,
      rawMessage: confirmedDraft.rawMessage,
      splits: confirmedDraft.splits,
    }
    let expense: Expense = {
      ...confirmedDraft,
      id: crypto.randomUUID(),
      syncStatus: shouldQueue ? 'pending_offline' : 'synced',
      createdAt: new Date().toISOString(),
    }
    if (canSend) {
      try {
        const result = await createExpense(roomCode, payload)
        expense = { ...result.expense, syncStatus: 'synced' }
      } catch (error) {
        if (error instanceof ApiError && error.status === 0) {
          if (!queueMutation({ type: 'create_expense', payload })) {
            return
          }
          expense = { ...expense, syncStatus: 'pending_offline' }
        } else {
          setStorageError(getErrorMessage(error))
          return
        }
      }
    } else if (shouldQueue) {
      if (!queueMutation({ type: 'create_expense', payload })) {
        return
      }
    }
    const currentState = roomStateRef.current ?? roomState
    if (persistRoomState({ ...currentState, expenses: [...currentState.expenses, expense] })) {
      setDraft(null)
    }
    if (canSend) {
      void syncRoomFromServer(false)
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

  async function handleToggleParticipant(expense: Expense, participantId: string): Promise<void> {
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
    const expectedVersion = expense.version ?? 1
    const canSend = isCloud && navigator.onLine && networkOnline && !offlineMode
    const shouldQueue = isCloud && !canSend
    const optimisticExpense: Expense = {
      ...updatedExpense,
      version: expectedVersion + 1,
      syncStatus: shouldQueue ? 'pending_offline' : 'synced',
    }
    if (canSend) {
      try {
        const result = await toggleSelfExpense(roomCode, expense.id, expectedVersion)
        optimisticExpense.version = result.version
        optimisticExpense.splits = result.splits
        optimisticExpense.syncStatus = 'synced'
      } catch (error) {
        if (error instanceof ApiError && error.status === 0) {
          if (!queueMutation({
            type: 'toggle_self',
            payload: { expenseId: expense.id, expectedVersion },
          }, expense.clientUuid)) {
            return
          }
          optimisticExpense.syncStatus = 'pending_offline'
        } else {
          if (error instanceof ApiError && error.status === 409) {
            await syncRoomFromServer(false)
            setStorageError('Updated by someone else — refreshed')
          } else {
            setStorageError(getErrorMessage(error))
          }
          return
        }
      }
    } else if (shouldQueue) {
      if (!queueMutation({
        type: 'toggle_self',
        payload: { expenseId: expense.id, expectedVersion },
      }, expense.clientUuid)) {
        return
      }
    }
    persistRoomState({
      ...(roomStateRef.current ?? roomState),
      expenses: (roomStateRef.current ?? roomState).expenses.map((roomExpense) =>
        roomExpense.id === expense.id ? optimisticExpense : roomExpense,
      ),
    })
    if (canSend) {
      void syncRoomFromServer(false)
    }
  }

  async function handleEditExpense(
    updatedExpense: Expense,
    allowDuplicate = false,
  ): Promise<string | null> {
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
    const expectedVersion = updatedExpense.version ?? 1
    const payload = {
      expectedVersion,
      amount: updatedExpense.amount,
      description: updatedExpense.description,
      splitMode: updatedExpense.splitMode,
      splits: updatedExpense.splits,
    }
    const canSend = isCloud && navigator.onLine && networkOnline && !offlineMode
    const shouldQueue = isCloud && !canSend
    let savedExpense: Expense = {
      ...updatedExpense,
      version: expectedVersion + 1,
      syncStatus: shouldQueue ? 'pending_offline' : 'synced',
    }
    if (canSend) {
      try {
        savedExpense = { ...(await editExpense(roomCode, updatedExpense.id, payload)), syncStatus: 'synced' }
      } catch (error) {
        if (error instanceof ApiError && error.status === 0) {
          if (!queueMutation({
            type: 'edit_expense',
            payload: { expenseId: updatedExpense.id, ...payload },
          }, updatedExpense.clientUuid)) {
            return null
          }
          savedExpense.syncStatus = 'pending_offline'
        } else {
          if (error instanceof ApiError && error.status === 409) {
            await syncRoomFromServer(false)
            setStorageError('Updated by someone else — refreshed')
          } else {
            setStorageError(getErrorMessage(error))
          }
          return null
        }
      }
    } else if (shouldQueue) {
      if (!queueMutation({
        type: 'edit_expense',
        payload: { expenseId: updatedExpense.id, ...payload },
      }, updatedExpense.clientUuid)) {
        return null
      }
    }
    persistRoomState({
      ...(roomStateRef.current ?? roomState),
      expenses: (roomStateRef.current ?? roomState).expenses.map((expense) =>
        expense.id === updatedExpense.id ? savedExpense : expense,
      ),
    })
    if (canSend) {
      void syncRoomFromServer(false)
    }
    return null
  }

  async function handleDeleteExpense(expenseId: string): Promise<void> {
    if (!roomState || roomState.room.status !== 'ACTIVE') {
      return
    }
    const canSend = isCloud && navigator.onLine && networkOnline && !offlineMode
    const shouldQueue = isCloud && !canSend
    const targetExpense = (roomStateRef.current ?? roomState).expenses.find(
      (expense) => expense.id === expenseId,
    )
    if (canSend) {
      try {
        await deleteExpense(roomCode, expenseId)
      } catch (error) {
        if (error instanceof ApiError && error.status === 0) {
          if (!queueMutation({
            type: 'delete_expense',
            payload: { expenseId },
          }, targetExpense?.clientUuid)) {
            return
          }
        } else {
          setStorageError(getErrorMessage(error))
          return
        }
      }
    } else if (shouldQueue) {
      if (!queueMutation({
        type: 'delete_expense',
        payload: { expenseId },
      }, targetExpense?.clientUuid)) {
        return
      }
    }
    persistRoomState({
      ...(roomStateRef.current ?? roomState),
      expenses: (roomStateRef.current ?? roomState).expenses.filter((expense) => expense.id !== expenseId),
    })
    if (canSend) {
      void syncRoomFromServer(false)
    }
  }

  async function handleToggleSettled(transfer: SettlementTransfer): Promise<void> {
    if (!roomState) {
      return
    }
    const canSend = isCloud && navigator.onLine && networkOnline && !offlineMode
    const shouldQueue = isCloud && !canSend
    const settlementExpense = createSettlementExpense(
      transfer,
      roomState.room.id,
      shouldQueue,
    )
    const payload = {
      clientUuid: settlementExpense.clientUuid,
      type: settlementExpense.type,
      splitMode: settlementExpense.splitMode,
      paidById: settlementExpense.paidById,
      amount: settlementExpense.amount,
      description: settlementExpense.description,
      rawMessage: settlementExpense.rawMessage,
      splits: settlementExpense.splits,
    }
    if (canSend) {
      try {
        const result = await createExpense(roomCode, payload)
        settlementExpense.id = result.expense.id
        settlementExpense.syncStatus = 'synced'
        settlementExpense.version = result.expense.version
      } catch (error) {
        if (error instanceof ApiError && error.status === 0) {
          if (!queueMutation({ type: 'create_expense', payload })) {
            return
          }
          settlementExpense.syncStatus = 'pending_offline'
        } else {
          setStorageError(getErrorMessage(error))
          return
        }
      }
    } else if (shouldQueue) {
      if (!queueMutation({ type: 'create_expense', payload })) {
        return
      }
    }
    persistRoomState({
      ...(roomStateRef.current ?? roomState),
      expenses: [...(roomStateRef.current ?? roomState).expenses, settlementExpense],
      settledTransferIds: [],
    })
    setRemoteTransfers(null)
    if (canSend) {
      void syncRoomFromServer(false)
    }
  }

  async function handleUndoSettlement(expenseId: string): Promise<void> {
    if (!roomState) {
      return
    }
    const canSend = isCloud && navigator.onLine && networkOnline && !offlineMode
    const shouldQueue = isCloud && !canSend
    const targetExpense = (roomStateRef.current ?? roomState).expenses.find(
      (expense) => expense.id === expenseId,
    )
    if (canSend) {
      try {
        await deleteExpense(roomCode, expenseId)
      } catch (error) {
        if (error instanceof ApiError && error.status === 0) {
          if (!queueMutation({
            type: 'delete_expense',
            payload: { expenseId },
          }, targetExpense?.clientUuid)) {
            return
          }
        } else {
          setStorageError(getErrorMessage(error))
          return
        }
      }
    } else if (shouldQueue) {
      if (!queueMutation({
        type: 'delete_expense',
        payload: { expenseId },
      }, targetExpense?.clientUuid)) {
        return
      }
    }
    persistRoomState({
      ...(roomStateRef.current ?? roomState),
      expenses: (roomStateRef.current ?? roomState).expenses.filter((expense) => expense.id !== expenseId),
    })
    setRemoteTransfers(null)
    if (canSend) {
      void syncRoomFromServer(false)
    }
  }

  async function handleToggleRoomLock(): Promise<void> {
    if (!roomState) {
      return
    }
    if (!isCurrentUserHost) {
      setStorageError('Only the trip host can lock or unlock this room.')
      return
    }
    const status = roomState.room.status === 'LOCKED' ? 'ACTIVE' : 'LOCKED'
    if (isCloud) {
      if (!navigator.onLine || !networkOnline || offlineMode) {
        setStorageError('Reconnect to change cloud room settings.')
        return
      }
      try {
        const updatedRoom = await updateRoomSettings(roomCode, { status })
        if (persistRoomState({
          ...(roomStateRef.current ?? roomState),
          room: updatedRoom,
        })) {
          setDraft(null)
          setRemoteTransfers(null)
        }
      } catch (error) {
        if (error instanceof ApiError && error.status === 0) {
          setNetworkOnline(false)
        }
        setStorageError(getErrorMessage(error))
      }
      return
    }
    if (persistRoomState({
      ...(roomStateRef.current ?? roomState),
      room: { ...roomState.room, status },
    })) {
      setDraft(null)
    }
  }

  async function handleOpenSettlements(): Promise<void> {
    setIsSettlementOpen(true)
    if (!isCloud || !navigator.onLine || !networkOnline || offlineMode) {
      return
    }
    try {
      const summary = await getSettlement(roomCode)
      setRemoteTransfers(summary.transfers)
      setStorageError('')
    } catch (error) {
      if (error instanceof ApiError && error.status === 0) {
        setNetworkOnline(false)
      }
      setStorageError(getErrorMessage(error))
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

  if (!roomState && isInitialLoading) {
    return (
      <main className="room-not-found">
        <section className="room-not-found-card" aria-labelledby="room-loading-title">
          <p className="room-panel-eyebrow">Cloud trip</p>
          <h1 id="room-loading-title">Loading your trip…</h1>
          <p>Syncing the latest room state from SplitRoom.</p>
        </section>
      </main>
    )
  }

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
        syncStatusText={syncStatusText}
        onOfflineModeChange={handleOfflineModeChange}
        participants={participants}
        onAddGhostMember={handleAddGhostMember}
        canResetClaims={isCloud
          ? Boolean(roomState.room.hostId && getHostAuth()?.host.id === roomState.room.hostId)
          : isCurrentUserHost}
        onResetMemberClaim={handleResetMemberClaim}
        onOpenSettlements={() => void handleOpenSettlements()}
      />

      {storageError && !isSettlementOpen && (
        <p className="room-storage-error" role="alert">{storageError}</p>
      )}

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
                <button className="btn-secondary" type="button" onClick={() => void handleOpenSettlements()}>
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
          externalError={storageError}
          onToggleSettled={handleToggleSettled}
          onUndoSettlement={handleUndoSettlement}
          onToggleRoomLock={handleToggleRoomLock}
          isHost={isCurrentUserHost}
          onClose={() => setIsSettlementOpen(false)}
        />
      )}
    </div>
  )
}
