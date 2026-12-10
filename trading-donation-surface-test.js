#!/usr/bin/env node
/**
 * Trading and donation surface — HTTP regression.
 *
 * Covers the four routes added for the trade desk, the donation rails, the base
 * rulebook and the MCP connection point. The properties asserted here are the
 * ones only observable at the HTTP boundary:
 *
 *   - the rulebook is readable without an account but only changeable with one
 *   - a donation cannot be written to the ledger without a session, because the
 *     ledger is what the daily cap is checked against
 *   - no quote, plan or receipt ever reports a live venue in a build where no
 *     executor exists
 *   - a caller cannot relabel a donation's funding source to slip past policy
 *   - the MCP descriptor says no tool can move funds, and leaks nothing
 *
 * Unit-level rule behaviour lives in trading-rules-test.ts; this suite is about
 * what the wire does with it. The two are complements, not duplicates.
 *
 * Usage: BASE_URL=http://localhost:3000 SESSION_SECRET=... node trading-donation-surface-test.js
 */

const crypto = require("crypto")

const BASE_URL = process.env.BASE_URL || "http://localhost:3000"
const SESSION_SECRET = process.env.SESSION_SECRET
const SESSION_COOKIE = "dp_session"

let passed = 0
let failed = 0

function check(name, cond, detail = "") {
  if (cond) {
    console.log(`✅ ${name}`)
    passed++
  } else {
    console.log(`❌ ${name}${detail ? ` — ${detail}` : ""}`)
    failed++
  }
}

async function req(method, path, body, extraHeaders = {}) {
  const res = await fetch(BASE_URL + path, {
    method,
    headers: { "Content-Type": "application/json", ...extraHeaders },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const raw = await res.text()
  let parsed = null
  try {
    parsed = JSON.parse(raw)
  } catch {}
  return { status: res.status, body: parsed, raw }
}

/** Mint a session cookie the server will accept, the way the app's own does. */
function sessionCookie(did) {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
  const now = Math.floor(Date.now() / 1000)
  const header = b({ alg: "HS256", typ: "JWT" })
  const payload = b({
    userId: did,
    sub: did,
    iss: "donate-protocol",
    aud: "donate-protocol-session",
    iat: now,
    exp: now + 3600,
  })
  const sig = crypto
    .createHmac("sha256", SESSION_SECRET)
    .update(`${header}.${payload}`)
    .digest("base64url")
  return `${SESSION_COOKIE}=${header}.${payload}.${sig}`
}

async function run() {
  console.log("⚖️  Trading & Donation Surface Suite")
  console.log(`Base URL: ${BASE_URL}\n`)

  if (!SESSION_SECRET || SESSION_SECRET.length < 16) {
    console.log("SESSION_SECRET must be set to the server's value to run this suite.")
    process.exit(1)
  }

  // Unique per run so the daily cap and ledger start clean even across reruns
  // against a long-lived server.
  const alice = `did:privy:alice-${Date.now().toString(36)}`
  const bob = `did:privy:bob-${Date.now().toString(36)}`
  const cookieA = sessionCookie(alice)
  const cookieB = sessionCookie(bob)

  // ── Rulebook: readable by anyone ─────────────────────────────────
  console.log("— rulebook —")
  const anonRules = await req("GET", "/api/rules")
  check("GET /api/rules needs no session", anonRules.status === 200, `got ${anonRules.status}`)
  check(
    "the rulebook lists the invariants",
    Array.isArray(anonRules.body?.invariants) && anonRules.body.invariants.length >= 7,
    `got ${anonRules.body?.invariants?.length}`
  )
  check(
    "the principal invariant is published",
    anonRules.raw.includes("managed_principal_never_donated")
  )
  check(
    "every invariant carries the reason it is one",
    (anonRules.body?.invariants ?? []).every((i) => i.why && i.why.length > 20)
  )
  check(
    "the default policy is paper-only",
    anonRules.body?.policy?.liveTradingEnabled === false,
    JSON.stringify(anonRules.body?.policy?.liveTradingEnabled)
  )
  check(
    "the bounds a form must respect are published",
    typeof anonRules.body?.bounds?.donationRatePct?.max === "number"
  )

  // ── Rulebook: writable only with a session ───────────────────────
  const anonPut = await req("PUT", "/api/rules", { maxTradeNotionalUsd: 999_999 })
  check("PUT /api/rules without a session is 401", anonPut.status === 401, `got ${anonPut.status}`)
  const anonDelete = await req("DELETE", "/api/rules")
  check("DELETE /api/rules without a session is 401", anonDelete.status === 401, `got ${anonDelete.status}`)

  const afterAnon = await req("GET", "/api/rules")
  check(
    "the refused PUT changed nothing",
    afterAnon.body?.policy?.maxTradeNotionalUsd !== 999_999,
    `cap is now ${afterAnon.body?.policy?.maxTradeNotionalUsd}`
  )

  const put = await req("PUT", "/api/rules", { maxTradeNotionalUsd: 4_000 }, { Cookie: cookieA })
  check("PUT with a session succeeds", put.status === 200, `got ${put.status}`)
  check("the update took", put.body?.policy?.maxTradeNotionalUsd === 4_000)

  const clamped = await req("PUT", "/api/rules", { donationRatePct: 150 }, { Cookie: cookieA })
  check("an out-of-bounds rate is clamped", clamped.body?.policy?.donationRatePct === 100)
  check(
    "the clamp is reported, not silent",
    (clamped.body?.corrections ?? []).some((c) => c.field === "donationRatePct"),
    JSON.stringify(clamped.body?.corrections)
  )
  check(
    "a partial update preserves the earlier field",
    clamped.body?.policy?.maxTradeNotionalUsd === 4_000,
    `cap is ${clamped.body?.policy?.maxTradeNotionalUsd}`
  )

  const bobRules = await req("GET", "/api/rules", undefined, { Cookie: cookieB })
  check(
    "one user's policy does not leak into another's",
    bobRules.body?.policy?.maxTradeNotionalUsd !== 4_000,
    `bob sees ${bobRules.body?.policy?.maxTradeNotionalUsd}`
  )

  // ── Trade quoting ────────────────────────────────────────────────
  console.log("\n— trade desk —")
  const markets = await req("GET", "/api/trade/quote")
  check("GET /api/trade/quote lists markets", (markets.body?.markets ?? []).length >= 5)
  check("the desk does not claim live execution", markets.body?.liveExecutionWired === false)

  const defi = await req("POST", "/api/trade/quote", {
    kind: "defi_swap",
    marketId: "SOL/USDC",
    side: "BUY",
    notionalUsd: 2_500,
    requestedVenue: "live",
  })
  check("a DeFi quote succeeds", defi.status === 200, `got ${defi.status}`)
  check(
    "a quote routes to paper even when live is requested",
    defi.body?.plan?.rules?.venue === "paper",
    `got ${defi.body?.plan?.rules?.venue}`
  )
  check("a quote is never executable here", defi.body?.plan?.executable === false)
  check(
    "the quote explains why it is not executable",
    String(defi.body?.plan?.executionNote ?? "").length > 20
  )
  check(
    "the cost breakdown is in basis points",
    typeof defi.body?.plan?.quote?.totalCostBps === "number" && defi.body.plan.quote.totalCostBps > 0
  )
  check(
    "the venue comparison prices more than one venue",
    (defi.body?.comparison ?? []).length >= 2,
    `got ${defi.body?.comparison?.length}`
  )
  check(
    "the comparison is sorted cheapest first",
    (defi.body?.comparison ?? []).every(
      (q, i, arr) => i === 0 || arr[i - 1].totalCostBps <= q.totalCostBps
    )
  )
  check(
    "the pledge preview is attached to the trade",
    typeof defi.body?.plan?.pledge?.ratePct === "number" &&
      Array.isArray(defi.body?.plan?.pledge?.scenarios)
  )

  const badMarket = await req("POST", "/api/trade/quote", {
    kind: "defi_swap",
    marketId: "DOGE/MOON",
    side: "BUY",
    notionalUsd: 100,
  })
  check("an unknown market is 400", badMarket.status === 400, `got ${badMarket.status}`)
  check("the error names the known markets", Array.isArray(badMarket.body?.markets))

  const cexNoExchange = await req("POST", "/api/trade/quote", {
    kind: "cex_spot",
    marketId: "SOL/USDC",
    side: "BUY",
    notionalUsd: 100,
  })
  check(
    "a cex quote with no exchange is refused, not defaulted",
    cexNoExchange.status === 400,
    `got ${cexNoExchange.status}`
  )

  const badSize = await req("POST", "/api/trade/quote", {
    kind: "defi_swap",
    marketId: "SOL/USDC",
    side: "BUY",
    notionalUsd: -5,
  })
  check("a negative notional is 400", badSize.status === 400, `got ${badSize.status}`)

  const alertQuote = await req("POST", "/api/trade/quote", {
    kind: "defi_swap",
    marketId: "SOL/USDC",
    side: "BUY",
    notionalUsd: 500,
    origin: "tradingview_alert",
  })
  check(
    "an un-assessed alert is blocked at the rulebook",
    alertQuote.body?.plan?.rules?.decision === "block",
    `got ${alertQuote.body?.plan?.rules?.decision}`
  )
  check(
    "the block names the alert invariant",
    (alertQuote.body?.plan?.rules?.violations ?? []).some(
      (v) => v.code === "no_direct_alert_execution"
    )
  )

  // ── Donation rails ───────────────────────────────────────────────
  console.log("\n— donation rails —")
  const rails = await req("GET", "/api/donations/rails?amountUsd=250")
  check("GET /api/donations/rails needs no session", rails.status === 200, `got ${rails.status}`)
  check("there is more than one way to donate", (rails.body?.rails ?? []).length >= 5)
  check("settlement is declared simulated", rails.body?.settlement === "simulated")
  check(
    "the ranking is sorted by what the charity receives",
    (rails.body?.ranked ?? []).every(
      (q, i, arr) => i === 0 || arr[i - 1].netToCharityUsd >= q.netToCharityUsd
    )
  )
  check(
    "a rail the policy has not enabled is explained, not hidden",
    (rails.body?.rails ?? []).some((r) => r.enabled === false),
    "every rail reported enabled"
  )
  check(
    "each rail states its trade-off",
    (rails.body?.rails ?? []).every((r) => String(r.rail?.tradeoff ?? "").length > 20)
  )

  // Fee shape: a flat fee ruins a small gift and vanishes on a large one.
  const small = await req("GET", "/api/donations/rails?amountUsd=10&exchangeId=coinbase")
  const large = await req("GET", "/api/donations/rails?amountUsd=100000&exchangeId=coinbase")
  const smallWithdraw = (small.body?.ranked ?? []).find((q) => q.railId === "exchange_withdraw")
  const largeWithdraw = (large.body?.ranked ?? []).find((q) => q.railId === "exchange_withdraw")
  check(
    "a flat exchange fee is a heavy share of a small gift",
    smallWithdraw?.feeSharePct > 10,
    `got ${smallWithdraw?.feeSharePct}%`
  )
  check(
    "the same fee is negligible on a large one",
    largeWithdraw?.feeSharePct < 0.1,
    `got ${largeWithdraw?.feeSharePct}%`
  )
  check("the heavy share is warned about", Boolean(smallWithdraw?.warning))

  const anonDonate = await req("POST", "/api/donations/rails", {
    railId: "wallet_direct",
    amountUsd: 50,
    charityId: "solar-future",
  })
  check(
    "POST /api/donations/rails without a session is 401",
    anonDonate.status === 401,
    `got ${anonDonate.status}`
  )

  // Enable a rail and give through it.
  await req(
    "PUT",
    "/api/rules",
    { allowedRails: ["wallet_direct", "yield_stream"], maxDailyDonationUsd: 500, minDonationUsd: 5 },
    { Cookie: cookieA }
  )

  const give = await req(
    "POST",
    "/api/donations/rails",
    { railId: "wallet_direct", amountUsd: 100, charityId: "solar-future" },
    { Cookie: cookieA }
  )
  check("a permitted donation succeeds", give.status === 200 && give.body?.ok === true, `got ${give.status}`)
  check("the receipt says settlement was simulated", give.body?.settled === "simulated")
  check("the receipt carries a correlation id", String(give.body?.receipt?.correlationId ?? "").length > 5)
  check(
    "the receipt nets out the fee",
    give.body?.receipt?.netUsd < give.body?.receipt?.grossUsd,
    JSON.stringify({ net: give.body?.receipt?.netUsd, gross: give.body?.receipt?.grossUsd })
  )
  check("the daily total moved", give.body?.donatedTodayUsd >= 100, `got ${give.body?.donatedTodayUsd}`)

  const disabledRail = await req(
    "POST",
    "/api/donations/rails",
    { railId: "trade_skim", amountUsd: 10, charityId: "solar-future" },
    { Cookie: cookieA }
  )
  check(
    "a disabled rail is 422, not 400",
    disabledRail.status === 422,
    `got ${disabledRail.status}`
  )
  check(
    "the refusal names the rule",
    (disabledRail.body?.verdict?.violations ?? []).some((v) => v.code === "rail_not_enabled")
  )

  // A caller cannot relabel the funding source to dodge the source policy.
  const relabel = await req(
    "POST",
    "/api/donations/rails",
    { railId: "yield_stream", amountUsd: 10, charityId: "solar-future", source: "gift" },
    { Cookie: cookieA }
  )
  check(
    "a submitted source does not override the rail's own",
    relabel.status === 200 ? relabel.body?.receipt?.source === "yield" : true,
    `got ${relabel.body?.receipt?.source}`
  )

  const unverified = await req(
    "POST",
    "/api/donations/rails",
    { railId: "wallet_direct", amountUsd: 10, charityId: "not-a-real-charity" },
    { Cookie: cookieA }
  )
  check("an unknown charity is 400", unverified.status === 400, `got ${unverified.status}`)

  const overCap = await req(
    "POST",
    "/api/donations/rails",
    { railId: "wallet_direct", amountUsd: 10_000, charityId: "solar-future" },
    { Cookie: cookieA }
  )
  check(
    "a donation over the daily cap is reduced, not refused",
    overCap.status === 200 && overCap.body?.verdict?.decision === "allow_reduced",
    `got ${overCap.status} / ${overCap.body?.verdict?.decision}`
  )
  check(
    "the reduction lands on the remaining headroom",
    overCap.body?.receipt?.grossUsd <= 400,
    `got ${overCap.body?.receipt?.grossUsd}`
  )

  const capped = await req(
    "POST",
    "/api/donations/rails",
    { railId: "wallet_direct", amountUsd: 50, charityId: "solar-future" },
    { Cookie: cookieA }
  )
  check(
    "once the cap is reached the next donation is refused",
    capped.status === 422,
    `got ${capped.status}`
  )
  check(
    "the refusal names the cap",
    (capped.body?.verdict?.violations ?? []).some((v) => v.code === "daily_donation_cap")
  )

  const bobRails = await req("GET", "/api/donations/rails", undefined, { Cookie: cookieB })
  check(
    "one user's donations do not count against another's cap",
    bobRails.body?.donatedTodayUsd === 0,
    `bob has donated ${bobRails.body?.donatedTodayUsd}`
  )

  // Dust floor: real, but deferred rather than refused.
  await req("PUT", "/api/rules", { minDonationUsd: 100, maxDailyDonationUsd: 5_000 }, { Cookie: cookieB })
  await req("PUT", "/api/rules", { allowedRails: ["wallet_direct"] }, { Cookie: cookieB })
  const dust = await req(
    "POST",
    "/api/donations/rails",
    { railId: "wallet_direct", amountUsd: 1, charityId: "solar-future" },
    { Cookie: cookieB }
  )
  check("a sub-floor gift is accepted, not refused", dust.status === 200, `got ${dust.status}`)
  check("a sub-floor gift is marked deferred", dust.body?.receipt?.deferred === true)
  check(
    "a deferred gift does not spend the cap",
    dust.body?.donatedTodayUsd === 0,
    `got ${dust.body?.donatedTodayUsd}`
  )

  // ── MCP connection point ─────────────────────────────────────────
  console.log("\n— MCP connection point —")
  const mcp = await req("GET", "/api/mcp")
  check("GET /api/mcp succeeds", mcp.status === 200, `got ${mcp.status}`)
  check("no tool can move funds", mcp.body?.capabilities?.canMoveFunds === false)
  check("live execution is not claimed", mcp.body?.capabilities?.liveExecutionWired === false)
  check(
    "no tool is declared as moving funds",
    Object.values(mcp.body?.capabilities?.writesByTool ?? {}).every((w) => w !== "funds")
  )
  check("the tool count matches the catalog", mcp.body?.toolCount === (mcp.body?.tools ?? []).length)
  check("the catalog is non-trivial", (mcp.body?.tools ?? []).length >= 20, `got ${mcp.body?.tools?.length}`)
  check(
    "every tool declares what it changes",
    (mcp.body?.tools ?? []).every((t) => ["none", "ledger", "funds"].includes(t.writes))
  )
  check(
    "the rules tools are advertised",
    ["get_trading_donation_rules", "check_donation_rules", "check_trade_rules"].every((n) =>
      (mcp.body?.tools ?? []).some((t) => t.name === n)
    )
  )
  check(
    "the donation rail tools are advertised",
    ["list_donation_rails", "quote_donation", "compare_donation_rails"].every((n) =>
      (mcp.body?.tools ?? []).some((t) => t.name === n)
    )
  )
  check(
    "the trade tools are advertised",
    ["quote_trade", "compare_trade_venues"].every((n) =>
      (mcp.body?.tools ?? []).some((t) => t.name === n)
    )
  )
  check("both transports are described", (mcp.body?.transports ?? []).length === 2)
  check(
    "each transport ships a paste-ready client config",
    (mcp.body?.transports ?? []).every((t) => t.clientConfig && typeof t.clientConfig === "object")
  )
  check(
    "the unauthenticated posture is stated with what would change it",
    mcp.body?.authentication?.required === false &&
      String(mcp.body?.authentication?.note ?? "").length > 40
  )
  check("the rails are published for agents", (mcp.body?.context?.donationRails ?? []).length >= 5)
  check("the invariants are published for agents", (mcp.body?.context?.invariants ?? []).length >= 7)
  check(
    "the descriptor leaks no policy or credential detail",
    !mcp.raw.includes("maxTradeNotionalUsd") && !mcp.raw.includes("fingerprint"),
    "a user-specific field appeared in the public descriptor"
  )

  console.log("\n" + "=".repeat(60))
  console.log(`✅ Passed: ${passed}`)
  console.log(`❌ Failed: ${failed}`)
  console.log("=".repeat(60))
  process.exit(failed > 0 ? 1 : 0)
}

run().catch((e) => {
  console.error("suite crashed:", e)
  process.exit(1)
})
