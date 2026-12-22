/**
 * Unit test for the base trading/donation rules, the donation rails and the
 * trade desk.
 *
 * Three properties carry most of the weight, and all three are negative:
 *
 *   1. **No configuration donates managed principal.** Asserted against a
 *      deliberately maximally-permissive policy, because the interesting claim
 *      is not "the default is safe" but "there is no setting that unsafes it".
 *   2. **Nothing reaches a live venue by accident.** Live requires the switch,
 *      a risk decision, and a validated credential — each checked by removing
 *      exactly one of the three.
 *   3. **A clamp is reported, never silent.** Every out-of-bounds policy value
 *      must come back with a correction naming the field.
 *
 * The desk is also checked for the claim its own comments make: that the
 * cheaper venue depends on size, not on a fixed preference. If that stopped
 * being true, `compareVenues` would be decoration.
 *
 *   node --experimental-strip-types --import ./scripts/node-alias-hook.mjs trading-rules-test.ts
 */

import assert from "node:assert"

const rules = await import("./lib/rules/trading-donation.ts")
const rails = await import("./lib/donations/rails.ts")
const desk = await import("./lib/trading/desk.ts")
const store = await import("./lib/rules/store.ts")
const ledger = await import("./lib/donations/ledger.ts")

const {
  DEFAULT_POLICY,
  INVARIANTS,
  donationSplit,
  evaluateDonation,
  evaluateTrade,
  normalizePolicy,
} = rules

let passed = 0
let failed = 0

function check(name: string, fn: () => void) {
  try {
    fn()
    console.log(`✅ ${name}`)
    passed++
  } catch (e) {
    console.log(`❌ ${name} — ${e instanceof Error ? e.message : String(e)}`)
    failed++
  }
}

/** Every dial turned as far open as the bounds allow. */
const PERMISSIVE: typeof DEFAULT_POLICY = {
  liveTradingEnabled: true,
  maxTradeNotionalUsd: 1_000_000,
  maxOpenExposureUsd: 10_000_000,
  maxSlippageBps: 1_000,
  allowedExchanges: [],
  requireValidatedCredential: false,
  donationRatePct: 100,
  pledgedMinRatePct: 0,
  donationSource: "yield_and_realized_profit",
  minDonationUsd: 0,
  maxDailyDonationUsd: 1_000_000,
  allowedRails: ["wallet_direct", "yield_stream", "trade_skim", "exchange_withdraw", "recurring_dca"],
  approvedCharityIds: [],
  // Re-staking fully open too, so "maximally permissive" keeps meaning that
  // after the pledge pool added its own dials. The negatives below assert that
  // managed principal is still refused even here.
  allowPledgeRestake: true,
  maxRestakeCount: 10,
  maxPledgeAtRiskPct: 100,
}

const DONATION_BASE = {
  railId: "wallet_direct" as const,
  amountUsd: 100,
  source: "gift" as const,
  charityId: "solar-future",
  charityVerified: true,
  donatedTodayUsd: 0,
  exchangeId: null,
  credentialValidated: null,
}

const TRADE_BASE = {
  kind: "cex_spot" as const,
  notionalUsd: 500,
  slippageBps: 30,
  exchangeId: "kraken",
  credentialValidated: true,
  currentExposureUsd: 0,
  requestedVenue: "live" as const,
  origin: "manual" as const,
  riskDecision: "approve" as const,
}

// ── Invariants ──────────────────────────────────────────────────────────────

console.log("\n── Invariants ──")

check("every invariant has a code, statement and reason", () => {
  assert.ok(INVARIANTS.length >= 7, `expected at least 7 invariants, got ${INVARIANTS.length}`)
  for (const i of INVARIANTS) {
    assert.ok(i.code && i.title && i.statement && i.why, `invariant ${i.code} is incomplete`)
  }
})

check("invariant codes are unique", () => {
  const codes = INVARIANTS.map((i) => i.code)
  assert.equal(new Set(codes).size, codes.length, "duplicate invariant code")
})

check("managed principal is refused under the DEFAULT policy", () => {
  const v = evaluateDonation({ ...DONATION_BASE, source: "managed_principal" }, DEFAULT_POLICY)
  assert.equal(v.decision, "block")
  assert.equal(v.approvedAmountUsd, 0)
  assert.equal(v.violations[0].code, "managed_principal_never_donated")
  assert.equal(v.violations[0].origin, "invariant")
})

check("managed principal is refused under a MAXIMALLY PERMISSIVE policy", () => {
  // The load-bearing assertion: the invariant is not a strict default.
  const v = evaluateDonation({ ...DONATION_BASE, source: "managed_principal" }, PERMISSIVE)
  assert.equal(v.decision, "block", "a permissive policy donated managed principal")
  assert.equal(v.approvedAmountUsd, 0)
})

check("managed principal is refused even to a verified, approved charity", () => {
  const v = evaluateDonation(
    { ...DONATION_BASE, source: "managed_principal", charityVerified: true },
    { ...PERMISSIVE, approvedCharityIds: ["solar-future"] }
  )
  assert.equal(v.decision, "block")
})

check("no yield_stream rail can declare itself a principal source", () => {
  // Enforced by data, not by a check: if a rail's source were ever edited to
  // managed_principal, this fails rather than the invariant silently applying.
  for (const rail of rails.DONATION_RAILS) {
    assert.notEqual(rail.source, "managed_principal", `rail ${rail.id} claims a principal source`)
  }
})

check("an unverified charity is blocked by invariant", () => {
  const v = evaluateDonation({ ...DONATION_BASE, charityVerified: false }, PERMISSIVE)
  assert.equal(v.decision, "block")
  assert.ok(v.violations.some((x) => x.code === "verified_charity_only" && x.origin === "invariant"))
})

// ── Live execution gating ───────────────────────────────────────────────────

console.log("\n── Live execution gating ──")

check("all three conditions present routes to live", () => {
  const v = evaluateTrade(TRADE_BASE, PERMISSIVE)
  assert.equal(v.venue, "live")
  assert.equal(v.decision, "allow")
})

check("live switch off forces paper", () => {
  const v = evaluateTrade(TRADE_BASE, { ...PERMISSIVE, liveTradingEnabled: false })
  assert.equal(v.venue, "paper")
  assert.ok(v.violations.some((x) => x.code === "paper_first"))
})

check("no risk decision forces paper", () => {
  const v = evaluateTrade({ ...TRADE_BASE, riskDecision: null }, PERMISSIVE)
  assert.equal(v.venue, "paper")
})

check("a rejected risk decision blocks outright", () => {
  const v = evaluateTrade({ ...TRADE_BASE, riskDecision: "reject" }, PERMISSIVE)
  assert.equal(v.decision, "block")
  assert.equal(v.approvedNotionalUsd, 0)
  assert.ok(v.violations.some((x) => x.code === "risk_approval_required"))
})

check("a paper_only risk decision forces paper", () => {
  const v = evaluateTrade({ ...TRADE_BASE, riskDecision: "paper_only" }, PERMISSIVE)
  assert.equal(v.venue, "paper")
})

check("an unvalidated credential forces paper when policy requires validation", () => {
  const v = evaluateTrade(
    { ...TRADE_BASE, credentialValidated: false },
    { ...PERMISSIVE, requireValidatedCredential: true }
  )
  assert.equal(v.venue, "paper")
  assert.ok(v.violations.some((x) => x.code === "credential_not_validated"))
})

check("a DeFi swap needs no credential to go live", () => {
  // credentialValidated null means "not applicable", which must not read as false.
  const v = evaluateTrade(
    { ...TRADE_BASE, kind: "defi_swap", exchangeId: null, credentialValidated: null },
    { ...PERMISSIVE, requireValidatedCredential: true }
  )
  assert.equal(v.venue, "live")
})

check("an alert with no risk decision is blocked, not merely sized down", () => {
  const v = evaluateTrade({ ...TRADE_BASE, origin: "tradingview_alert", riskDecision: null }, PERMISSIVE)
  assert.equal(v.decision, "block")
  assert.ok(v.violations.some((x) => x.code === "no_direct_alert_execution"))
})

check("an alert that HAS been risk-assessed is allowed", () => {
  const v = evaluateTrade({ ...TRADE_BASE, origin: "tradingview_alert", riskDecision: "approve" }, PERMISSIVE)
  assert.equal(v.decision, "allow")
  assert.equal(v.venue, "live")
})

// ── Trade caps ──────────────────────────────────────────────────────────────

console.log("\n── Trade caps ──")

check("per-trade cap reduces and reports", () => {
  const v = evaluateTrade({ ...TRADE_BASE, notionalUsd: 5_000 }, { ...PERMISSIVE, maxTradeNotionalUsd: 1_000 })
  assert.equal(v.decision, "allow_reduced")
  assert.equal(v.approvedNotionalUsd, 1_000)
  assert.ok(v.violations.some((x) => x.code === "trade_notional_capped"))
})

check("exposure headroom reduces to what is left", () => {
  const v = evaluateTrade(
    { ...TRADE_BASE, notionalUsd: 5_000, currentExposureUsd: 9_200 },
    { ...PERMISSIVE, maxTradeNotionalUsd: 1_000_000, maxOpenExposureUsd: 10_000 }
  )
  assert.equal(v.approvedNotionalUsd, 800)
})

check("exposure at the ceiling blocks", () => {
  const v = evaluateTrade(
    { ...TRADE_BASE, currentExposureUsd: 10_000 },
    { ...PERMISSIVE, maxOpenExposureUsd: 10_000 }
  )
  assert.equal(v.decision, "block")
  assert.equal(v.approvedNotionalUsd, 0)
})

check("wide slippage is refused rather than sized down", () => {
  const v = evaluateTrade({ ...TRADE_BASE, slippageBps: 400 }, { ...PERMISSIVE, maxSlippageBps: 100 })
  assert.equal(v.decision, "block")
  assert.ok(v.violations.some((x) => x.code === "slippage_too_wide"))
})

check("an exchange off the allow-list blocks", () => {
  const v = evaluateTrade(TRADE_BASE, { ...PERMISSIVE, allowedExchanges: ["okx"] })
  assert.equal(v.decision, "block")
  assert.ok(v.violations.some((x) => x.code === "exchange_not_allowed"))
})

check("a blocked trade never reports a live venue", () => {
  const v = evaluateTrade({ ...TRADE_BASE, riskDecision: "reject" }, PERMISSIVE)
  assert.equal(v.venue, "paper")
})

// ── Donation policy ─────────────────────────────────────────────────────────

console.log("\n── Donation policy ──")

check("a disabled rail blocks", () => {
  const v = evaluateDonation(DONATION_BASE, { ...PERMISSIVE, allowedRails: ["yield_stream"] })
  assert.equal(v.decision, "block")
  assert.ok(v.violations.some((x) => x.code === "rail_not_enabled"))
})

check("yield_only policy blocks a realized-profit donation", () => {
  const v = evaluateDonation(
    { ...DONATION_BASE, railId: "trade_skim", source: "realized_profit" },
    { ...PERMISSIVE, donationSource: "yield_only" }
  )
  assert.equal(v.decision, "block")
  assert.ok(v.violations.some((x) => x.code === "donation_source_not_permitted"))
})

check("yield_only policy still permits a plain gift", () => {
  const v = evaluateDonation(DONATION_BASE, { ...PERMISSIVE, donationSource: "yield_only" })
  assert.equal(v.decision, "allow")
})

check("the daily cap reduces to remaining headroom", () => {
  const v = evaluateDonation(
    { ...DONATION_BASE, amountUsd: 500, donatedTodayUsd: 2_400 },
    { ...PERMISSIVE, maxDailyDonationUsd: 2_500 }
  )
  assert.equal(v.decision, "allow_reduced")
  assert.equal(v.approvedAmountUsd, 100)
})

check("a reached daily cap blocks", () => {
  const v = evaluateDonation(
    { ...DONATION_BASE, donatedTodayUsd: 2_500 },
    { ...PERMISSIVE, maxDailyDonationUsd: 2_500 }
  )
  assert.equal(v.decision, "block")
  assert.ok(v.violations.some((x) => x.code === "daily_donation_cap"))
})

check("below the dust floor defers instead of blocking", () => {
  const v = evaluateDonation({ ...DONATION_BASE, amountUsd: 0.4 }, { ...PERMISSIVE, minDonationUsd: 5 })
  assert.equal(v.deferred, true)
  assert.notEqual(v.decision, "block", "a small gift was treated as an error")
  assert.equal(v.approvedAmountUsd, 0.4)
})

check("a zero donation blocks with nothing_to_donate", () => {
  const v = evaluateDonation({ ...DONATION_BASE, amountUsd: 0 }, PERMISSIVE)
  assert.equal(v.decision, "block")
  assert.ok(v.violations.some((x) => x.code === "nothing_to_donate"))
})

check("a charity off the approved list blocks", () => {
  const v = evaluateDonation(DONATION_BASE, { ...PERMISSIVE, approvedCharityIds: ["kids-first"] })
  assert.equal(v.decision, "block")
  assert.ok(v.violations.some((x) => x.code === "charity_not_approved"))
})

check("an exchange rail with an unvalidated credential blocks", () => {
  const v = evaluateDonation(
    { ...DONATION_BASE, railId: "exchange_withdraw", exchangeId: "kraken", credentialValidated: false },
    { ...PERMISSIVE, requireValidatedCredential: true }
  )
  assert.equal(v.decision, "block")
  assert.ok(v.violations.some((x) => x.code === "credential_not_validated"))
})

check("a blocked donation never reports an approved amount", () => {
  const v = evaluateDonation({ ...DONATION_BASE, charityVerified: false }, PERMISSIVE)
  assert.equal(v.approvedAmountUsd, 0)
})

// ── Policy normalization ────────────────────────────────────────────────────

console.log("\n── Policy normalization ──")

check("an over-100 donation rate is clamped and reported", () => {
  const { policy, corrections } = normalizePolicy({ donationRatePct: 150 })
  assert.equal(policy.donationRatePct, 100)
  assert.ok(corrections.some((c) => c.field === "donationRatePct"), "clamp was silent")
})

check("a negative cap is clamped to the minimum and reported", () => {
  const { policy, corrections } = normalizePolicy({ maxTradeNotionalUsd: -5 })
  assert.equal(policy.maxTradeNotionalUsd, rules.POLICY_BOUNDS.maxTradeNotionalUsd.min)
  assert.ok(corrections.some((c) => c.field === "maxTradeNotionalUsd"))
})

check("a rate below the pledge is raised back to the pledge", () => {
  const { policy, corrections } = normalizePolicy(
    { donationRatePct: 5 },
    { ...DEFAULT_POLICY, pledgedMinRatePct: 25 }
  )
  assert.equal(policy.donationRatePct, 25, "the pledge was broken")
  assert.ok(corrections.some((c) => c.field === "donationRatePct" && String(c.reason).includes("pledged")))
})

check("a non-numeric value falls back and is reported", () => {
  const { policy, corrections } = normalizePolicy({ maxSlippageBps: "wide" as unknown as number })
  assert.equal(policy.maxSlippageBps, DEFAULT_POLICY.maxSlippageBps)
  assert.ok(corrections.some((c) => c.field === "maxSlippageBps"))
})

check("an unrecognised donation source falls back and is reported", () => {
  const { policy, corrections } = normalizePolicy({
    donationSource: "everything" as unknown as "yield_only",
  })
  assert.equal(policy.donationSource, DEFAULT_POLICY.donationSource)
  assert.ok(corrections.some((c) => c.field === "donationSource"))
})

check("a valid policy produces no corrections", () => {
  const { corrections } = normalizePolicy({ donationRatePct: 50, maxTradeNotionalUsd: 2_000 })
  assert.equal(corrections.length, 0, `unexpected corrections: ${JSON.stringify(corrections)}`)
})

check("a partial update preserves untouched fields", () => {
  const base = { ...DEFAULT_POLICY, maxTradeNotionalUsd: 7_777 }
  const { policy } = normalizePolicy({ donationRatePct: 42 }, base)
  assert.equal(policy.maxTradeNotionalUsd, 7_777)
  assert.equal(policy.donationRatePct, 42)
})

check("blank and duplicate allow-list entries are dropped and reported", () => {
  const { policy, corrections } = normalizePolicy({ allowedExchanges: ["kraken", "kraken", "  ", "okx"] })
  assert.deepEqual(policy.allowedExchanges, ["kraken", "okx"])
  assert.ok(corrections.some((c) => c.field === "allowedExchanges"))
})

check("donationSplit respects the rate", () => {
  const { donationUsd, retainedUsd } = donationSplit(200, { ...DEFAULT_POLICY, donationRatePct: 25 })
  assert.equal(donationUsd, 50)
  assert.equal(retainedUsd, 150)
})

// ── Rails ───────────────────────────────────────────────────────────────────

console.log("\n── Donation rails ──")

check("there is more than one way to donate", () => {
  assert.ok(rails.DONATION_RAILS.length >= 5, `expected at least 5 rails, got ${rails.DONATION_RAILS.length}`)
})

check("rail ids are unique and every rail states its trade-off", () => {
  const ids = rails.DONATION_RAILS.map((r) => r.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const r of rails.DONATION_RAILS) {
    assert.ok(r.tradeoff.length > 20, `rail ${r.id} has no stated trade-off`)
    assert.ok(r.requirements.length > 0 || !r.needsExchange, `rail ${r.id} has no requirements`)
  }
})

check("a flat fee dominates a small gift and vanishes on a large one", () => {
  const small = rails.quoteRail({ railId: "exchange_withdraw", grossUsd: 10, exchangeId: "coinbase" })!
  const large = rails.quoteRail({ railId: "exchange_withdraw", grossUsd: 10_000, exchangeId: "coinbase" })!
  assert.ok(small.feeSharePct > 10, `expected a heavy fee share on $10, got ${small.feeSharePct}%`)
  assert.ok(large.feeSharePct < 0.1, `expected a negligible fee share on $10k, got ${large.feeSharePct}%`)
  assert.ok(small.warning, "a 15% fee was not warned about")
  assert.equal(large.warning, null)
})

check("recurring installments each pay their own fee", () => {
  const once = rails.quoteRail({ railId: "recurring_dca", grossUsd: 1_200, installments: 1 })!
  const twelve = rails.quoteRail({ railId: "recurring_dca", grossUsd: 1_200, installments: 12 })!
  assert.ok(twelve.flatFeeUsd > once.flatFeeUsd, "twelve transfers cost the same as one")
  assert.ok(twelve.netToCharityUsd < once.netToCharityUsd)
})

check("a fee larger than the gift is warned about, not negative", () => {
  const q = rails.quoteRail({ railId: "exchange_withdraw", grossUsd: 0.5, exchangeId: "coinbase" })!
  assert.equal(q.netToCharityUsd, 0)
  assert.ok(q.warning?.includes("consume"))
})

check("per-exchange withdrawal fees differ", () => {
  const bybit = rails.quoteRail({ railId: "exchange_withdraw", grossUsd: 1_000, exchangeId: "bybit" })!
  const coinbase = rails.quoteRail({ railId: "exchange_withdraw", grossUsd: 1_000, exchangeId: "coinbase" })!
  assert.ok(coinbase.totalFeeUsd > bybit.totalFeeUsd, "every exchange charged the same")
})

check("an unknown rail quotes null rather than guessing", () => {
  assert.equal(rails.quoteRail({ railId: "teleport" as never, grossUsd: 100 }), null)
  assert.equal(rails.findRail(undefined), null)
})

check("compareRails ranks by what the charity actually receives", () => {
  const ranked = rails.compareRails(100, "coinbase")
  assert.equal(ranked.length, rails.DONATION_RAILS.length)
  for (let i = 1; i < ranked.length; i++) {
    assert.ok(
      ranked[i - 1].netToCharityUsd >= ranked[i].netToCharityUsd,
      "compareRails returned an unsorted list"
    )
  }
  assert.equal(ranked[ranked.length - 1].railId, "exchange_withdraw", "the dearest rail did not rank last")
})

check("availability reports what is missing rather than hiding the rail", () => {
  const all = rails.railAvailability({
    hasWallet: false,
    hasYieldPosition: false,
    validatedExchanges: [],
    withdrawalCapableExchanges: [],
    hasRealizedProfit: false,
    enabledRails: ["wallet_direct", "yield_stream", "trade_skim", "exchange_withdraw", "recurring_dca"],
  })
  assert.equal(all.length, rails.DONATION_RAILS.length, "a rail was filtered out instead of explained")
  const wallet = all.find((a) => a.rail.id === "wallet_direct")!
  assert.equal(wallet.available, false)
  assert.ok(wallet.missing.some((m) => m.code === "wallet"))
  assert.ok(wallet.missing[0].why.length > 10, "a missing requirement has no explanation")
})

check("a disabled rail reads as disabled, not as unmet prerequisites", () => {
  const all = rails.railAvailability({
    hasWallet: true,
    hasYieldPosition: true,
    validatedExchanges: ["kraken"],
    withdrawalCapableExchanges: ["kraken"],
    hasRealizedProfit: true,
    enabledRails: ["wallet_direct"],
  })
  const yieldRail = all.find((a) => a.rail.id === "yield_stream")!
  assert.equal(yieldRail.enabled, false)
  assert.equal(yieldRail.available, false)
  assert.equal(yieldRail.missing.length, 0, "a disabled rail reported fake missing requirements")
})

// ── Trade desk ──────────────────────────────────────────────────────────────

console.log("\n── Trade desk ──")

check("live execution is not claimed to be wired", () => {
  assert.equal(desk.LIVE_EXECUTION_WIRED, false)
})

check("DeFi impact grows with size; a CEX taker fee does not", () => {
  const small = desk.quoteTrade({ kind: "defi_swap", marketId: "SOL/USDC", side: "BUY", notionalUsd: 500 })!
  const large = desk.quoteTrade({ kind: "defi_swap", marketId: "SOL/USDC", side: "BUY", notionalUsd: 500_000 })!
  assert.ok(large.priceImpactBps > small.priceImpactBps * 5, "impact did not scale with size")

  const cexSmall = desk.quoteTrade({ kind: "cex_spot", marketId: "SOL/USDC", side: "BUY", notionalUsd: 500, exchangeId: "binance" })!
  const cexLarge = desk.quoteTrade({ kind: "cex_spot", marketId: "SOL/USDC", side: "BUY", notionalUsd: 500_000, exchangeId: "binance" })!
  assert.equal(cexSmall.totalCostBps, cexLarge.totalCostBps, "a taker fee scaled with size")
})

check("the cheaper venue genuinely depends on size", () => {
  // The claim compareVenues exists to serve. If this ever fails, the desk
  // should pick one venue and stop pretending the comparison is live.
  const cheapSmall = desk.compareVenues("SOL/USDC", "BUY", 200, ["coinbase"])[0]
  const cheapLarge = desk.compareVenues("SOL/USDC", "BUY", 2_000_000, ["coinbase"])[0]
  assert.notEqual(
    cheapSmall.kind,
    cheapLarge.kind,
    "the same venue won at both sizes, so the comparison is decorative"
  )
})

check("compareVenues is sorted cheapest first", () => {
  const quotes = desk.compareVenues("ETH/USDC", "SELL", 5_000, ["kraken", "okx", "coinbase"])
  assert.equal(quotes.length, 4)
  for (let i = 1; i < quotes.length; i++) {
    assert.ok(quotes[i - 1].totalCostBps <= quotes[i].totalCostBps, "compareVenues was unsorted")
  }
})

check("a stable pair is an order of magnitude tighter than a major", () => {
  const stable = desk.quoteTrade({ kind: "defi_swap", marketId: "USDC/USDT", side: "BUY", notionalUsd: 100_000 })!
  const major = desk.quoteTrade({ kind: "defi_swap", marketId: "SOL/USDC", side: "BUY", notionalUsd: 100_000 })!
  assert.ok(stable.totalCostBps * 5 < major.totalCostBps, "the stable leg was not tighter")
})

check("a CEX quote without an exchange is refused, not defaulted", () => {
  assert.equal(desk.quoteTrade({ kind: "cex_spot", marketId: "SOL/USDC", side: "BUY", notionalUsd: 100 }), null)
})

check("an unknown market quotes null", () => {
  assert.equal(desk.quoteTrade({ kind: "defi_swap", marketId: "DOGE/MOON", side: "BUY", notionalUsd: 100 }), null)
})

check("planTrade returns a refusal with reasons, not null", () => {
  const plan = desk.planTrade(
    {
      kind: "cex_spot",
      marketId: "SOL/USDC",
      side: "BUY",
      notionalUsd: 500,
      exchangeId: "kraken",
      requestedVenue: "live",
      origin: "manual",
      currentExposureUsd: 0,
      credentialValidated: true,
      riskDecision: "reject",
    },
    PERMISSIVE
  )!
  assert.ok(plan, "a blocked plan came back null and could not be rendered")
  assert.equal(plan.rules.decision, "block")
  assert.ok(plan.rules.violations.length > 0)
  assert.equal(plan.executable, false)
})

check("planTrade is never executable while live execution is unwired", () => {
  const plan = desk.planTrade(
    {
      kind: "defi_swap",
      marketId: "USDC/USDT",
      side: "BUY",
      notionalUsd: 100,
      requestedVenue: "live",
      origin: "manual",
      currentExposureUsd: 0,
      credentialValidated: null,
      riskDecision: "approve",
    },
    PERMISSIVE
  )!
  assert.equal(plan.rules.venue, "live", "the rules did not clear a fully-permitted DeFi trade")
  assert.equal(plan.executable, false, "a plan claimed to be executable with no executor")
  assert.ok(plan.executionNote.includes("not wired"))
})

check("the pledge preview scales with approved size, not requested size", () => {
  const plan = desk.planTrade(
    {
      kind: "defi_swap",
      marketId: "SOL/USDC",
      side: "BUY",
      notionalUsd: 100_000,
      requestedVenue: "paper",
      origin: "manual",
      currentExposureUsd: 0,
      credentialValidated: null,
      riskDecision: "approve",
    },
    { ...PERMISSIVE, maxTradeNotionalUsd: 1_000, donationSource: "yield_and_realized_profit", donationRatePct: 50 }
  )!
  assert.equal(plan.rules.approvedNotionalUsd, 1_000)
  // 10% scenario on $1,000 approved = $100 profit, half pledged.
  const tenPct = plan.pledge.scenarios.find((s) => s.profitUsd === 100)!
  assert.ok(tenPct, `expected a $100 profit scenario, got ${JSON.stringify(plan.pledge.scenarios)}`)
  assert.equal(tenPct.donationUsd, 50)
})

check("a yield_only policy says trade profit is retained", () => {
  const plan = desk.planTrade(
    {
      kind: "defi_swap",
      marketId: "SOL/USDC",
      side: "BUY",
      notionalUsd: 1_000,
      requestedVenue: "paper",
      origin: "manual",
      currentExposureUsd: 0,
      credentialValidated: null,
      riskDecision: "approve",
    },
    { ...PERMISSIVE, donationSource: "yield_only" }
  )!
  assert.equal(plan.pledge.permittedBySourcePolicy, false)
  assert.ok(plan.pledge.note.includes("yield only"))
})

// ── Stores ──────────────────────────────────────────────────────────────────

console.log("\n── Stores ──")

check("an unset policy reads as the defaults", () => {
  store.resetAllPolicies()
  assert.deepEqual(store.getPolicy("nobody"), DEFAULT_POLICY)
})

check("an update merges onto the user's current policy", () => {
  store.resetAllPolicies()
  store.updatePolicy("u1", { maxTradeNotionalUsd: 5_000 })
  const { policy } = store.updatePolicy("u1", { donationRatePct: 30 })
  assert.equal(policy.maxTradeNotionalUsd, 5_000, "a second update reset the first")
  assert.equal(policy.donationRatePct, 30)
})

check("policies are per user", () => {
  store.resetAllPolicies()
  store.updatePolicy("u1", { maxTradeNotionalUsd: 5_000 })
  assert.equal(store.getPolicy("u2").maxTradeNotionalUsd, DEFAULT_POLICY.maxTradeNotionalUsd)
})

check("reset returns a user to the defaults", () => {
  store.resetAllPolicies()
  store.updatePolicy("u1", { maxTradeNotionalUsd: 5_000 })
  store.resetPolicy("u1")
  assert.deepEqual(store.getPolicy("u1"), DEFAULT_POLICY)
})

check("the daily total counts only today, in UTC", () => {
  ledger.resetLedger()
  const now = Date.UTC(2026, 11, 10, 12, 0, 0)
  const base = {
    userId: "u1",
    railId: "wallet_direct" as const,
    charityId: "solar-future",
    netUsd: 100,
    feeUsd: 0,
    source: "gift" as const,
    deferred: false,
    correlationId: "c1",
    reference: "sig",
  }
  ledger.record({ ...base, grossUsd: 100, at: now })
  ledger.record({ ...base, grossUsd: 250, at: now - 36 * 3_600_000 })
  assert.equal(ledger.donatedTodayUsd("u1", now), 100, "yesterday's gift counted against today's cap")
})

check("a deferred donation does not spend the daily cap", () => {
  ledger.resetLedger()
  const now = Date.UTC(2026, 11, 10, 12, 0, 0)
  ledger.record({
    userId: "u1", railId: "wallet_direct", charityId: "solar-future",
    grossUsd: 0.4, netUsd: 0.35, feeUsd: 0.05, source: "gift",
    deferred: true, correlationId: "c1", reference: "sig", at: now,
  })
  assert.equal(ledger.donatedTodayUsd("u1", now), 0)
  assert.equal(ledger.deferredBalanceUsd("u1"), 0.4)
})

check("per-rail totals exclude deferred rows", () => {
  ledger.resetLedger()
  const now = Date.UTC(2026, 11, 10, 12, 0, 0)
  const base = {
    userId: "u1", charityId: "solar-future", netUsd: 95, feeUsd: 5,
    source: "gift" as const, correlationId: "c1", reference: "sig", at: now,
  }
  ledger.record({ ...base, railId: "wallet_direct", grossUsd: 100, deferred: false })
  ledger.record({ ...base, railId: "wallet_direct", grossUsd: 100, deferred: true })
  const totals = ledger.totalsByRail("u1")
  assert.equal(totals.length, 1)
  assert.equal(totals[0].count, 1)
  assert.equal(totals[0].grossUsd, 100)
})

check("the ledger is per user", () => {
  ledger.resetLedger()
  const now = Date.UTC(2026, 11, 10, 12, 0, 0)
  ledger.record({
    userId: "u1", railId: "wallet_direct", charityId: "solar-future",
    grossUsd: 100, netUsd: 100, feeUsd: 0, source: "gift",
    deferred: false, correlationId: "c1", reference: "sig", at: now,
  })
  assert.equal(ledger.donatedTodayUsd("u2", now), 0)
  assert.equal(ledger.list("u2").length, 0)
})

check("both in-memory stores say so out loud", () => {
  assert.ok(store.storageNote().toLowerCase().includes("memory"))
  assert.ok(ledger.storageNote().toLowerCase().includes("memory"))
})

console.log("\n" + "=".repeat(60))
console.log(`✅ Passed: ${passed}`)
console.log(`❌ Failed: ${failed}`)
console.log("=".repeat(60))
process.exit(failed > 0 ? 1 : 0)
