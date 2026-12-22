#!/usr/bin/env node --experimental-strip-types

/**
 * Unit suite for the pledge pool and conditional pledges.
 *
 * The assertions that matter here are the negatives. A pool that lets a bag
 * compound is only safe because of what it refuses, so most of this file is
 * proof that the refusals hold — including under a hand-built policy that is as
 * permissive as the bounds allow.
 *
 * It also encodes the structural argument that the conditional mechanic is not
 * a wager: clearing the bar must always give the charity MORE and the trader
 * LESS. If that assertion ever fails, the mechanic has become something that
 * pays the trader for an outcome, which is a different thing legally and should
 * not ship quietly.
 *
 * Usage: node --experimental-strip-types --import ./scripts/node-alias-hook.mjs pledge-pool-test.ts
 */

import {
  fundPledge,
  evaluateRestake,
  openRestake,
  settleRestake,
  lockPledge,
  settlePledge,
  pledgeTotals,
  countsAsDonated,
  DEFAULT_RESTAKE_POLICY,
  RESTAKE_POLICY_BOUNDS,
  PLEDGE_STATE_LABEL,
  type Pledge,
  type RestakePolicy,
} from "@/lib/donations/pledge-pool"
import {
  proposeSplits,
  resolveConditional,
  POOLED_STAKING_IMPLEMENTED,
  SPLIT_CHOICES_PCT,
  type ConditionalPolicy,
} from "@/lib/donations/conditional-pledge"
import { DEFAULT_POLICY, normalizePolicy, INVARIANTS } from "@/lib/rules/trading-donation"

let passed = 0
let failed = 0

function check(name: string, ok: boolean, detail = ""): void {
  if (ok) {
    passed++
    console.log(`  ✓ ${name}`)
  } else {
    failed++
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`)
  }
}

const NOW = 1_765_000_000_000

function basePledge(over: Partial<Pledge> = {}): Pledge {
  const { pledge } = fundPledge({
    id: "plg_test",
    userId: "did:privy:tester",
    charityId: "solar-future",
    amountUsd: 1_000,
    source: "realized_profit",
    originTradeId: "trade_1",
    correlationId: "corr_1",
    now: NOW,
  })
  if (!pledge) throw new Error("base pledge should fund")
  return { ...pledge, ...over }
}

/** As permissive as the bounds allow — the hardest case for every refusal. */
const PERMISSIVE: RestakePolicy = {
  allowPledgeRestake: true,
  maxRestakeCount: RESTAKE_POLICY_BOUNDS.maxRestakeCount.max,
  maxPledgeAtRiskPct: RESTAKE_POLICY_BOUNDS.maxPledgeAtRiskPct.max,
}

const CONDITIONAL_POLICY: ConditionalPolicy = {
  pledgedMinRatePct: 10,
  maxDailyDonationUsd: 2_500,
  donatedTodayUsd: 0,
}

console.log("🪙  Pledge Pool & Conditional Pledge Suite\n")

// ── Funding ──────────────────────────────────────────────────────────
console.log("— what may fund a bag —")
{
  const ok = fundPledge({
    id: "p1",
    userId: "u",
    charityId: "c",
    amountUsd: 500,
    source: "realized_profit",
    originTradeId: "t",
    correlationId: "x",
    now: NOW,
  })
  check("realized profit funds a pledge", ok.pledge !== null)
  check("a new bag starts pledged", ok.pledge?.state === "pledged")
  check("a new bag has nothing riding", ok.pledge?.atRiskUsd === 0)
  check("the original amount is kept for legibility", ok.pledge?.originalAmountUsd === 500)

  const yieldOk = fundPledge({
    id: "p2",
    userId: "u",
    charityId: "c",
    amountUsd: 500,
    source: "yield",
    originTradeId: "t",
    correlationId: "x",
    now: NOW,
  })
  check("yield funds a pledge", yieldOk.pledge !== null)

  // Cast through the type, the way a request body would arrive.
  const principal = fundPledge({
    id: "p3",
    userId: "u",
    charityId: "c",
    amountUsd: 500,
    source: "managed_principal" as never,
    originTradeId: "t",
    correlationId: "x",
    now: NOW,
  })
  check("managed principal cannot fund a pledge", principal.pledge === null)
  check(
    "and the refusal names the invariant",
    principal.violations.some((v) => v.code === "managed_principal_never_donated" && v.origin === "invariant")
  )

  const gift = fundPledge({
    id: "p4",
    userId: "u",
    charityId: "c",
    amountUsd: 500,
    source: "gift" as never,
    originTradeId: "t",
    correlationId: "x",
    now: NOW,
  })
  check("a gift cannot be staked", gift.pledge === null)
  check(
    "and the refusal explains why a gift is different",
    gift.violations.some((v) => v.code === "gift_is_not_stakeable")
  )

  const zero = fundPledge({
    id: "p5",
    userId: "u",
    charityId: "c",
    amountUsd: 0,
    source: "realized_profit",
    originTradeId: "t",
    correlationId: "x",
    now: NOW,
  })
  check("a zero pledge is refused", zero.pledge === null)

  const negative = fundPledge({
    id: "p6",
    userId: "u",
    charityId: "c",
    amountUsd: -100,
    source: "realized_profit",
    originTradeId: "t",
    correlationId: "x",
    now: NOW,
  })
  check("a negative pledge is refused", negative.pledge === null)
}

// ── Re-staking is off by default ─────────────────────────────────────
console.log("\n— re-staking is opt-in —")
{
  const v = evaluateRestake({ pledge: basePledge(), stakeUsd: 100, policy: DEFAULT_RESTAKE_POLICY })
  check("the default policy allows no re-stake", v.allowed === false)
  check("nothing is approved", v.approvedStakeUsd === 0)
  check(
    "and it is reported as the user's own setting, not an invariant",
    v.violations.some((x) => x.code === "restake_not_enabled" && x.origin === "policy")
  )
  check("the shipped rulebook default also has it off", DEFAULT_POLICY.allowPledgeRestake === false)
  check("and allows zero rides", DEFAULT_POLICY.maxRestakeCount === 0)
}

// ── State is the hard boundary ───────────────────────────────────────
console.log("\n— a settled or locked bag never rides again —")
{
  const settled = basePledge({ state: "settled", settledAt: NOW })
  const vs = evaluateRestake({ pledge: settled, stakeUsd: 100, policy: PERMISSIVE })
  check("a settled donation cannot be re-staked", vs.allowed === false)
  check(
    "even under a maximally permissive policy",
    vs.violations.some((x) => x.code === "donation_is_final" && x.origin === "invariant")
  )

  const locked = basePledge({ state: "locked", lockedAt: NOW })
  const vl = evaluateRestake({ pledge: locked, stakeUsd: 100, policy: PERMISSIVE })
  check("a locked bag cannot be re-staked", vl.allowed === false)
  check(
    "and locking is named as the point risk stops",
    vl.violations.some((x) => x.code === "locked_pledge_is_not_at_risk" && x.origin === "invariant")
  )

  const riding = basePledge({ atRiskUsd: 250 })
  const vr = evaluateRestake({ pledge: riding, stakeUsd: 100, policy: PERMISSIVE })
  check("a bag already riding cannot ride twice at once", vr.allowed === false)
  check(
    "and that is an invariant, not a dial",
    vr.violations.some((x) => x.code === "one_restake_at_a_time" && x.origin === "invariant")
  )
}

// ── Each condition is individually necessary ─────────────────────────
console.log("\n— every condition for a ride is necessary —")
{
  const allow = evaluateRestake({ pledge: basePledge(), stakeUsd: 100, policy: PERMISSIVE })
  check("all conditions met: the ride is allowed", allow.allowed === true)

  const noSwitch = evaluateRestake({
    pledge: basePledge(),
    stakeUsd: 100,
    policy: { ...PERMISSIVE, allowPledgeRestake: false },
  })
  check("remove the switch: refused", noSwitch.allowed === false)

  const spent = evaluateRestake({
    pledge: basePledge({ restakeCount: 3 }),
    stakeUsd: 100,
    policy: { ...PERMISSIVE, maxRestakeCount: 3 },
  })
  check("ride limit reached: refused", spent.allowed === false)
  check(
    "and the limit is named as the user's",
    spent.violations.some((x) => x.code === "restake_limit_reached" && x.origin === "policy")
  )
}

// ── No leverage on charity money ─────────────────────────────────────
console.log("\n— charity money is never leveraged —")
{
  const v = evaluateRestake({
    pledge: basePledge(),
    stakeUsd: 5_000,
    policy: { ...PERMISSIVE, maxPledgeAtRiskPct: 100 },
  })
  check("staking more than the bag holds is clamped to the bag", v.approvedStakeUsd === 1_000)
  check(
    "and the clamp names the invariant",
    v.violations.some((x) => x.code === "no_leverage_on_charity_money" && x.origin === "invariant")
  )

  const quarter = evaluateRestake({
    pledge: basePledge(),
    stakeUsd: 900,
    policy: { ...PERMISSIVE, maxPledgeAtRiskPct: 25 },
  })
  check("the at-risk share clamps the stake", quarter.approvedStakeUsd === 250)
  check("and clamping is a note, not a block", quarter.allowed === true)
  check(
    "reported as the user's own limit",
    quarter.violations.some((x) => x.code === "stake_clamped_to_policy" && x.origin === "policy")
  )
}

// ── Outcomes ─────────────────────────────────────────────────────────
console.log("\n— what a ride does to a bag —")
{
  const riding = openRestake(basePledge(), 250)
  check("opening a ride marks the stake", riding.atRiskUsd === 250)

  const won = settleRestake(riding, { stakedUsd: 250, pnlUsd: 125 })
  check("a win grows the bag", won.pledge.amountUsd === 1_125)
  check("the ride is closed out", won.pledge.atRiskUsd === 0)
  check("the ride is counted", won.pledge.restakeCount === 1)
  check("compounding is tracked", won.pledge.restakeNetUsd === 125)
  check("the original is still legible", won.pledge.originalAmountUsd === 1_000)

  const lost = settleRestake(riding, { stakedUsd: 250, pnlUsd: -250 })
  check("a total loss of the stake shrinks the bag", lost.pledge.amountUsd === 750)
  check("and is recorded as negative compounding", lost.pledge.restakeNetUsd === -250)

  const impossible = settleRestake(riding, { stakedUsd: 250, pnlUsd: -900 })
  check("a loss bigger than the stake is capped", impossible.pledge.amountUsd === 750)
  check(
    "and the cap is reported rather than absorbed",
    impossible.violations.some((x) => x.code === "loss_capped_at_stake")
  )

  const wipeout = settleRestake(openRestake(basePledge(), 1_000), { stakedUsd: 1_000, pnlUsd: -1_000 })
  check("a bag can reach exactly zero", wipeout.pledge.amountUsd === 0)
  check("but never goes negative", wipeout.pledge.amountUsd >= 0)
}

// ── One-way transitions ──────────────────────────────────────────────
console.log("\n— the one-way door —")
{
  const locked = lockPledge(basePledge(), NOW)
  check("a pledged bag locks", locked.pledge.state === "locked")
  check("and records when", locked.pledge.lockedAt === NOW)

  const relock = lockPledge(locked.pledge, NOW)
  check("a locked bag cannot be locked again", relock.violations.some((v) => v.severity === "block"))

  const lockRiding = lockPledge(basePledge({ atRiskUsd: 100 }), NOW)
  check("a riding bag cannot be locked mid-trade", lockRiding.violations.some((v) => v.severity === "block"))
  check(
    "and says to settle the outcome first",
    lockRiding.violations.some((v) => v.code === "cannot_lock_while_riding")
  )

  const settled = settlePledge(locked.pledge, NOW)
  check("a locked bag settles", settled.pledge.state === "settled")

  const skipLock = settlePledge(basePledge(), NOW)
  check("a pledged bag cannot settle without locking", skipLock.violations.some((v) => v.severity === "block"))
  check(
    "and the reason is that the transferred amount must be the one that stopped being at risk",
    skipLock.violations.some((v) => v.code === "settle_requires_lock")
  )

  const resettle = settlePledge(settled.pledge, NOW)
  check("a settled bag cannot settle twice", resettle.violations.some((v) => v.severity === "block"))

  const restakeAfterSettle = settleRestake(settled.pledge, { stakedUsd: 10, pnlUsd: 5 })
  check(
    "and a settled bag has no ride to settle",
    restakeAfterSettle.violations.some((v) => v.code === "only_a_pledged_bag_rides")
  )
}

// ── The honesty rule ─────────────────────────────────────────────────
console.log("\n— only settled money is 'donated' —")
{
  check("pledged does not count as donated", countsAsDonated("pledged") === false)
  check("locked does not count as donated", countsAsDonated("locked") === false)
  check("settled counts as donated", countsAsDonated("settled") === true)
  check(
    "no state label calls an at-risk amount donated",
    !PLEDGE_STATE_LABEL.pledged.toLowerCase().includes("donated") &&
      !PLEDGE_STATE_LABEL.locked.toLowerCase().includes("donated")
  )

  const totals = pledgeTotals([
    basePledge({ id: "a", amountUsd: 100, atRiskUsd: 25 }),
    basePledge({ id: "b", amountUsd: 200, state: "locked" }),
    basePledge({ id: "c", amountUsd: 300, state: "settled" }),
    basePledge({ id: "d", amountUsd: 50, restakeNetUsd: -40 }),
  ])
  check("pledged totals exclude locked and settled", totals.pledgedUsd === 150)
  check("locked is its own figure", totals.lockedUsd === 200)
  check("settled is its own figure", totals.settledUsd === 300)
  check("at-risk is visible separately", totals.atRiskUsd === 25)
  check("compounding can be negative", totals.compoundedUsd === -40)
  check(
    "there is no single 'total donated' field to misuse",
    !Object.keys(totals).some((k) => /^total|donated$/i.test(k) && k !== "settledUsd")
  )

  check(
    "the rulebook carries the reporting invariant",
    INVARIANTS.some((i) => i.code === "pledge_at_risk_is_never_donated")
  )
  check("the rulebook now has eight invariants", INVARIANTS.length === 8)
}

// ── Policy clamping ──────────────────────────────────────────────────
console.log("\n— the new dials clamp like the rest —")
{
  const { policy, corrections } = normalizePolicy({
    allowPledgeRestake: true,
    maxRestakeCount: 9_999,
    maxPledgeAtRiskPct: 9_999,
  })
  check("ride count clamps to the bound", policy.maxRestakeCount === 10)
  check("at-risk share clamps to the bound", policy.maxPledgeAtRiskPct === 100)
  check("both clamps are reported", corrections.filter((c) => /maxRestakeCount|maxPledgeAtRiskPct/.test(c.field)).length === 2)

  const low = normalizePolicy({ maxPledgeAtRiskPct: 0 })
  check("a zero at-risk share is raised to the floor", low.policy.maxPledgeAtRiskPct === 1)

  const junk = normalizePolicy({ allowPledgeRestake: "yes" as never })
  check("a non-boolean switch falls back to off", junk.policy.allowPledgeRestake === false)
  check("and the fallback is reported", junk.corrections.some((c) => c.field === "allowPledgeRestake"))
}

// ── Conditional pledges ──────────────────────────────────────────────
console.log("\n— the 'give 10% or 5%?' prompt —")
{
  // With no pledge floor in the way, every standard choice is offered.
  const open = proposeSplits(10_000, { ...CONDITIONAL_POLICY, pledgedMinRatePct: 0 }, "realized")
  check("with no floor, every standard choice is offered", open.choices.length === SPLIT_CHOICES_PCT.length)

  // With a 10% public pledge, the 5% choice is raised to 10% and then collapses
  // into the real 10% row. Showing two identical rows would be the bug.
  const p = proposeSplits(10_000, CONDITIONAL_POLICY, "expected")
  check("a sub-floor choice collapses into the floor rather than duplicating it", p.choices.length === 2)
  check("and the remaining rates are distinct", new Set(p.choices.map((c) => c.ratePct)).size === p.choices.length)
  check("each choice splits the profit exactly", p.choices.every((c) => c.pledgeUsd + c.keptUsd === 10_000))
  check("a bigger share gives the charity more", p.choices[0].pledgeUsd < p.choices[p.choices.length - 1].pledgeUsd)
  check(
    "an expected basis says nothing is pledged yet",
    (p.note ?? "").toLowerCase().includes("nothing is pledged")
  )

  const floored = proposeSplits(1_000, { ...CONDITIONAL_POLICY, pledgedMinRatePct: 20 }, "realized")
  check("no choice falls below the public pledge", floored.choices.every((c) => c.ratePct >= 20))
  check("and the raise is flagged", floored.choices.some((c) => c.raisedToPledgeFloor))

  const capped = proposeSplits(10_000, { ...CONDITIONAL_POLICY, donatedTodayUsd: 2_400 }, "realized")
  check("choices over the remaining daily cap are flagged", capped.choices.some((c) => c.exceedsDailyCap))

  const loss = proposeSplits(-500, CONDITIONAL_POLICY, "realized")
  check("a loss offers no choices", loss.choices.length === 0)
  check("and says a loss is never donated", (loss.note ?? "").toLowerCase().includes("never donated"))

  const flat = proposeSplits(0, CONDITIONAL_POLICY, "realized")
  check("a flat trade offers no choices", flat.choices.length === 0)
}

console.log("\n— clearing the bar is not a win for the trader —")
{
  const terms = { baseRatePct: 10, upliftRatePct: 25, thresholdUsd: 5_000 }

  const under = resolveConditional(terms, 4_000, CONDITIONAL_POLICY, "realized")
  check("below the bar, the base rate applies", under.appliedRatePct === 10)
  check("and the margin is negative", under.marginUsd === -1_000)
  check("the charity gets the base share", under.pledgeUsd === 400)

  const over = resolveConditional(terms, 8_000, CONDITIONAL_POLICY, "realized")
  check("above the bar, the uplift applies", over.appliedRatePct === 25)
  check("the charity gets more", over.pledgeUsd === 2_000)
  check("the margin is positive", over.marginUsd === 3_000)

  // The structural argument that this is not a wager, as an assertion.
  const sameProfitBase = resolveConditional(
    { ...terms, thresholdUsd: 999_999 },
    8_000,
    CONDITIONAL_POLICY,
    "realized"
  )
  check(
    "at identical profit, clearing the bar gives the charity MORE",
    over.pledgeUsd > sameProfitBase.pledgeUsd
  )
  check(
    "and leaves the trader LESS — the condition never pays the trader",
    over.keptUsd < sameProfitBase.keptUsd
  )

  const exact = resolveConditional(terms, 5_000, CONDITIONAL_POLICY, "realized")
  check("hitting the bar exactly counts as clearing it", exact.cleared === true)

  const inverted = resolveConditional(
    { baseRatePct: 30, upliftRatePct: 10, thresholdUsd: 100 },
    1_000,
    CONDITIONAL_POLICY,
    "realized"
  )
  check("an uplift below the base is levelled up, never down", inverted.appliedRatePct === 30)
  check(
    "and the incoherence is reported",
    inverted.violations.some((v) => v.code === "uplift_below_base")
  )

  const expected = resolveConditional(terms, 8_000, CONDITIONAL_POLICY, "expected")
  check("expected profit cannot fund a pledge", expected.pledgeUsd === 0)
  check(
    "and the refusal names why",
    expected.violations.some((v) => v.code === "pledge_requires_realized_profit" && v.severity === "block")
  )

  const lost = resolveConditional(terms, -2_000, CONDITIONAL_POLICY, "realized")
  check("a losing trade pledges nothing", lost.pledgeUsd === 0)
  check("and keeps nothing it did not have", lost.keptUsd === 0)
  check("and says so", lost.violations.some((v) => v.code === "no_profit_to_pledge"))

  check("pooled staking is not implemented", POOLED_STAKING_IMPLEMENTED === false)
}

console.log("\n" + "=".repeat(60))
console.log(`✅ Passed: ${passed}`)
console.log(`❌ Failed: ${failed}`)
console.log("=".repeat(60))
process.exit(failed > 0 ? 1 : 0)
