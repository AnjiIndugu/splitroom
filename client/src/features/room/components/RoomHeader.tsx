import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, Check, ChevronDown, Copy, ReceiptText } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { Participant, Room } from '@shared/types'

interface RoomHeaderProps {
  room: Room
  offlineMode: boolean
  pendingCount: number
  syncStatusText: string
  onOfflineModeChange: (enabled: boolean) => void
  participants: Participant[]
  onAddGhostMember: (displayName: string) => boolean | Promise<boolean>
  canResetClaims?: boolean
  onResetMemberClaim?: (participantId: string) => boolean | Promise<boolean>
  onOpenSettlements: () => void
}

export default function RoomHeader({
  room,
  offlineMode,
  pendingCount,
  syncStatusText,
  onOfflineModeChange,
  participants,
  onAddGhostMember,
  canResetClaims = false,
  onResetMemberClaim,
  onOpenSettlements,
}: RoomHeaderProps) {
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState('')
  const [membersOpen, setMembersOpen] = useState(false)
  const [newMemberName, setNewMemberName] = useState('')
  const [memberError, setMemberError] = useState('')
  const [resettingMemberId, setResettingMemberId] = useState<string | null>(null)
  const resetCopiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const membersControlRef = useRef<HTMLDivElement>(null)
  const membersButtonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => () => {
    if (resetCopiedTimer.current !== null) {
      clearTimeout(resetCopiedTimer.current)
    }
  }, [])

  useEffect(() => {
    if (!membersOpen) {
      return
    }

    function dismissOutside(event: PointerEvent): void {
      if (event.target instanceof Node && !membersControlRef.current?.contains(event.target)) {
        setMembersOpen(false)
      }
    }

    function dismissOnEscape(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        setMembersOpen(false)
        membersButtonRef.current?.focus()
      }
    }

    document.addEventListener('pointerdown', dismissOutside)
    document.addEventListener('keydown', dismissOnEscape)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside)
      document.removeEventListener('keydown', dismissOnEscape)
    }
  }, [membersOpen])

  async function copyRoomCode(): Promise<void> {
    try {
      await navigator.clipboard.writeText(room.roomCode)
      setCopyError('')
      setCopied(true)
      if (resetCopiedTimer.current !== null) {
        clearTimeout(resetCopiedTimer.current)
      }
      resetCopiedTimer.current = setTimeout(() => setCopied(false), 2000)
    } catch (error) {
      setCopied(false)
      setCopyError(error instanceof Error ? error.message : 'Could not copy the room code.')
    }
  }

  async function addGhostMember(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    const name = newMemberName.trim()
    if (!name) {
      setMemberError('Enter a name to add.')
      return
    }
    if (await onAddGhostMember(name)) {
      setNewMemberName('')
      setMemberError('')
    } else {
      setMemberError('Could not add that member. Check the room message below.')
    }
  }
  async function resetMemberClaim(participant: Participant): Promise<void> {
    if (!onResetMemberClaim || resettingMemberId) {
      return
    }
    setResettingMemberId(participant.id)
    setMemberError('')
    try {
      const ok = await onResetMemberClaim(participant.id)
      if (!ok) {
        setMemberError(`Could not reset ${participant.displayName}. Check the room message below.`)
      }
    } finally {
      setResettingMemberId(null)
    }
  }

  return (
    <header className="room-header">
      <div className="room-header-leading">
        <Link className="room-back-link" to="/" aria-label="Back to trips">
          <ArrowLeft size={17} strokeWidth={1.75} aria-hidden="true" />
        </Link>
        <div className="room-header-title">
          <h1>{room.title}</h1>
          <span className={`room-status-pill${room.status !== 'ACTIVE' ? ' is-locked' : ''}`}>
            {room.status === 'ACTIVE' ? 'Active' : room.status === 'LOCKED' ? 'Locked' : 'Archived'}
          </span>
        </div>
      </div>

      <div className="room-header-middle">
        <div className="room-code-control">
          <button
            className="room-code-button"
            type="button"
            onClick={copyRoomCode}
            aria-label={copied ? 'Room code copied' : `Copy room code ${room.roomCode}`}
          >
            <span>{room.roomCode}</span>
            {copied
              ? <Check size={14} strokeWidth={1.75} aria-hidden="true" />
              : <Copy size={14} strokeWidth={1.75} aria-hidden="true" />}
            <span className="visually-hidden" aria-live="polite">
              {copied ? 'Copied' : ''}
            </span>
          </button>
          {copyError && <span className="room-header-error" role="alert">{copyError}</span>}
        </div>

        <div className="room-members-control" ref={membersControlRef}>
          <button
            className="room-members-button"
            type="button"
            ref={membersButtonRef}
            aria-expanded={membersOpen}
            aria-controls="room-members-popover"
            onClick={() => setMembersOpen((open) => !open)}
          >
            <span className="room-members-count">{participants.length}</span>
            <span>Members</span>
            <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
          {membersOpen && (
            <section className="room-members-popover" id="room-members-popover" aria-label="Room members">
              <h2>Members</h2>
              <ul>
                {participants.map((participant) => (
                  <li key={participant.id}>
                    <span>{participant.displayName}{participant.isHost ? ' · Host' : ''}</span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
                      <span className={participant.isClaimed ? 'member-claimed' : 'member-unclaimed'}>
                        {participant.isClaimed ? 'Claimed' : 'Unclaimed'}
                      </span>
                      {canResetClaims && onResetMemberClaim && !participant.isHost && participant.isClaimed && room.status === 'ACTIVE' && (
                        <button
                          className="btn-ghost"
                          type="button"
                          disabled={resettingMemberId === participant.id}
                          onClick={() => void resetMemberClaim(participant)}
                          aria-label={`Reset claim for ${participant.displayName}`}
                        >
                          {resettingMemberId === participant.id ? 'Resetting…' : 'Reset'}
                        </button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
              {room.status === 'ACTIVE' && (
                <form className="add-ghost-form" onSubmit={addGhostMember}>
                  <label htmlFor="ghost-member-name">Add a friend by name</label>
                  <div>
                    <input
                      id="ghost-member-name"
                      value={newMemberName}
                      onChange={(event) => {
                        setNewMemberName(event.target.value)
                        setMemberError('')
                      }}
                      autoComplete="off"
                    />
                    <button className="btn-secondary" type="submit">
                      <ReceiptText size={14} strokeWidth={1.75} aria-hidden="true" />
                      Add
                    </button>
                  </div>
                  {memberError && <p role="alert">{memberError}</p>}
                </form>
              )}
            </section>
          )}
        </div>
      </div>

      <div className="room-header-actions">
        <button
          className={`sync-status-pill${syncStatusText.startsWith('Offline') || offlineMode ? ' is-offline' : ''}`}
          type="button"
          disabled={room.status !== 'ACTIVE'}
          onClick={() => onOfflineModeChange(!offlineMode)}
          aria-pressed={offlineMode}
          aria-label={offlineMode
            ? `Offline mode enabled. ${pendingCount} pending changes. Click to turn off simulation.`
            : `${syncStatusText}. Click to simulate offline mode.`}
          title="Toggle simulated offline mode"
        >
          <span className="sync-status-dot" aria-hidden="true" />
          {offlineMode ? `Offline · ${pendingCount} pending` : syncStatusText}
        </button>
        <button
          className="btn-primary room-settle-button"
          type="button"
          onClick={onOpenSettlements}
        >
          Settle &amp; Export
        </button>
      </div>
    </header>
  )
}
