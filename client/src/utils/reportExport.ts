import { jsPDF } from 'jspdf'
import autoTable from 'jspdf-autotable'
import type { UserOptions } from 'jspdf-autotable'
import type { Expense, PersistedRoomState } from '@shared/types'
import { formatINR, formatSignedINR } from './currency'
import {
  calculateMemberBalances,
  calculateMinSettlements,
} from './settlement'

declare module 'jspdf' {
  interface jsPDF {
    lastAutoTable?: {
      finalY: number
    }
  }
}

const PAGE_MARGIN = 14
const TABLE_LINE: [number, number, number] = [229, 231, 235]
const TABLE_INK: [number, number, number] = [17, 24, 39]

function pdfText(value: string): string {
  const normalized = value
    .replace(/₹/gu, 'Rs. ')
    .replace(/[–—]/gu, '-')

  return [...normalized].map((character) => {
    const codePoint = character.codePointAt(0) ?? 0
    if (codePoint >= 0x20 && codePoint <= 0x7e) {
      return character
    }
    return `[U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}]`
  }).join('')
}

function pdfCurrency(amount: number): string {
  return pdfText(formatINR(amount))
}

function dateForPdf(value: string): Date {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) {
    throw new Error(`Cannot export invalid expense date: ${value}`)
  }
  return date
}

function formatDate(date: Date): string {
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: '2-digit',
    year: 'numeric',
  })
}

function formatTime(date: Date): string {
  return date.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  })
}

function groupByLocalDay(expenses: Expense[]): Array<[string, Expense[]]> {
  const groups = new Map<string, Expense[]>()
  const orderedExpenses = [...expenses].sort(
    (left, right) => dateForPdf(left.createdAt).getTime() - dateForPdf(right.createdAt).getTime(),
  )

  for (const expense of orderedExpenses) {
    const date = dateForPdf(expense.createdAt)
    const dayKey = [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0'),
    ].join('-')
    const dayExpenses = groups.get(dayKey) ?? []
    dayExpenses.push(expense)
    groups.set(dayKey, dayExpenses)
  }

  return [...groups.entries()]
}

function participantName(participantId: string, state: PersistedRoomState): string {
  return state.room.participants.find((participant) => participant.id === participantId)
    ?.displayName ?? 'Unknown participant'
}

function tableEndY(doc: jsPDF, fallbackY: number): number {
  const finalY = doc.lastAutoTable?.finalY
  if (typeof finalY !== 'number') {
    throw new Error('PDF table generation did not return its final position')
  }
  return Math.max(finalY, fallbackY)
}

function addSectionTitle(doc: jsPDF, title: string, y: number): number {
  const pageHeight = doc.internal.pageSize.getHeight()
  if (y + 12 > pageHeight - PAGE_MARGIN) {
    doc.addPage()
    y = PAGE_MARGIN
  }
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(11)
  doc.setTextColor(...TABLE_INK)
  doc.text(pdfText(title), PAGE_MARGIN, y + 4)
  return y + 8
}

function setTableStyles(
  startY: number,
): Pick<UserOptions, 'startY' | 'margin' | 'theme' | 'styles' | 'headStyles' | 'bodyStyles'> {
  return {
    startY,
    margin: {
      left: PAGE_MARGIN,
      right: PAGE_MARGIN,
      top: PAGE_MARGIN,
      bottom: PAGE_MARGIN,
    },
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 8,
      cellPadding: 2.2,
      lineColor: TABLE_LINE,
      lineWidth: 0.15,
    },
    headStyles: {
      fillColor: [243, 244, 246],
      textColor: TABLE_INK,
      fontStyle: 'bold',
    },
    bodyStyles: {
      textColor: TABLE_INK,
    },
  }
}

function groupSpend(expenses: Expense[]): number {
  return expenses.reduce(
    (total, expense) => total + (expense.type === 'expense' ? expense.amount : 0),
    0,
  )
}

export function generateTripPdf(state: PersistedRoomState): {
  doc: jsPDF
  blob: Blob
  filename: string
} {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const spend = groupSpend(state.expenses)
  const averagePerPerson = state.room.participants.length > 0
    ? spend / state.room.participants.length
    : 0
  const orderedExpenses = [...state.expenses].sort(
    (left, right) => dateForPdf(left.createdAt).getTime() - dateForPdf(right.createdAt).getTime(),
  )
  const dateRange = orderedExpenses.length > 0
    ? `${formatDate(dateForPdf(orderedExpenses[0].createdAt))} - ${
      formatDate(dateForPdf(orderedExpenses[orderedExpenses.length - 1].createdAt))
    }`
    : 'No expenses recorded'
  const pageWidth = doc.internal.pageSize.getWidth()
  const textWidth = pageWidth - PAGE_MARGIN * 2
  let y = PAGE_MARGIN

  doc.setProperties({
    title: `${state.room.title} - SplitRoom Trip Report`,
    subject: `Expense report for room ${state.room.roomCode}`,
    creator: 'SplitRoom',
  })
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(18)
  doc.setTextColor(...TABLE_INK)
  const tripTitleLines = doc.splitTextToSize(pdfText(state.room.title), textWidth)
  doc.text(tripTitleLines, PAGE_MARGIN, y + 6)
  y += tripTitleLines.length * 7 + 7

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  doc.setTextColor(75, 85, 99)
  doc.text(
    `Room Code: ${pdfText(state.room.roomCode)}    Status: ${state.room.status}`,
    PAGE_MARGIN,
    y,
  )
  y += 5
  doc.text(`Date Range: ${dateRange}`, PAGE_MARGIN, y)
  y += 5
  doc.setFont('helvetica', 'bold')
  doc.setTextColor(...TABLE_INK)
  doc.text(
    `Total Group Spend: ${pdfCurrency(spend)}    Per-Person Average: ${pdfCurrency(averagePerPerson)}`,
    PAGE_MARGIN,
    y,
  )
  y += 5
  doc.setDrawColor(...TABLE_LINE)
  doc.line(PAGE_MARGIN, y, pageWidth - PAGE_MARGIN, y)
  y += 6

  y = addSectionTitle(doc, 'Final Settlements', y)
  const settlements = calculateMinSettlements(state.expenses, state.room.participants)
  const settlementRows = settlements.length > 0
    ? settlements.map((transfer) => [
      pdfText(participantName(transfer.fromParticipantId, state)),
      pdfText(participantName(transfer.toParticipantId, state)),
      pdfCurrency(transfer.amount),
      'Pending',
    ])
    : [['No transfers required', '-', '-', 'Settled up']]
  autoTable(doc, {
    ...setTableStyles(y),
    head: [['From', 'To', 'Amount', 'Status']],
    body: settlementRows,
    columnStyles: {
      2: { halign: 'right' },
    },
  })
  y = tableEndY(doc, y) + 7

  y = addSectionTitle(doc, 'Member Breakdown', y)
  const memberRows = calculateMemberBalances(
    state.expenses,
    state.room.participants,
  ).map((balance) => [
    pdfText(participantName(balance.participantId, state)),
    pdfCurrency(balance.totalPaid),
    pdfCurrency(balance.fairShare),
    pdfText(formatSignedINR(balance.netBalance)),
  ])
  autoTable(doc, {
    ...setTableStyles(y),
    head: [['Member', 'Total Paid', 'Fair Share', 'Net Balance']],
    body: memberRows.length > 0 ? memberRows : [['No members', '-', '-', '-']],
    columnStyles: {
      1: { halign: 'right' },
      2: { halign: 'right' },
      3: { halign: 'right' },
    },
  })
  y = tableEndY(doc, y) + 7

  y = addSectionTitle(doc, 'Day-Wise Ledger', y)
  const dayGroups = groupByLocalDay(state.expenses)
  for (const [dayIndex, [dayKey, expenses]] of dayGroups.entries()) {
    const [year, month, day] = dayKey.split('-').map(Number)
    const dayDate = new Date(year, month - 1, day)
    const dayTitle = `Day ${dayIndex + 1} - ${formatDate(dayDate)}`
    const pageHeight = doc.internal.pageSize.getHeight()
    if (y + 10 > pageHeight - PAGE_MARGIN) {
      doc.addPage()
      y = PAGE_MARGIN
    }
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9)
    doc.setTextColor(...TABLE_INK)
    doc.text(pdfText(dayTitle), PAGE_MARGIN, y + 3)
    y += 6

    const daySpend = groupSpend(expenses)
    const bodyRows = expenses.map((expense) => {
      const date = dateForPdf(expense.createdAt)
      const description = expense.type === 'transfer'
        ? `Cash transfer - ${expense.description}`
        : expense.description
      const splitDetails = expense.splits.map((split) => (
        `${participantName(split.participantId, state)}: ${pdfCurrency(split.owedAmount)}`
      )).join('; ')
      return [
        formatTime(date),
        pdfText(description),
        pdfText(participantName(expense.paidById, state)),
        pdfText(splitDetails || 'No split details'),
        pdfCurrency(expense.amount),
      ]
    })
    bodyRows.push(['', '', '', 'Day Subtotal', pdfCurrency(daySpend)])
    const subtotalIndex = bodyRows.length - 1
    autoTable(doc, {
      ...setTableStyles(y),
      head: [['Time', 'Description', 'Paid By', 'Split Details', 'Amount']],
      body: bodyRows,
      columnStyles: {
        0: { cellWidth: 17 },
        1: { cellWidth: 42 },
        2: { cellWidth: 27 },
        3: { cellWidth: 'auto' },
        4: { halign: 'right', cellWidth: 24 },
      },
      didParseCell: (data) => {
        if (data.section === 'body' && data.row.index === subtotalIndex) {
          data.cell.styles.fontStyle = 'bold'
          data.cell.styles.fillColor = [243, 244, 246]
        }
      },
    })
    y = tableEndY(doc, y) + 7
  }

  const pageCount = doc.getNumberOfPages()
  for (let page = 1; page <= pageCount; page += 1) {
    doc.setPage(page)
    const pageHeight = doc.internal.pageSize.getHeight()
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7)
    doc.setTextColor(107, 114, 128)
    doc.text(
      `SplitRoom Trip Report | Page ${page} of ${pageCount}`,
      PAGE_MARGIN,
      pageHeight - 7,
    )
  }

  const roomCodeForFilename = state.room.roomCode.replace(/[^A-Za-z0-9_-]/g, '') || 'Room'
  const filename = `SplitRoom-${roomCodeForFilename}-Report.pdf`
  return {
    doc,
    blob: doc.output('blob'),
    filename,
  }
}

export function downloadTripPdf(state: PersistedRoomState): void {
  const { doc, filename } = generateTripPdf(state)
  doc.save(filename)
}

function whatsappSummary(state: PersistedRoomState): string {
  const spend = groupSpend(state.expenses)
  const settlements = calculateMinSettlements(state.expenses, state.room.participants)
  const settlementLines = settlements.length > 0
    ? settlements.map((transfer) => (
      `- ${participantName(transfer.fromParticipantId, state)} -> ${
        participantName(transfer.toParticipantId, state)
      }: ${formatINR(transfer.amount)}`
    ))
    : ['- No transfers required']

  return [
    state.room.title,
    `Total group spend: ${formatINR(spend)}`,
    'Final settlements:',
    ...settlementLines,
    `Room code: ${state.room.roomCode}`,
  ].join('\n')
}

export async function shareTripToWhatsApp(
  state: PersistedRoomState,
): Promise<'shared_file' | 'opened_whatsapp' | 'cancelled'> {
  const { blob, filename } = generateTripPdf(state)
  const file = new File([blob], filename, { type: 'application/pdf' })
  const shareData: ShareData = {
    files: [file],
    title: `${state.room.title} - SplitRoom Report`,
  }

  if (navigator.canShare?.({ files: [file] }) && navigator.share) {
    try {
      await navigator.share(shareData)
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        return 'cancelled'
      }
      throw error
    }
    return 'shared_file'
  }

  const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(whatsappSummary(state))}`
  const whatsappWindow = window.open(whatsappUrl, '_blank')
  if (!whatsappWindow) {
    throw new Error('WhatsApp could not be opened. Allow pop-ups and try sharing again.')
  }
  whatsappWindow.opener = null
  return 'opened_whatsapp'
}
