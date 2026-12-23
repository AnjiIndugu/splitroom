const wholeInrFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
})

const paiseInrFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

export function formatINR(amount: number): string {
  return (Number.isInteger(amount) ? wholeInrFormatter : paiseInrFormatter).format(amount)
}

export function formatSignedINR(amount: number): string {
  const sign = amount < 0 ? '-' : '+'
  return `${sign}${formatINR(Math.abs(amount))}`
}
