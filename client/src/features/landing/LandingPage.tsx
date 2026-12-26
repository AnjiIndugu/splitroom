import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowRight, Check, ChevronRight, LogIn, LogOut, ReceiptText, X } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import type {
  Participant,
  PersistedRoomState,
  RecentRoomSummary,
  Room,
} from '@shared/types'
import { formatINR } from '../../utils/currency'
import {
  ApiError,
  addParticipant,
  claimParticipant,
  clearHostAuth,
  createRoom as createCloudRoom,
  getHostAuth,
  getHostMe,
  getRoomPreview,
  getRoomSnapshot,
  isCloudRoom,
  loginHost,
  markCloudRoom,
  registerHost,
  type HostAuth,
  type HostRoomSummary,
  type RoomPreview,
} from '../../utils/api'
import {
  getUserIdentity,
  loadRecentRooms,
  loadRoomState,
  mergeServerSnapshot,
  saveRoomState,
  saveUserIdentity,
} from '../../utils/storage'
import './LandingPage.css'

type LandingTab = 'create' | 'join'
type AuthMode = 'signin' | 'register'

interface HostErrors {
  tripName?: string
  name?: string
  form?: string
}

interface ClaimRoom {
  room: Pick<Room, 'id' | 'roomCode' | 'title' | 'status' | 'participants'>
    & { allowNewJoins?: boolean; createdAt?: string }
  localState: PersistedRoomState | null
  savedIdentity: Participant | null
  isRemote: boolean
}

const roomCodeCharacters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'

function createRoomCode(): string {
  const randomBytes = crypto.getRandomValues(new Uint8Array(6))
  return Array.from(
    randomBytes,
    (byte) => roomCodeCharacters[byte % roomCodeCharacters.length],
  ).join('')
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unable to save this room right now.'
}

function parseFriendNames(rawNames: string, hostName: string): string[] {
  const usedNames = new Set([hostName.trim().toLocaleLowerCase()])
  return rawNames
    .split(',')
    .map((name) => name.trim())
    .filter((name) => {
      const normalizedName = name.toLocaleLowerCase()
      if (!name || usedNames.has(normalizedName)) {
        return false
      }
      usedNames.add(normalizedName)
      return true
    })
}

export default function LandingPage() {
  const navigate = useNavigate()
  const roomLookupSequence = useRef(0)
  const [activeTab, setActiveTab] = useState<LandingTab>('create')
  const [tripName, setTripName] = useState('')
  const [hostName, setHostName] = useState('')
  const [initialFriends, setInitialFriends] = useState('')
  const [roomCode, setRoomCode] = useState('')
  const [newMemberName, setNewMemberName] = useState('')
  const [hostErrors, setHostErrors] = useState<HostErrors>({})
  const [roomLookupError, setRoomLookupError] = useState('')
  const [claimError, setClaimError] = useState('')
  const [claimRoom, setClaimRoom] = useState<ClaimRoom | null>(null)
  const [isLookingUpRoom, setIsLookingUpRoom] = useState(false)
  const [selectedParticipantId, setSelectedParticipantId] = useState('')
  const [recentRoomsResult] = useState(() => {
    try {
      return { rooms: loadRecentRooms(), error: '' }
    } catch (error) {
      return { rooms: [] as RecentRoomSummary[], error: errorMessage(error) }
    }
  })
  const [actionError, setActionError] = useState('')
  const [hostAuth, setHostAuth] = useState<HostAuth | null>(() => getHostAuth())
  const [cloudRooms, setCloudRooms] = useState<HostRoomSummary[]>([])
  const [cloudTripsError, setCloudTripsError] = useState('')
  const [authOpen, setAuthOpen] = useState(false)
  const [authMode, setAuthMode] = useState<AuthMode>('signin')
  const [authName, setAuthName] = useState('')
  const [authEmail, setAuthEmail] = useState('')
  const [authPassword, setAuthPassword] = useState('')
  const [authError, setAuthError] = useState('')
  const [authBusy, setAuthBusy] = useState(false)
  const { rooms: recentRooms, error: recentError } = recentRoomsResult

  useEffect(() => {
    if (!hostAuth) {
      return
    }

    let active = true
    void getHostMe()
      .then(({ rooms }) => {
        if (active) {
          setCloudRooms(rooms)
          setCloudTripsError('')
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setCloudTripsError(errorMessage(error))
        }
      })
    return () => {
      active = false
    }
  }, [hostAuth])

  async function lookupRoom(code: string): Promise<void> {
    const sequence = ++roomLookupSequence.current
    const normalizedRoomCode = code.trim().toUpperCase()
    if (!/^[A-Z0-9]{6}$/.test(normalizedRoomCode)) {
      setClaimRoom(null)
      setSelectedParticipantId('')
      setRoomLookupError('')
      setClaimError('')
      setIsLookingUpRoom(false)
      return
    }

    let savedRoom: PersistedRoomState | null = null
    let savedIdentity: Participant | null = null
    try {
      savedRoom = loadRoomState(normalizedRoomCode)
      savedIdentity = getUserIdentity(normalizedRoomCode)
      setClaimRoom(savedRoom
        ? { room: savedRoom.room, localState: savedRoom, savedIdentity, isRemote: false }
        : null)
      setSelectedParticipantId(savedRoom?.room.participants.find(
        (participant) => !participant.isClaimed && !participant.isHost,
      )?.id ?? '')
      setRoomLookupError(savedRoom && savedRoom.room.status !== 'ACTIVE'
        ? 'This trip has ended and is locked.'
        : savedRoom ? '' : 'Checking for this room…')
      setClaimError('')
    } catch (error) {
      setRoomLookupError(errorMessage(error))
    }

    setIsLookingUpRoom(true)
    try {
      const preview = await getRoomPreview(normalizedRoomCode)
      if (sequence !== roomLookupSequence.current) {
        return
      }
      showPreviewRoom(preview, savedRoom, savedIdentity)
    } catch (error) {
      if (sequence !== roomLookupSequence.current) {
        return
      }
      if (error instanceof ApiError && error.status === 0) {
        if (!savedRoom) {
          setClaimRoom(null)
          setRoomLookupError(
            navigator.onLine
              ? 'Could not reach the server. Check your connection and try again.'
              : 'You are offline and this room has not been opened on this device yet.',
          )
        }
      } else {
        setRoomLookupError(errorMessage(error))
      }
    } finally {
      if (sequence === roomLookupSequence.current) {
        setIsLookingUpRoom(false)
      }
    }
  }

  function showPreviewRoom(
    preview: RoomPreview,
    localState: PersistedRoomState | null,
    savedIdentity: Participant | null,
  ): void {
    const participants: Participant[] = preview.participants.map((participant) => ({
      ...participant,
      roomId: localState?.room.id ?? `preview-${preview.roomCode}`,
    }))
    const matchingSavedIdentity = savedIdentity
      ? participants.find((participant) => participant.id === savedIdentity.id) ?? null
      : null
    const selected = participants.find(
      (participant) => !participant.isClaimed && !participant.isHost,
    )?.id ?? ''
    setClaimRoom({
      room: {
        id: localState?.room.id ?? `preview-${preview.roomCode}`,
        roomCode: preview.roomCode,
        title: preview.title,
        status: preview.status,
        allowNewJoins: preview.allowNewJoins,
        participants,
        ...(localState ? { createdAt: localState.room.createdAt } : {}),
      },
      localState,
      savedIdentity: matchingSavedIdentity,
      isRemote: true,
    })
    setSelectedParticipantId(selected)
    setRoomLookupError(preview.status === 'ACTIVE' ? '' : 'This trip has ended and is locked.')
    setClaimError('')
  }

  function localStateFromPreview(
    preview: RoomPreview,
    participant: Participant,
  ): PersistedRoomState {
    const roomId = participant.roomId
    return {
      room: {
        id: roomId,
        roomCode: preview.roomCode,
        title: preview.title,
        status: preview.status,
        allowNewJoins: preview.allowNewJoins,
        createdAt: new Date().toISOString(),
        participants: preview.participants.map((member) => ({
          ...member,
          roomId,
        })).map((member) => member.id === participant.id ? participant : member),
      },
      expenses: [],
      notes: [],
      settledTransferIds: [],
      lastSyncedAt: null,
    }
  }

  async function saveJoinedCloudRoom(
    preview: RoomPreview,
    participant: Participant,
  ): Promise<void> {
    const localState = claimRoom?.localState ?? null
    try {
      const snapshot = await getRoomSnapshot(preview.roomCode, localState?.lastSyncedAt ?? undefined)
      const state = mergeServerSnapshot(preview.roomCode, localState, snapshot)
      saveRoomState(preview.roomCode, state)
      const snapshotParticipant = state.room.participants.find(({ id }) => id === participant.id)
      saveUserIdentity(preview.roomCode, snapshotParticipant ?? participant)
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 0) {
        throw error
      }
      const state = localState ?? localStateFromPreview(preview, participant)
      saveRoomState(preview.roomCode, state)
      saveUserIdentity(preview.roomCode, participant)
    }
    markCloudRoom(preview.roomCode)
    navigate(`/room/${preview.roomCode}`)
  }

  async function handleAuthSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    setAuthBusy(true)
    setAuthError('')
    try {
      const auth = authMode === 'signin'
        ? await loginHost({ email: authEmail.trim(), password: authPassword })
        : await registerHost({
          name: authName.trim(),
          email: authEmail.trim(),
          password: authPassword,
        })
      setHostAuth(auth)
      setAuthOpen(false)
      setAuthPassword('')
    } catch (error) {
      setAuthError(errorMessage(error))
    } finally {
      setAuthBusy(false)
    }
  }

  function handleSignOut(): void {
    clearHostAuth()
    setHostAuth(null)
    setCloudRooms([])
    setCloudTripsError('')
  }

  function openCloudRoom(room: HostRoomSummary): void {
    markCloudRoom(room.roomCode)
    navigate(`/room/${room.roomCode}`)
  }

  async function handleExploreDemo(): Promise<void> {
    setActionError('')
    if (!navigator.onLine) {
      handleResumeRoom('GOA26X')
      return
    }
    try {
      const preview = await getRoomPreview('GOA26X')
      const savedIdentity = getUserIdentity('GOA26X')
      const matchingMember = preview.participants.find(
        ({ id }) => id === savedIdentity?.id,
      )
      let participant: Participant

      if (matchingMember && (getHostAuth() || isCloudRoom('GOA26X'))) {
        participant = {
          ...matchingMember,
          roomId: `preview-${preview.roomCode}`,
        }
      } else {
        const unclaimed = preview.participants.find(
          (member) => !member.isHost && !member.isClaimed,
        )
        if (unclaimed) {
          const result = await claimParticipant(preview.roomCode, unclaimed.id)
          participant = result.participant
        } else {
          const guestName = `Guest ${crypto.randomUUID().slice(0, 5)}`
          const result = await addParticipant(preview.roomCode, guestName)
          if (!result.roomToken) {
            throw new Error('The server did not issue a room membership token.')
          }
          participant = result.participant
        }
      }

      try {
        const snapshot = await getRoomSnapshot(preview.roomCode)
        const state = mergeServerSnapshot(
          preview.roomCode,
          loadRoomState(preview.roomCode),
          snapshot,
        )
        saveRoomState(preview.roomCode, state)
        saveUserIdentity(
          preview.roomCode,
          state.room.participants.find(({ id }) => id === participant.id) ?? participant,
        )
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 0) {
          throw error
        }
        const state = localStateFromPreview(preview, participant)
        saveRoomState(preview.roomCode, state)
        saveUserIdentity(preview.roomCode, participant)
      }
      markCloudRoom(preview.roomCode)
      navigate('/room/GOA26X')
    } catch (error) {
      if (error instanceof ApiError && error.status === 0) {
        handleResumeRoom('GOA26X')
      } else {
        setActionError(errorMessage(error))
      }
    }
  }

  async function handleCreateRoom(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    const trimmedTripName = tripName.trim()
    const trimmedHostName = hostAuth?.host.name ?? hostName.trim()
    const errors: HostErrors = {}

    if (!trimmedTripName) {
      errors.tripName = 'Enter a trip name.'
    }
    if (!trimmedHostName) {
      errors.name = 'Enter your name.'
    }
    setHostErrors(errors)

    if (Object.keys(errors).length > 0) {
      return
    }

    const initialFriendNames = parseFriendNames(initialFriends, trimmedHostName)
    if (navigator.onLine) {
      try {
        const cloudRoom = await createCloudRoom({
          title: trimmedTripName,
          displayName: trimmedHostName,
          initialFriends: initialFriendNames,
        })
        const state: PersistedRoomState = {
          room: cloudRoom.room,
          expenses: [],
          notes: [],
          settledTransferIds: [],
          lastSyncedAt: null,
        }
        saveRoomState(cloudRoom.room.roomCode, state)
        saveUserIdentity(cloudRoom.room.roomCode, cloudRoom.currentParticipant)
        navigate(`/room/${cloudRoom.room.roomCode}`)
        return
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 0) {
          setHostErrors({ form: errorMessage(error) })
          return
        }
      }
    }

    const code = createRoomCode()
    const room: Room = {
      id: crypto.randomUUID(),
      roomCode: code,
      title: trimmedTripName,
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
      participants: [],
    }
    const host: Participant = {
      id: crypto.randomUUID(),
      roomId: room.id,
      displayName: trimmedHostName,
      isHost: true,
      isClaimed: true,
    }
    const friends = initialFriendNames.map((displayName) => ({
      id: crypto.randomUUID(),
      roomId: room.id,
      displayName,
      isHost: false,
      isClaimed: false,
    }))
    room.participants = [host, ...friends]

    try {
      saveRoomState(code, {
        room,
        expenses: [],
        notes: [],
        settledTransferIds: [],
        lastSyncedAt: null,
      })
      saveUserIdentity(code, host)
      navigate(`/room/${code}`)
    } catch (error) {
      setHostErrors({ form: errorMessage(error) })
    }
  }

  async function handleClaimExisting(): Promise<void> {
    if (!claimRoom) {
      return
    }
    const selectedParticipant = claimRoom.room.participants.find(
      (participant) => participant.id === selectedParticipantId,
    )
    if (!selectedParticipant) {
      setClaimError('Choose a member profile to continue.')
      return
    }

    if (claimRoom.isRemote && (selectedParticipant.isClaimed || selectedParticipant.isHost)) {
      setClaimError('This profile is already claimed. Open this link in your original browser or ask the host to reset your slot.')
      return
    }

    if (claimRoom.isRemote) {
      try {
        const result = await claimParticipant(roomCode, selectedParticipant.id)
        await saveJoinedCloudRoom(
          {
            roomCode: claimRoom.room.roomCode,
            title: claimRoom.room.title,
            status: claimRoom.room.status,
            allowNewJoins: claimRoom.room.allowNewJoins ?? true,
            participants: claimRoom.room.participants,
          },
          result.participant,
        )
      } catch (error) {
        setClaimError(errorMessage(error))
      }
      return
    }

    if (!claimRoom.localState) {
      setClaimError('This room is not available locally.')
      return
    }
    const claimedParticipant = { ...selectedParticipant, isClaimed: true }
    const updatedState: PersistedRoomState = {
      ...claimRoom.localState,
      room: {
        ...claimRoom.localState.room,
        participants: claimRoom.localState.room.participants.map((participant) => (
          participant.id === claimedParticipant.id ? claimedParticipant : participant
        )),
      },
    }

    try {
      saveRoomState(roomCode, updatedState)
      saveUserIdentity(roomCode, claimedParticipant)
      navigate(`/room/${roomCode}`)
    } catch (error) {
      setClaimError(errorMessage(error))
    }
  }

  async function handleJoinAsNew(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (!claimRoom) {
      return
    }
    const trimmedName = newMemberName.trim()
    if (!trimmedName) {
      setClaimError('Enter your name to join.')
      return
    }
    if (claimRoom.room.participants.some(
      (participant) => participant.displayName.toLocaleLowerCase() === trimmedName.toLocaleLowerCase(),
    )) {
      setClaimError('That name is already in this room. Choose that member above to claim their profile.')
      return
    }

    if (claimRoom.isRemote) {
      try {
        const result = await addParticipant(roomCode, trimmedName)
        if (!result.roomToken) {
          setClaimError('The server did not issue a room membership token.')
          return
        }
        await saveJoinedCloudRoom(
          {
            roomCode: claimRoom.room.roomCode,
            title: claimRoom.room.title,
            status: claimRoom.room.status,
            allowNewJoins: claimRoom.room.allowNewJoins ?? true,
            participants: claimRoom.room.participants,
          },
          result.participant,
        )
      } catch (error) {
        setClaimError(errorMessage(error))
      }
      return
    }

    if (!claimRoom.localState) {
      setClaimError('This room is not available locally.')
      return
    }
    const participant: Participant = {
      id: crypto.randomUUID(),
      roomId: claimRoom.localState.room.id,
      displayName: trimmedName,
      isHost: false,
      isClaimed: true,
    }
    const updatedState: PersistedRoomState = {
      ...claimRoom.localState,
      room: {
        ...claimRoom.localState.room,
        participants: [...claimRoom.localState.room.participants, participant],
      },
    }

    try {
      saveRoomState(roomCode, updatedState)
      saveUserIdentity(roomCode, participant)
      navigate(`/room/${roomCode}`)
    } catch (error) {
      setClaimError(errorMessage(error))
    }
  }

  function handleResumeRoom(code: string): void {
    setActionError('')
    try {
      const savedRoom = loadRoomState(code)
      if (!savedRoom) {
        setActionError(`Room ${code} is no longer available on this device.`)
        return
      }
      const identity = getUserIdentity(code)
        ?? savedRoom.room.participants.find((participant) => participant.isHost)
        ?? savedRoom.room.participants[0]
      if (!identity) {
        setActionError(`Room ${code} has no member profile to resume.`)
        return
      }
      saveUserIdentity(code, identity)
      navigate(`/room/${code}`)
    } catch (error) {
      setActionError(errorMessage(error))
    }
  }

  return (
    <div className="landing-page">
      <header className="landing-header">
        <Link className="landing-brand" to="/" aria-label="SplitRoom home">
          <ReceiptText size={21} strokeWidth={1.75} aria-hidden="true" />
          <span>SplitRoom</span>
        </Link>
        <div className="landing-header-actions">
          <span className="landing-status">
            <span className="landing-status-dot" aria-hidden="true" />
            Local-first · Works offline
          </span>
          {hostAuth
            ? (
              <div className="landing-host-session">
                <span>{hostAuth.host.name}</span>
                <button className="btn-ghost" type="button" onClick={handleSignOut}>
                  <LogOut size={14} strokeWidth={1.75} aria-hidden="true" />
                  Sign out
                </button>
              </div>
            )
            : (
              <button
                className="btn-secondary landing-auth-trigger"
                type="button"
                onClick={() => {
                  setAuthMode('signin')
                  setAuthOpen(true)
                }}
              >
                <LogIn size={14} strokeWidth={1.75} aria-hidden="true" />
                Host Sign In
              </button>
            )}
        </div>
      </header>

      {authOpen && (
        <div className="landing-auth-backdrop">
          <section
            className="landing-auth-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="landing-auth-title"
          >
            <div className="landing-auth-heading">
              <div>
                <p className="landing-eyebrow">Host account</p>
                <h2 id="landing-auth-title">
                  {authMode === 'signin' ? 'Sign in' : 'Create account'}
                </h2>
              </div>
              <button
                className="settlement-close"
                type="button"
                aria-label="Close host sign in"
                onClick={() => setAuthOpen(false)}
              >
                <X size={18} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>
            <form className="landing-auth-form" onSubmit={handleAuthSubmit}>
              {authMode === 'register' && (
                <label className="landing-field">
                  Name
                  <input
                    autoComplete="name"
                    value={authName}
                    onChange={(event) => setAuthName(event.target.value)}
                    required
                  />
                </label>
              )}
              <label className="landing-field">
                Email
                <input
                  type="email"
                  autoComplete="email"
                  value={authEmail}
                  onChange={(event) => setAuthEmail(event.target.value)}
                  required
                />
              </label>
              <label className="landing-field">
                Password
                <input
                  type="password"
                  autoComplete={authMode === 'signin' ? 'current-password' : 'new-password'}
                  value={authPassword}
                  onChange={(event) => setAuthPassword(event.target.value)}
                  required
                />
              </label>
              {authError && <p className="landing-error" role="alert">{authError}</p>}
              <button className="btn-primary landing-submit" type="submit" disabled={authBusy}>
                {authBusy ? 'Please wait…' : authMode === 'signin' ? 'Sign in' : 'Create account'}
              </button>
              <button
                className="btn-ghost landing-auth-switch"
                type="button"
                onClick={() => {
                  setAuthMode(authMode === 'signin' ? 'register' : 'signin')
                  setAuthError('')
                }}
              >
                {authMode === 'signin' ? 'Create a host account' : 'Already have an account? Sign in'}
              </button>
            </form>
          </section>
        </div>
      )}

      {hostAuth && (
        <section className="recent-trips cloud-trips" aria-labelledby="cloud-trips-title">
          <div className="recent-trips-heading">
            <h2 id="cloud-trips-title">Cloud Trips</h2>
            <span>{cloudRooms.length} hosted</span>
          </div>
          {cloudTripsError && <p className="landing-inline-message" role="alert">{cloudTripsError}</p>}
          {cloudRooms.length > 0 && (
            <div className="recent-trips-list">
              {cloudRooms.map((room) => (
                <button
                  className="recent-trip-card"
                  key={room.id}
                  type="button"
                  onClick={() => openCloudRoom(room)}
                  aria-label={`Open ${room.title}, room ${room.roomCode}`}
                >
                  <span className="recent-trip-main">
                    <strong>{room.title}</strong>
                    <span className="recent-trip-code">{room.roomCode}</span>
                  </span>
                  <span className="recent-trip-meta">
                    <span className="currency">{formatINR(room.totalSpend)}</span>
                    <span>{room.memberCount} {room.memberCount === 1 ? 'member' : 'members'}</span>
                  </span>
                  <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" />
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {recentRooms.length > 0 && (
        <section className="recent-trips" aria-labelledby="recent-trips-title">
          <div className="recent-trips-heading">
            <h2 id="recent-trips-title">Resume active trip</h2>
            <span>{recentRooms.length} saved locally</span>
          </div>
          <div className="recent-trips-list">
            {recentRooms.map((recentRoom) => (
              <button
                className="recent-trip-card"
                key={recentRoom.roomCode}
                type="button"
                onClick={() => handleResumeRoom(recentRoom.roomCode)}
                aria-label={`Resume ${recentRoom.title}, room ${recentRoom.roomCode}`}
              >
                <span className="recent-trip-main">
                  <strong>{recentRoom.title}</strong>
                  <span className="recent-trip-code">{recentRoom.roomCode}</span>
                </span>
                <span className="recent-trip-meta">
                  <span className="currency">{formatINR(recentRoom.totalSpend)}</span>
                  <span>{recentRoom.memberCount} {recentRoom.memberCount === 1 ? 'member' : 'members'}</span>
                </span>
                <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" />
              </button>
            ))}
          </div>
        </section>
      )}

      <main className="landing-main">
        <section className="landing-grid" aria-label="Create or join a trip">
          <div className="landing-intro">
            <p className="landing-eyebrow">A ledger built for the group chat</p>
            <h1>Split trip expenses at chat speed.</h1>
            <p className="landing-description">
              Say what you paid. Review the split. Keep the trip moving.
            </p>

            <article className="live-preview" aria-label="Expense message converted to a split receipt">
              <div className="live-preview-caption">
                <span>From chat</span>
                <span className="live-preview-arrow" aria-hidden="true">→</span>
                <span>To ledger</span>
              </div>
              <p className="live-preview-message">Sai paid 800 petrol -Priya</p>
              <div className="live-preview-receipt">
                <div className="live-preview-receipt-header">
                  <span>Petrol</span>
                  <strong className="currency">{formatINR(800)}</strong>
                </div>
                <div className="live-preview-divider" />
                <div className="live-preview-split">
                  <span>Aarav</span>
                  <strong className="currency">{formatINR(266.66)}</strong>
                </div>
                <div className="live-preview-split">
                  <span>Kiran</span>
                  <strong className="currency">{formatINR(266.67)}</strong>
                </div>
                <div className="live-preview-split">
                  <span>Sai</span>
                  <strong className="currency">{formatINR(266.67)}</strong>
                </div>
              </div>
            </article>

            <button
              className="demo-text-link"
              type="button"
              onClick={() => void handleExploreDemo()}
            >
              Explore demo room (GOA26X)
              <ArrowRight size={15} strokeWidth={1.75} aria-hidden="true" />
            </button>
            {actionError && <p className="landing-error" role="alert">{actionError}</p>}
            {recentError && <p className="landing-error" role="alert">{recentError}</p>}
          </div>

          <section className="action-card" aria-label="Trip actions">
            <div className="action-tabs" role="tablist" aria-label="Choose an action">
              <button
                id="create-tab"
                type="button"
                role="tab"
                aria-selected={activeTab === 'create'}
                aria-controls="create-panel"
                className={activeTab === 'create' ? 'is-active' : ''}
                onClick={() => setActiveTab('create')}
              >
                Start a Trip
              </button>
              <button
                id="join-tab"
                type="button"
                role="tab"
                aria-selected={activeTab === 'join'}
                aria-controls="join-panel"
                className={activeTab === 'join' ? 'is-active' : ''}
                onClick={() => setActiveTab('join')}
              >
                Join with Code
              </button>
            </div>

            {activeTab === 'create'
              ? (
                <section
                  id="create-panel"
                  className="action-panel"
                  role="tabpanel"
                  aria-labelledby="create-tab"
                >
                  <div className="action-panel-heading">
                    <h2>Start a Trip</h2>
                    <p>Start a room for your group. It syncs across devices when you are online.</p>
                  </div>
                  <form className="action-form" noValidate onSubmit={handleCreateRoom}>
                    <div className="landing-field">
                      <label htmlFor="trip-name">Trip name</label>
                      <input
                        id="trip-name"
                        name="tripName"
                        autoComplete="off"
                        value={tripName}
                        onChange={(event) => {
                          setTripName(event.target.value)
                          setHostErrors({})
                        }}
                        aria-invalid={Boolean(hostErrors.tripName)}
                        aria-describedby={hostErrors.tripName ? 'trip-name-error' : undefined}
                      />
                      {hostErrors.tripName && (
                        <span className="landing-field-error" id="trip-name-error" role="alert">
                          {hostErrors.tripName}
                        </span>
                      )}
                    </div>
                    <div className="landing-field">
                      <label htmlFor="host-name">{hostAuth ? 'Host account' : 'Your name'}</label>
                      <input
                        id="host-name"
                        name="hostName"
                        autoComplete="name"
                        value={hostAuth?.host.name ?? hostName}
                        disabled={Boolean(hostAuth)}
                        onChange={(event) => {
                          setHostName(event.target.value)
                          setHostErrors({})
                        }}
                        aria-invalid={Boolean(hostErrors.name)}
                        aria-describedby={hostErrors.name ? 'host-name-error' : undefined}
                      />
                      {hostErrors.name && (
                        <span className="landing-field-error" id="host-name-error" role="alert">
                          {hostErrors.name}
                        </span>
                      )}
                    </div>
                    <div className="landing-field">
                      <label htmlFor="initial-friends">
                        Add friends <span className="field-optional">Optional</span>
                      </label>
                      <input
                        id="initial-friends"
                        name="initialFriends"
                        autoComplete="off"
                        placeholder="Kiran, Priya, Sai"
                        value={initialFriends}
                        onChange={(event) => setInitialFriends(event.target.value)}
                        aria-describedby="initial-friends-help"
                      />
                      <span className="field-help" id="initial-friends-help">
                        Comma-separated names are added as unclaimed members.
                      </span>
                    </div>
                    {hostErrors.form && <p className="landing-error" role="alert">{hostErrors.form}</p>}
                    <button className="btn-primary landing-submit" type="submit">
                      Create room
                      <ArrowRight size={16} strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  </form>
                </section>
              )
              : (
                <section
                  id="join-panel"
                  className="action-panel"
                  role="tabpanel"
                  aria-labelledby="join-tab"
                >
                  <div className="action-panel-heading">
                    <h2>Claim your name</h2>
                    <p>Enter a room code, then choose your saved member profile.</p>
                  </div>
                  <div className="action-form">
                    <div className="landing-field">
                      <label htmlFor="room-code">Room code</label>
                      <input
                        id="room-code"
                        name="roomCode"
                        autoComplete="off"
                        autoCapitalize="characters"
                        maxLength={6}
                        value={roomCode}
                        onChange={(event) => {
                          const code = event.target.value.toUpperCase()
                          setRoomCode(code)
                          void lookupRoom(code)
                        }}
                        aria-describedby={roomLookupError ? 'room-code-error' : 'room-code-help'}
                      />
                      {roomLookupError && (
                        <span className="landing-field-error" id="room-code-error" role="alert">
                          {roomLookupError}
                        </span>
                      )}
                      {!roomLookupError && !isLookingUpRoom && (
                        <span className="field-help" id="room-code-help">
                          Find a shared room online or use a saved room while offline.
                        </span>
                      )}
                    </div>

                    {claimRoom?.room.status === 'ACTIVE' && (
                      <div className="claim-picker">
                        {claimRoom.savedIdentity && claimRoom.localState && (
                          <div className="claim-resume-banner">
                            <p className="field-help">
                              Already joined on this device as <strong>{claimRoom.savedIdentity.displayName}</strong>.
                            </p>
                            <button
                              className="btn-primary landing-submit"
                              type="button"
                              onClick={() => handleResumeRoom(claimRoom.room.roomCode)}
                            >
                              Enter room as {claimRoom.savedIdentity.displayName}
                              <ArrowRight size={16} strokeWidth={1.75} aria-hidden="true" />
                            </button>
                          </div>
                        )}

                        <fieldset className="claim-member-list">
                          <legend>Who are you?</legend>
                          {claimRoom.room.participants.map((participant) => {
                            const isLocked = claimRoom.isRemote && (participant.isClaimed || participant.isHost)
                            return (
                              <label
                                className={`claim-member${selectedParticipantId === participant.id
                                  ? ' is-selected'
                                  : ''}${!participant.isClaimed ? ' is-ghost' : ''}${isLocked ? ' is-disabled' : ''}`}
                                key={participant.id}
                              >
                                <input
                                  type="radio"
                                  name="room-member"
                                  value={participant.id}
                                  disabled={isLocked}
                                  checked={selectedParticipantId === participant.id}
                                  onChange={() => {
                                    setSelectedParticipantId(participant.id)
                                    setClaimError('')
                                  }}
                                />
                                <span className="claim-member-name">{participant.displayName}</span>
                                {!participant.isClaimed && (
                                  <span className="ghost-member-label">Unclaimed</span>
                                )}
                                {participant.isHost && (
                                  <span className="ghost-member-label">Host</span>
                                )}
                                {!participant.isHost && participant.isClaimed && (
                                  <span className="ghost-member-label">Claimed</span>
                                )}
                              </label>
                            )
                          })}
                        </fieldset>

                        <button
                          className="btn-primary landing-submit"
                          type="button"
                          disabled={!selectedParticipantId}
                          onClick={handleClaimExisting}
                        >
                          Claim selected profile
                          <Check size={16} strokeWidth={1.75} aria-hidden="true" />
                        </button>

                        {!selectedParticipantId && !claimRoom.savedIdentity && (
                          <p className="field-help">
                            Already joined on another browser? Open the link there, or ask the Host to reset your slot.
                          </p>
                        )}

                        <div className="claim-new-member">
                          <span className="claim-divider">Or join with a new name</span>
                          <form className="action-form" onSubmit={handleJoinAsNew}>
                            <div className="landing-field">
                              <label htmlFor="new-member-name">Your name</label>
                              <input
                                id="new-member-name"
                                autoComplete="name"
                                value={newMemberName}
                                onChange={(event) => {
                                  setNewMemberName(event.target.value)
                                  setClaimError('')
                                }}
                              />
                            </div>
                            <button className="btn-secondary landing-submit" type="submit">
                              Join as new member
                              <ArrowRight size={15} strokeWidth={1.75} aria-hidden="true" />
                            </button>
                          </form>
                        </div>
                      </div>
                    )}
                    {claimError && <p className="landing-error" role="alert">{claimError}</p>}
                  </div>
                </section>
              )}
          </section>
        </section>
      </main>
    </div>
  )
}
