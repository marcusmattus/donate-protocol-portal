/**
 * Conditional pledges — "give more if the trade clears the bar".
 *
 * ## What this is, and what it deliberately is not
 *
 * The mechanic: before or after a trade, the trader sets a profit threshold and
 * two rates. Clear the bar and the larger rate applies; miss it and the smaller
 * one does. It is how a trader says "if this one really works, the charity gets
 * a bigger share of it" without committing to that share on every trade.
 *
 * This is **not** a wager in the regulated sense, and the difference is worth
 * stating in the code rather than only in a product doc, because it is what
 * keeps the feature on the right side of a line:
 *
 *   - There is no pool. A trader's pledge is computed from their own trade's
 *     own profit. Nobody stakes against anybody.
 *   - There is no chance mechanism and no draw. The outcome is the market
 *     outcome of a position the trader already holds.
 *   - There is no prize. Clearing the bar does not pay the trader anything; it
 *     pays the *charity* more. The trader's upside is strictly lower when the
 *     condition triggers.
 *
 * That last property is the structural one. A mechanic where winning makes you
 * give away more, and never pays you for the condition itself, is a conditional
 * transfer on a position — not a bet. Pooling across users, allocating by
 * chance, or paying the trader for clearing the bar would each change that, and
 * none of them are implemented here. `POOLED_STAKING_IMPLEMENTED` is exported
 * as `false` so a surface can state it rather than imply it.
 *
 * ## Expected profit cannot fund anything
 *
 * `proposeSplits` runs on an *expected* figure to populate the prompt, and
 * `resolveConditional` runs on a *realized* one to compute the actual pledge.
 * The distinction is load-bearing: a pledge funded from expected profit would be
 * a pledge of money that does not exist, and the pool only accepts
 * `realized_profit` or `yield`. `basis` is therefore required rather than
 * defaulted, so no caller can drift between the two by omission.
 */

import type { PledgeViolation } from "@/lib/donations/pledge-pool"

/** Pooled, player-versus-player staking is not built. Surfaces may say so. */
export const POOLED_STAKING_IMPLEMENTED = false

/** The rates the prompt offers by default — "5, 10, or 25 percent?". */
export const SPLIT_CHOICES_PCT: readonly number[] = [5, 10, 25]

export type ProfitBasis = "expected" | "realized"

export interface ConditionalTerms {
  /** Applied when the trade does not clear the bar. */
  baseRatePct: number
  /** Applied when it does. Never lower than `baseRatePct`. */
  upliftRatePct: number
  /** Profit the trade must clear for the uplift to apply. */
  thresholdUsd: number
}

/** The slice of policy this module needs. */
export interface ConditionalPolicy {
  /** A public pledge: no rate may fall below this. */
  pledgedMinRatePct: number
  /** Ceiling on everything donated in one UTC day, for the cap note. */
  maxDailyDonationUsd: number
  /** Already donated today, so the prompt can warn before it is hit. */
  donatedTodayUsd: number
}

export interface SplitChoice {
  ratePct: number
  /** What the charity would be pledged at this rate. */
  pledgeUsd: number
  /** What the trader keeps. */
  keptUsd: number
  /** True when the pledge floor forced this choice upward. */
  raisedToPledgeFloor: boolean
  /** True when this choice would breach the remaining daily cap. */
  exceedsDailyCap: boolean
}

export interface SplitProposal {
  basis: ProfitBasis
  profitUsd: number
  choices: SplitChoice[]
  /** Set when there is nothing to split. */
  note: string | null
}

/**
 * Build the choices the agent puts to the trader.
 *
 * A loss produces no choices and a plain note rather than zero-valued rows: an
 * empty prompt asking how much of nothing to give away reads as a bug, and a
 * trader who just lost money should not be asked to pick a percentage of it.
 */
export function proposeSplits(
  profitUsd: number,
  policy: ConditionalPolicy,
  basis: ProfitBasis,
  rates: readonly number[] = SPLIT_CHOICES_PCT
): SplitProposal {
  if (!(profitUsd > 0)) {
    return {
      basis,
      profitUsd: round2(profitUsd),
      choices: [],
      note:
        profitUsd < 0
          ? "This trade is down. There is no profit to split, and a loss is never donated."
          : "This trade is flat. There is nothing to split yet.",
    }
  }

  const floor = clampRate(policy.pledgedMinRatePct)
  const remainingCap = Math.max(policy.maxDailyDonationUsd - policy.donatedTodayUsd, 0)

  const seen = new Set<number>()
  const choices: SplitChoice[] = []

  for (const raw of rates) {
    const raised = clampRate(raw) < floor
    const ratePct = Math.max(clampRate(raw), floor)
    if (seen.has(ratePct)) continue
    seen.add(ratePct)

    const pledgeUsd = round2((profitUsd * ratePct) / 100)
    choices.push({
      ratePct,
      pledgeUsd,
      keptUsd: round2(profitUsd - pledgeUsd),
      raisedToPledgeFloor: raised,
      exceedsDailyCap: pledgeUsd > remainingCap,
    })
  }

  choices.sort((a, b) => a.ratePct - b.ratePct)

  return {
    basis,
    profitUsd: round2(profitUsd),
    choices,
    note:
      basis === "expected"
        ? "Based on expected profit. Nothing is pledged until the trade closes and the profit is real."
        : null,
  }
}

export interface ConditionalResolution {
  /** Whether the trade cleared the bar. */
  cleared: boolean
  /** The rate that actually applies. */
  appliedRatePct: number
  profitUsd: number
  thresholdUsd: number
  /** Profit above (positive) or below (negative) the bar. */
  marginUsd: number
  /** What the charity is pledged. */
  pledgeUsd: number
  /** What the trader keeps. */
  keptUsd: number
  violations: PledgeViolation[]
}

/**
 * Resolve the terms against a trade's realized profit.
 *
 * Refuses an `expected` basis outright: resolving on a figure that has not
 * happened would mint a pledge against money that may never arrive.
 */
export function resolveConditional(
  terms: ConditionalTerms,
  profitUsd: number,
  policy: ConditionalPolicy,
  basis: ProfitBasis
): ConditionalResolution {
  const violations: PledgeViolation[] = []
  const floor = clampRate(policy.pledgedMinRatePct)

  if (basis !== "realized") {
    violations.push({
      code: "pledge_requires_realized_profit",
      detail:
        "A pledge is funded from realized profit. Expected profit can populate the prompt but cannot fund a pledge.",
      origin: "invariant",
      severity: "block",
    })
  }

  let base = Math.max(clampRate(terms.baseRatePct), floor)
  let uplift = Math.max(clampRate(terms.upliftRatePct), floor)

  if (clampRate(terms.baseRatePct) < floor || clampRate(terms.upliftRatePct) < floor) {
    violations.push({
      code: "raised_to_pledged_minimum",
      detail: `Your public pledge is ${floor}%, so a lower rate was raised to it.`,
      origin: "policy",
      severity: "note",
    })
  }

  // An uplift below the base would mean clearing the bar gives the charity
  // less, which inverts the whole point of the mechanic.
  if (uplift < base) {
    violations.push({
      code: "uplift_below_base",
      detail: `The uplift rate (${uplift}%) was below the base rate (${base}%), which would mean a better trade gives less. Levelled to the base rate.`,
      origin: "policy",
      severity: "note",
    })
    uplift = base
  }

  const threshold = Math.max(terms.thresholdUsd, 0)
  const positiveProfit = Math.max(profitUsd, 0)
  const cleared = positiveProfit > 0 && positiveProfit >= threshold
  const appliedRatePct = cleared ? uplift : base

  const blocked = violations.some((v) => v.severity === "block")
  const pledgeUsd = blocked || positiveProfit === 0 ? 0 : round2((positiveProfit * appliedRatePct) / 100)

  if (profitUsd <= 0) {
    violations.push({
      code: "no_profit_to_pledge",
      detail: "The trade produced no profit, so nothing is pledged. A loss is never donated.",
      origin: "invariant",
      severity: "note",
    })
  }

  return {
    cleared,
    appliedRatePct,
    profitUsd: round2(profitUsd),
    thresholdUsd: round2(threshold),
    marginUsd: round2(positiveProfit - threshold),
    pledgeUsd,
    keptUsd: round2(Math.max(positiveProfit - pledgeUsd, 0)),
    violations,
  }
}

function clampRate(v: number): number {
  if (!Number.isFinite(v)) return 0
  return Math.min(Math.max(Math.round(v), 0), 100)
}

function round2(v: number): number {
  return Math.round(v * 100) / 100
}
