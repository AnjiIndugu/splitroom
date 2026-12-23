import { describe, expect, it } from 'vitest'
import { formatINR, formatSignedINR } from './currency'

describe('Indian currency formatting', () => {
  it('formats rupees with Indian grouping and optional paise', () => {
    expect(formatINR(25150)).toBe('₹25,150')
    expect(formatINR(450.5)).toBe('₹450.50')
  })

  it('formats signed balances with a sign before the currency symbol', () => {
    expect(formatSignedINR(1200)).toBe('+₹1,200')
    expect(formatSignedINR(-450)).toBe('-₹450')
  })
})
