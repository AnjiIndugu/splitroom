import type { ExpenseSplit, Participant } from '@shared/types'

export function splitAmountEvenly(
  amount: number,
  participants: Participant[],
): ExpenseSplit[] {
  if (participants.length === 0) {
    return []
  }

  const totalCents = Math.round((amount + Number.EPSILON) * 100)
  const roundedShareCents = Math.round(totalCents / participants.length)
  const roundingAdjustment = totalCents - roundedShareCents * participants.length

  return participants.map((participant, index) => ({
    participantId: participant.id,
    owedAmount: (roundedShareCents + (index === 0 ? roundingAdjustment : 0)) / 100,
  }))
}
