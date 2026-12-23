import { useState, type FormEvent } from 'react'
import { ArrowRight, Check, ChevronRight, ReceiptText } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import type {
  Participant,
  PersistedRoomState,
  RecentRoomSummary,
  Room,
} from '@shared/types'
import { mockRoom } from '../../data/mockRoom'
import { formatINR } from '../../utils/currency'
import {
  getUserIdentity,
  loadRecentRooms,
  loadRoomState,
  saveRoomState,
  saveUserIdentity,
} from '../../utils/storage'
import './LandingPage.css'

type LandingTab = 'create' | 'join'

interface HostErrors {
  tripName?: string
  name?: string
  form?: string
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
  const [activeTab, setActiveTab] = useState<LandingTab>('create')
  const [tripName, setTripName] = useState('')
  const [hostName, setHostName] = useState('')
  const [initialFriends, setInitialFriends] = useState('')
  const [roomCode, setRoomCode] = useState('')
  const [newMemberName, setNewMemberName] = useState('')
  const [hostErrors, setHostErrors] = useState<HostErrors>({})
  const [roomLookupError, setRoomLookupError] = useState('')
  const [claimError, setClaimError] = useState('')
  const [claimRoom, setClaimRoom] = useState<PersistedRoomState | null>(null)
  const [selectedParticipantId, setSelectedParticipantId] = useState('')
  const [recentRoomsResult] = useState(() => {
    try {
      return { rooms: loadRecentRooms(), error: '' }
    } catch (error) {
      return { rooms: [] as RecentRoomSummary[], error: errorMessage(error) }
    }
  })
  const [actionError, setActionError] = useState('')
  const { rooms: recentRooms, error: recentError } = recentRoomsResult

  function lookupRoom(code: string): void {
    const normalizedRoomCode = code.trim().toUpperCase()
    if (!/^[A-Z0-9]{6}$/.test(normalizedRoomCode)) {
      setClaimRoom(null)
      setSelectedParticipantId('')
      setRoomLookupError('')
      setClaimError('')
      return
    }

    try {
      const savedRoom = loadRoomState(normalizedRoomCode)
      setClaimRoom(savedRoom)
      setSelectedParticipantId(
        savedRoom?.room.participants.find((participant) => !participant.isClaimed)?.id
          ?? savedRoom?.room.participants[0]?.id
          ?? '',
      )
      setRoomLookupError(savedRoom
        ? savedRoom.room.status === 'ACTIVE'
          ? ''
          : 'This trip has ended and is locked.'
        : 'No room found on this device. Local rooms cannot yet be joined from another device.')
      setClaimError('')
    } catch (error) {
      setClaimRoom(null)
      setRoomLookupError(errorMessage(error))
    }
  }

  function handleCreateRoom(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const trimmedTripName = tripName.trim()
    const trimmedHostName = hostName.trim()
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
    const friends = parseFriendNames(initialFriends, trimmedHostName).map((displayName) => ({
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

  function handleClaimExisting(): void {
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

    const claimedParticipant = { ...selectedParticipant, isClaimed: true }
    const updatedState: PersistedRoomState = {
      ...claimRoom,
      room: {
        ...claimRoom.room,
        participants: claimRoom.room.participants.map((participant) => (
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

  function handleJoinAsNew(event: FormEvent<HTMLFormElement>): void {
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

    const participant: Participant = {
      id: crypto.randomUUID(),
      roomId: claimRoom.room.id,
      displayName: trimmedName,
      isHost: false,
      isClaimed: true,
    }
    const updatedState: PersistedRoomState = {
      ...claimRoom,
      room: {
        ...claimRoom.room,
        participants: [...claimRoom.room.participants, participant],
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
        <span className="landing-status">
          <span className="landing-status-dot" aria-hidden="true" />
          Local-first · Works offline
        </span>
      </header>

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
                  <span>{recentRoom.memberCount} members</span>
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
              onClick={() => handleResumeRoom(mockRoom.roomCode)}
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
                    <p>Create a room on this device. You can invite others with the room code.</p>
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
                      <label htmlFor="host-name">Your name</label>
                      <input
                        id="host-name"
                        name="hostName"
                        autoComplete="name"
                        value={hostName}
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
                          lookupRoom(code)
                        }}
                        aria-describedby={roomLookupError ? 'room-code-error' : 'room-code-help'}
                      />
                      {roomLookupError && (
                        <span className="landing-field-error" id="room-code-error" role="alert">
                          {roomLookupError}
                        </span>
                      )}
                      {!roomLookupError && (
                        <span className="field-help" id="room-code-help">
                          Rooms on this device appear automatically when the code is complete.
                        </span>
                      )}
                    </div>

                    {claimRoom?.room.status === 'ACTIVE' && (
                      <div className="claim-picker">
                        <fieldset className="claim-member-list">
                          <legend>Who are you?</legend>
                          {claimRoom.room.participants.map((participant) => (
                            <label
                              className={`claim-member${selectedParticipantId === participant.id
                                ? ' is-selected'
                                : ''}${!participant.isClaimed ? ' is-ghost' : ''}`}
                              key={participant.id}
                            >
                              <input
                                type="radio"
                                name="room-member"
                                value={participant.id}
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
                            </label>
                          ))}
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
