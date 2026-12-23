export {}

declare global {
  namespace Express {
    interface Request {
      hostAuth?: {
        hostId: string
        email: string
        name: string
      }
      roomAuth?: {
        role: 'host' | 'guest'
        roomId: string
        participantId: string
        displayName: string
        claimVersion: number
      }
    }
  }
}
