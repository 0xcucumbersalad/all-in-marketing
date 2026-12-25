import { describe, expect, it } from 'vitest'
import { planSpending, readDelivery } from '../src/worker/ads/meta'
import { formatMoney, metaDigits } from '../src/shared/money'
import { assertCurrency } from '../src/worker/ads/money'
import { DAY, NOW } from './ads-fixtures'

const allowed = (currency: string) => {
  try {
    assertCurrency(currency)
    return true
  } catch {
    return false
  }
}

describe('currencies', () => {
  it('allows only those the app shows in the unit Meta counts in', () => {
    const codes = Intl.supportedValuesOf('currency').filter(allowed)
    expect(codes).toEqual(expect.arrayContaining(['USD', 'EUR', 'BRL', 'JPY', 'KRW']))
    for (const currency of codes) {
      expect([currency, new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits]).toEqual([currency, metaDigits(currency)])
    }
  })

  it('refuses the rest', () => {
    for (const currency of ['TWD', 'HUF', 'COP', 'IDR', 'CRC', 'BHD', 'JOD', 'PKR', 'RSD', 'XXX']) expect([currency, allowed(currency)]).toEqual([currency, false])
  })

  it('writes amounts the way they are charged', () => {
    expect(formatMoney(1250, 'USD')).toBe('$12.50')
    expect(formatMoney(1250, 'JPY')).toBe('¥1,250')
  })
})

describe('planSpending', () => {
  const run = (days: number, dailyBudget = 5000, startAt = NOW + DAY) => ({ dailyBudget, startAt, endAt: startAt + days * DAY })

  it('always limits the ad to the total that is confirmed', () => {
    expect(planSpending(run(3), 10_000, NOW)).toEqual({ kind: 'daily', daily: 5000, cap: 15_000 })
    expect(planSpending(run(3, 3000), 10_000, NOW)).toEqual({ kind: 'lifetime', total: 9000 })
    expect(planSpending(run(2.5), 10_000, NOW)).toEqual({ kind: 'daily', daily: 5000, cap: 15_000 })
  })

  it('does not use a daily budget for a run of 24 hours or less, or when the smallest cap is unknown', () => {
    expect(planSpending(run(1, 50_000), 10_000, NOW)).toEqual({ kind: 'lifetime', total: 50_000 })
    expect(planSpending(run(1.01, 50_000, NOW - DAY / 24), 10_000, NOW)).toEqual({ kind: 'lifetime', total: 100_000 })
    expect(planSpending(run(30), 0, NOW)).toEqual({ kind: 'lifetime', total: 150_000 })
  })
})

it('does not guess when Meta leaves out a status', () => {
  expect(() => readDelivery({ status: 'ACTIVE', effective_status: 'ACTIVE' })).toThrow()
})
