/**
 * Donation ledger.
 *
 * Records what was actually routed through each rail, and answers the one
 * question the rulebook needs before every donation: how much has already gone
 * out today. The daily cap is checked against this, so if this module
 * under-reports, the cap is not a cap.
 *
 * In-process, like the policy store. The trade-off here is sharper than it is
 * for policy — losing the ledger resets the day's running total, which means a
 * restart hands back a full daily allowance. That is a real weakening, so it is
 * stated rather than buried: `storageNote()` says it, and the API surface
 * repeats it. A production deployment wants this in the same Postgres the
 * exchange connections live in.
 *
 * Days are bucketed in **UTC**, deliberately. A local-timezone day would make
 * the cap depend on where the server happens to run, and a user travelling
 * across a date line would get two allowances or none.
 */

import type { RailId } from "@/lib/donations/rails"
import type { DonationSource } from "@/lib/rules/trading-donation"

export interface DonationRecord {
  id: string
  userId: string
  railId: RailId
  charityId: string
  /** Amount leaving the donor, before rail fees. */
  grossUsd: number
  /** Amount the charity receives. */
  netUsd: number
  feeUsd: number
  source: DonationSource
  /** Set when the amount was below the dust floor and is accruing instead. */
  deferred: boolean
  correlationId: string
  /** Simulated signature — nothing settles on a real chain in this build. */
  reference: string
  at: number
}

const RECORDS: DonationRecord[] = []

/** UTC day key, e.g. "2026-12-10". */
export function utcDayKey(at: number): string {
  return new Date(at).toISOString().slice(0, 10)
}

export function record(
  entry: Omit<DonationRecord, "id" | "at"> & { at?: number }
): DonationRecord {
  const at = entry.at ?? Date.now()
  const row: DonationRecord = {
    ...entry,
    at,
    id: `don_${at.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
  }
  RECORDS.push(row)
  return row
}

/**
 * Total actually transferred today, for the daily cap.
 *
 * Deferred rows are excluded: they accrued and nothing moved, so counting them
 * would spend a cap allowance on a donation the charity never received.
 */
export function donatedTodayUsd(userId: string, now = Date.now()): number {
  const today = utcDayKey(now)
  const total = RECORDS.filter(
    (r) => r.userId === userId && !r.deferred && utcDayKey(r.at) === today
  ).reduce((sum, r) => sum + r.grossUsd, 0)
  return Math.round(total * 100) / 100
}

/** Amount sitting below the dust floor, waiting to clear it. */
export function deferredBalanceUsd(userId: string): number {
  const total = RECORDS.filter((r) => r.userId === userId && r.deferred).reduce(
    (sum, r) => sum + r.grossUsd,
    0
  )
  return Math.round(total * 100) / 100
}

export function list(userId: string, limit = 50): DonationRecord[] {
  return RECORDS.filter((r) => r.userId === userId)
    .slice(-limit)
    .reverse()
}

export interface RailTotal {
  railId: RailId
  count: number
  grossUsd: number
  netUsd: number
  feeUsd: number
}

/** Per-rail totals, so a surface can show which rail is doing the work. */
export function totalsByRail(userId: string): RailTotal[] {
  const map = new Map<RailId, RailTotal>()
  for (const r of RECORDS) {
    if (r.userId !== userId || r.deferred) continue
    const row = map.get(r.railId) ?? { railId: r.railId, count: 0, grossUsd: 0, netUsd: 0, feeUsd: 0 }
    row.count += 1
    row.grossUsd += r.grossUsd
    row.netUsd += r.netUsd
    row.feeUsd += r.feeUsd
    map.set(r.railId, row)
  }
  return Array.from(map.values())
    .map((r) => ({
      ...r,
      grossUsd: Math.round(r.grossUsd * 100) / 100,
      netUsd: Math.round(r.netUsd * 100) / 100,
      feeUsd: Math.round(r.feeUsd * 100) / 100,
    }))
    .sort((a, b) => b.netUsd - a.netUsd)
}

export function storageNote(): string {
  return "The donation ledger is held in process memory. A restart clears the day's running total, which hands back a full daily cap allowance — move this to Postgres before the cap is relied on."
}

/** Test seam. */
export function resetLedger(): void {
  RECORDS.length = 0
}
