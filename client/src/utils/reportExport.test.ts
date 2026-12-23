import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockRoomState } from '../data/mockRoom'
import { generateTripPdf, shareTripToWhatsApp } from './reportExport'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('shareTripToWhatsApp', () => {
  it('treats native share cancellation as a silent result', async () => {
    const share = vi.fn().mockRejectedValue(new DOMException('Cancelled', 'AbortError'))
    vi.stubGlobal('navigator', {
      canShare: vi.fn(() => true),
      share,
    })

    await expect(shareTripToWhatsApp(createMockRoomState())).resolves.toBe('cancelled')
    expect(share).toHaveBeenCalledOnce()
  })

  it('continues to surface non-cancellation share failures', async () => {
    const share = vi.fn().mockRejectedValue(new Error('Share unavailable'))
    vi.stubGlobal('navigator', {
      canShare: vi.fn(() => true),
      share,
    })

    await expect(shareTripToWhatsApp(createMockRoomState()))
      .rejects.toThrow('Share unavailable')
  })
})

describe('generateTripPdf', () => {
  it('uses readable code-point fallbacks for glyphs Helvetica cannot render', () => {
    const state = createMockRoomState()
    state.room.participants[0].displayName = 'नमस्ते'

    const pdfText = generateTripPdf(state).doc.output()

    expect(pdfText).toContain('[U+0928]')
    expect(pdfText).toContain('Rs.')
    expect(pdfText).not.toContain('नमस्ते')
  })
})
