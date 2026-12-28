#!/usr/bin/env node --experimental-strip-types

/**
 * Unit tests for the stable ramp's pure layer.
 *
 * Three properties carry real consequences and are pinned hardest:
 *
 * 1. The Arc same-asset guard. On Arc the native gas asset IS USDC, so a
 *    USDC <-> NATIVE pair is a no-op. It must be refused *before* anything is
 *    estimated, because a router can return a plausible quote and a fee for an
 *    exchange that does nothing.
 * 2. Slippage clamping. Derived tolerance must never fall below the floor
 *    (where ordinary volatility fails every swap) or above the ceiling (where
 *    sandwiching becomes profitable), whatever the modelled impact says.
 * 3. Stable-only destinations. A ramp that settles into a volatile asset is a
 *    trade wearing a ramp's name, and would bypass the trade desk's rules.
 */

import {
  adapterFor,
  isArcSameAssetNoOp,
  isStableTarget,
  LARGE_TRADE_USD,
  rampLegsFor,
  recommendedSlippageBps,
  SLIPPAGE_CEILING_BPS,
  SLIPPAGE_FLOOR_BPS,
  validateRampLeg,
} from "@/lib/ramp/stable-ramp"
import { buildRampSchedule, DEFAULT_RAMP } from "@/lib/charity-ramp"

let passed = 0
let failed = 0

function check(name: string, cond: boolean, detail?: string) {
  if (cond) passed += 1
  else {
    failed += 1
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`)
  }
}

// ── 1. Arc same-asset guard ────────────────────────────────────────────────
const ARC_USDC = "0x3600000000000000000000000000000000000000"
check("Arc USDC->NATIVE is a no-op", isArcSameAssetNoOp("Arc", "USDC", "NATIVE"))
check("Arc NATIVE->USDC is a no-op", isArcSameAssetNoOp("Arc", "NATIVE", "USDC"))
check("Arc testnet behaves the same", isArcSameAssetNoOp("Arc_Testnet", "USDC", "NATIVE"))
check("Arc contract address form caught", isArcSameAssetNoOp("Arc", ARC_USDC, "NATIVE"))
check("Arc case-insensitive", isArcSameAssetNoOp("Arc", "usdc", "native"))
check("Arc USDC->EURC is a real swap", !isArcSameAssetNoOp("Arc", "USDC", "EURC"))
check("Base USDC->NATIVE is a real swap", !isArcSameAssetNoOp("Base", "USDC", "NATIVE"))

// The guard must fire through validation, before any estimate could run.
const arcLeg = validateRampLeg({
  chain: "Arc", tokenIn: "NATIVE", tokenOut: "USDC", amountIn: "10", sizeUsd: 10,
})
check("Arc no-op refused by validation", arcLeg.ok === false)
check("Arc refusal names the reason",
  arcLeg.ok === false && arcLeg.reason === "arc_same_asset",
  arcLeg.ok === false ? arcLeg.reason : "leg unexpectedly valid")

// ── 2. Slippage derivation and clamping ────────────────────────────────────
const tiny = recommendedSlippageBps(1, true)
const huge = recommendedSlippageBps(500_000_000, false)
check("tiny stable trade is not below the floor", tiny >= SLIPPAGE_FLOOR_BPS, `${tiny}`)
check("huge volatile trade is not above the ceiling", huge <= SLIPPAGE_CEILING_BPS, `${huge}`)
check("volatile needs more room than stable at equal size",
  recommendedSlippageBps(100_000, false) >= recommendedSlippageBps(100_000, true))
check("bigger size never loosens tolerance",
  recommendedSlippageBps(1_000_000, false) >= recommendedSlippageBps(1_000, false))
check("headroom is added on top of modelled impact",
  recommendedSlippageBps(1, true, 50) > recommendedSlippageBps(1, true, 0))
check("every derived value stays inside the clamp",
  [0.01, 1, 100, 10_000, 1e9].every((n) => {
    const bps = recommendedSlippageBps(n, false)
    return bps >= SLIPPAGE_FLOOR_BPS && bps <= SLIPPAGE_CEILING_BPS
  }))

// ── 3. Destination must be a stablecoin ────────────────────────────────────
check("USDC is a stable target", isStableTarget("USDC"))
check("WBTC is not a stable target", !isStableTarget("WBTC"))
const volatile = validateRampLeg({
  chain: "Base", tokenIn: "USDC", tokenOut: "WBTC", amountIn: "10", sizeUsd: 10,
})
check("ramping into a volatile asset is refused",
  volatile.ok === false && volatile.reason === "target_not_stable")

// ── Input validation ───────────────────────────────────────────────────────
for (const [label, amount, reason] of [
  ["negative amount", "-5", "amount_not_positive"],
  ["zero amount", "0", "amount_not_positive"],
  ["non-numeric amount", "abc", "amount_not_finite"],
] as const) {
  const r = validateRampLeg({ chain: "Base", tokenIn: "WETH", tokenOut: "USDC", amountIn: amount, sizeUsd: 1 })
  check(`${label} refused`, r.ok === false && r.reason === reason)
}
const badChain = validateRampLeg({
  chain: "Bitcoin", tokenIn: "WETH", tokenOut: "USDC", amountIn: "1", sizeUsd: 1,
})
check("unsupported chain refused", badChain.ok === false && badChain.reason === "unsupported_chain")
const same = validateRampLeg({
  chain: "Base", tokenIn: "USDC", tokenOut: "USDC", amountIn: "1", sizeUsd: 1,
})
check("same token in and out refused", same.ok === false && same.reason === "same_token")

// ── Adapter routing ────────────────────────────────────────────────────────
check("Solana routes to the solana adapter", adapterFor("Solana") === "solana")
check("Base routes to the viem adapter", adapterFor("Base") === "viem")
check("Arc routes to the viem adapter", adapterFor("Arc") === "viem")

// ── Large-amount flag ──────────────────────────────────────────────────────
const small = validateRampLeg({ chain: "Base", tokenIn: "WETH", tokenOut: "USDC", amountIn: "10", sizeUsd: 10 })
const big = validateRampLeg({
  chain: "Base", tokenIn: "WETH", tokenOut: "USDC",
  amountIn: "5000", sizeUsd: LARGE_TRADE_USD + 1,
})
check("small trade is not flagged", small.ok === true && small.large === false)
check("trade over the threshold is flagged", big.ok === true && big.large === true)

// ── Planner integration ────────────────────────────────────────────────────
const schedule = buildRampSchedule(DEFAULT_RAMP)
const legs = rampLegsFor(DEFAULT_RAMP, schedule, "Base", "EURC")
check("one leg per planned tranche", legs.length === schedule.length, `${legs.length} vs ${schedule.length}`)
check("every planned leg validates", legs.every((l) => l.ok === true))
check("leg amounts match the planned tranche sizes",
  legs.every((l, i) => l.ok === true && Number(l.amountIn) === Number(schedule[i].sizeUsd.toFixed(2))))
check("each leg carries its own derived slippage",
  legs.every((l) => l.ok === true && l.slippageBps >= SLIPPAGE_FLOOR_BPS && l.slippageBps <= SLIPPAGE_CEILING_BPS))

// DEFAULT_RAMP's source is USDC, so ramping it "into" USDC is not an exchange.
// Every leg must refuse rather than quietly emitting a zero-value swap, which
// would still pay an aggregator fee for moving nothing.
const noOpLegs = rampLegsFor(DEFAULT_RAMP, schedule, "Base", "USDC")
check("ramping a token into itself refuses every leg",
  noOpLegs.length === schedule.length &&
  noOpLegs.every((l) => l.ok === false && l.reason === "same_token"))

console.log(`\n✅ Passed: ${passed}`)
console.log(`❌ Failed: ${failed}`)
process.exit(failed === 0 ? 0 : 1)
