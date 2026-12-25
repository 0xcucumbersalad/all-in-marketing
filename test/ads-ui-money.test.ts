import { describe, expect, it } from 'vitest'
import { amountText, currencyDigits, parseAmount } from '@/components/ads/money'
import { formatMoney } from '../src/shared/money'

const minor = (text: string, currency = 'USD') => parseAmount(text, currency).minor
const error = (text: string, currency = 'USD') => parseAmount(text, currency).error

describe('reading a typed budget', () => {
  it.each([
    ['12', 1200],
    ['12.50', 1250],
    ['12.5', 1250],
    ['.50', 50],
    ['12.', 1200],
    [' 12 ', 1200],
    ['1,200', 120_000],
    ['1,200.50', 120_050],
    ['1,00,000', 10_000_000],
    ['1 200', 120_000],
    ['1\u00a0200.50', 120_050],
    ['1’200', 120_000],
    ['$12', 1200],
    ['12 usd', 1200],
    ['12,50', 1250],
    ['1.200,50', 120_050],
    ['19.99', 1999],
  ])('%s is %i cents', (text, cents) => expect(minor(text)).toBe(cents))

  it.each([
    ['1200', 1200],
    ['1,200', 1200],
    ['¥1,200', 1200],
    ['￥1200', 1200],
    ['１２００', 1200],
  ])('%s is %i yen', (text, yen) => expect(minor(text, 'JPY')).toBe(yen))

  it('refuses decimals in a currency without them', () => {
    expect(error('1200.50', 'JPY')).toMatch(/whole numbers/)
    expect(error('12,5', 'JPY')).toMatch(/whole numbers/)
  })

  it('refuses what can be read two ways instead of guessing', () => {
    expect(error('1.200')).toBe('“1.200” can be read two ways. Write 1200, or use two decimals.')
    expect(error('12.505')).toMatch(/two ways/)
    expect(error('1.200', 'JPY')).toBe('Write 1200 without the point.')
  })

  it.each(['', '  ', '$'])('asks for an amount when there is none: "%s"', (text) => expect(error(text)).toBe('Enter a daily budget.'))
  it.each(['abc', '12k', '-5', '1 2', '1,2,3', '1,200,50', '€12', '1e3'])('refuses %s', (text) => expect(error(text)).toMatch(/Enter an amount/))
  it('refuses zero and more than the API takes', () => {
    expect(error('0')).toMatch(/above zero/)
    expect(error('0.00')).toMatch(/above zero/)
    expect(minor('1,000,000')).toBe(100_000_000)
    expect(error('1,000,000.01')).toBe('The most you can set is $1,000,000.00 a day.')
  })
})

describe('the smallest unit is Meta’s', () => {
  // Intl gives Taiwan dollars two decimals and dinars three; Meta counts them in units of 1 and 1/100.
  it('counts whole units where Meta does', () => {
    for (const currency of ['CLP', 'COP', 'CRC', 'HUF', 'ISK', 'IDR', 'JPY', 'KRW', 'PYG', 'TWD', 'VND']) {
      expect(currencyDigits(currency)).toBe(0)
      expect(minor('1200', currency)).toBe(1200)
    }
  })
  it.each([
    ['BHD', 2],
    ['COP', 0],
    ['CRC', 0],
    ['HUF', 0],
    ['IDR', 0],
    ['JOD', 2],
    ['PKR', 2],
    ['RSD', 2],
    ['TWD', 0],
  ])('%s has %i decimals, whatever Intl says', (currency, digits) => {
    expect(currencyDigits(currency)).toBe(digits)
    expect(formatMoney(1200, currency)).toContain(digits === 0 ? '1,200' : '12.00')
  })
  it('counts hundredths everywhere else', () => {
    expect(minor('12.50', 'BHD')).toBe(1250)
    expect(minor('12', 'PKR')).toBe(1200)
    expect(minor('12', 'EUR')).toBe(1200)
  })
})

describe('showing money', () => {
  it.each([
    [8400, 'USD', '$84.00'],
    [8400, 'JPY', '¥8,400'],
    [1200, 'TWD', 'NT$1,200'],
    [120_050, 'EUR', '€1,200.50'],
    [1250, 'BHD', 'BHD\u00a012.50'],
    [120_000, 'PKR', 'PKR\u00a01,200.00'],
  ])('%i %s is %s', (amount, currency, text) => expect(formatMoney(amount, currency)).toBe(text))

  it('fills a field with text that reads back as the same amount', () => {
    for (const [amount, currency] of [[1999, 'USD'], [1200, 'JPY'], [5, 'EUR'], [100_000_000, 'GBP']] as const) {
      expect(minor(amountText(amount, currency), currency)).toBe(amount)
    }
  })
})
