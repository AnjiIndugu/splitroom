import type { Expense } from '@shared/types'

const DUPLICATE_WINDOW_MS = 10 * 60 * 1000

interface DuplicateCandidate {
  paidById: string
  description: string
  excludeExpenseId?: string
}

function descriptionWords(value: string): Set<string> {
  return new Set(
    value.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [],
  )
}

export function findPotentialDuplicate(
  amount: number,
  existing: Expense[],
  candidate: DuplicateCandidate,
): Expense | null {
  const now = Date.now()
  const amountInCents = Math.round((amount + Number.EPSILON) * 100)
  const candidateWords = descriptionWords(candidate.description)

  return existing.find((expense) => {
    if (expense.id === candidate.excludeExpenseId
      || expense.type !== 'expense'
      || Math.round((expense.amount + Number.EPSILON) * 100) !== amountInCents) {
      return false
    }

    const createdAt = Date.parse(expense.createdAt)
    const age = now - createdAt
    if (!Number.isFinite(createdAt) || age < 0 || age > DUPLICATE_WINDOW_MS) {
      return false
    }

    const sharesDescriptionWord = [...descriptionWords(expense.description)]
      .some((word) => candidateWords.has(word))
    return expense.paidById === candidate.paidById || sharesDescriptionWord
  }) ?? null
}
