#!/usr/bin/env node

/**
 * HTTP surface regression for the per-trade donation prompt.
 *
 *   GET|POST /api/donations/prompts
 *
 * The property worth pinning hardest at the boundary is the cross-module one:
 * **answering a prompt actually opens a bag in the pledge pool**, funded from
 * realized profit and carrying the prompt's correlation id. A prompt that
 * resolves without creating a pledge would look correct in its own response and
 * quietly give the charity nothing.
 *
 * Note on coverage: the prompt window is 24 hours, so the *settlement* of a
 * lapsed prompt at the pledged floor cannot be driven over HTTP without adding
 * API surface purely to make it testable. That path is covered in
 * `prompt-test.ts` instead; here the sweep is checked for its boundary
 * behaviour — that it runs, reports a count, and settles nothing that has not
 * actually lapsed.
 *
 * Usage: SESSION_SECRET=<the server's> node prompt-surface-test.js
 */

const crypto = require("crypto")

const BASE_URL = process.env.BASE_URL || "http://localhost:3000"
const SESSION_SECRET = process.env.SESSION_SECRET || ""
const SESSION_COOKIE = "dp_session"

let passed = 0
let failed = 0

function check(name, ok, detail = "") {
  if (ok) {
    passed++
    console.log(`  ✓ ${name}`)
  } else {
    failed++
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`)
  }
}

async function req(method, path, body, extraHeaders = {}) {
  const res = await fetch(BASE_URL + path, {
    method,
    headers: { "Content-Type": "application/json", ...extraHeaders },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const raw = await res.text()
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    parsed = undefined
  }
  return { status: res.status, body: parsed, raw }
}

function sessionCookie(did) {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
  const now = Math.floor(Date.now() / 1000)
  const header = b({ alg: "HS256", typ: "JWT" })
  const payload = b({
    userId: did, sub: did, iss: "donate-protocol",
    aud: "donate-protocol-session", iat: now, exp: now + 3600,
  })
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(`${header}.${payload}`).digest("base64url")
  return `${SESSION_COOKIE}=${header}.${payload}.${sig}`
}

async function firstVerifiedCharityId() {
  const res = await req("GET", "/api/charities")
  const list = Array.isArray(res.body) ? res.body : (res.body?.charities ?? [])
  return (list.find((c) => c.verified) ?? list[0])?.id ?? null
}

async function run() {
  console.log("❓ Donation Prompt Surface Suite")
  console.log(`Base URL: ${BASE_URL}\n`)

  if (!SESSION_SECRET || SESSION_SECRET.length < 16) {
    console.log("SESSION_SECRET must be set to the server's value to run this suite.")
    process.exit(1)
  }

  const alice = `did:privy:ask-alice-${Date.now().toString(36)}`
  const bob = `did:privy:ask-bob-${Date.now().toString(36)}`
  const cookieA = sessionCookie(alice)
  const cookieB = sessionCookie(bob)
  const charityId = await firstVerifiedCharityId()
  const tradeId = `t_ask_${Date.now().toString(36)}`

  // ── Reading ────────────────────────────────────────────────────────
  console.log("— reading the queue —")
  const pub = await req("GET", "/api/donations/prompts")
  check("GET is public", pub.status === 200, `got ${pub.status}`)
  check("pending and lapsed are separate lists",
    Array.isArray(pub.body?.pending) && Array.isArray(pub.body?.lapsed))
  check("the pledged floor is published", typeof pub.body?.policy?.pledgedMinRatePct === "number")
  check(
    "the floor note states the direction of the rule",
    String(pub.body?.floorNote ?? "").toLowerCase().includes("never less")
  )
  check(
    "the sweep caveat is stated rather than hidden",
    String(pub.body?.sweepNote ?? "").toLowerCase().includes("scheduler")
  )
  check("the storage caveat is stated", String(pub.body?.storage ?? "").length > 20)

  // ── Writes fail closed ─────────────────────────────────────────────
  console.log("\n— writes fail closed —")
  const noSession = await req("POST", "/api/donations/prompts", {
    action: "raise", tradeId, charityId, profitUsd: 1000, basis: "realized",
  })
  check("raising without a session is refused", noSession.status === 401, `got ${noSession.status}`)

  const badAction = await req("POST", "/api/donations/prompts", { action: "nope" }, { Cookie: cookieA })
  check("an unknown action is rejected", badAction.status === 400, `got ${badAction.status}`)

  // ── What cannot raise a question ───────────────────────────────────
  console.log("\n— what cannot be asked about —")
  const noBasis = await req("POST", "/api/donations/prompts",
    { action: "raise", tradeId: `${tradeId}_nb`, charityId, profitUsd: 1000 }, { Cookie: cookieA })
  check("omitting the basis is refused, not treated as realized", noBasis.status === 422, `got ${noBasis.status}`)
  check(
    "and names the invariant",
    (noBasis.body?.violations ?? []).some((v) => v.code === "prompt_requires_realized_profit")
  )

  const expectedBasis = await req("POST", "/api/donations/prompts",
    { action: "raise", tradeId: `${tradeId}_eb`, charityId, profitUsd: 1000, basis: "expected" }, { Cookie: cookieA })
  check("an expected basis is refused", expectedBasis.status === 422)

  const loss = await req("POST", "/api/donations/prompts",
    { action: "raise", tradeId: `${tradeId}_loss`, charityId, profitUsd: -500, basis: "realized" }, { Cookie: cookieA })
  check("a losing trade raises nothing", loss.status === 422, `got ${loss.status}`)
  check(
    "and says a loss is never donated",
    (loss.body?.violations ?? []).some((v) => v.detail.toLowerCase().includes("never donated"))
  )

  const noTrade = await req("POST", "/api/donations/prompts",
    { action: "raise", charityId, profitUsd: 1000, basis: "realized" }, { Cookie: cookieA })
  check("a prompt must name its trade", noTrade.status === 400, `got ${noTrade.status}`)

  const badCharity = await req("POST", "/api/donations/prompts",
    { action: "raise", tradeId: `${tradeId}_bc`, charityId: "nope", profitUsd: 1000, basis: "realized" },
    { Cookie: cookieA })
  check("an unknown charity is rejected", badCharity.status === 400)

  // ── Raising for real ───────────────────────────────────────────────
  console.log("\n— the question —")
  const raised = await req("POST", "/api/donations/prompts",
    { action: "raise", tradeId, charityId, profitUsd: 10_000, basis: "realized" }, { Cookie: cookieA })
  check("a profitable closed trade raises a prompt", raised.status === 200, `got ${raised.status}`)
  const promptId = raised.body?.prompt?.id
  check("it starts open", raised.body?.prompt?.state === "open")
  check("choices are frozen into it", (raised.body?.prompt?.choices ?? []).length > 0)
  check("it carries a deadline", (raised.body?.prompt?.msUntilExpiry ?? 0) > 0)
  check("and it is not expired yet", raised.body?.prompt?.expired === false)

  const twice = await req("POST", "/api/donations/prompts",
    { action: "raise", tradeId, charityId, profitUsd: 10_000, basis: "realized" }, { Cookie: cookieA })
  check("one closed trade asks once", twice.status === 422, `got ${twice.status}`)
  check(
    "and the invariant is named",
    (twice.body?.violations ?? []).some((v) => v.code === "one_prompt_per_trade")
  )

  // ── Answering, and the bag it opens ───────────────────────────────
  console.log("\n— answering opens a bag —")
  const before = await req("GET", "/api/donations/pledges", undefined, { Cookie: cookieA })
  const pledgedBefore = before.body?.totals?.pledgedUsd ?? 0

  const answered = await req("POST", "/api/donations/prompts",
    { action: "answer", promptId, ratePct: 25 }, { Cookie: cookieA })
  check("answering succeeds", answered.status === 200, `got ${answered.status}`)
  check("the rate is honoured", answered.body?.prompt?.chosenRatePct === 25)
  check("the amount follows", answered.body?.prompt?.pledgeUsd === 2_500)
  check("the trader is recorded as the decider", answered.body?.prompt?.resolvedBy === "trader")
  check("a pledge id comes back", typeof answered.body?.pledgeId === "string")

  const after = await req("GET", "/api/donations/pledges", undefined, { Cookie: cookieA })
  check(
    "and the bag really exists in the pool",
    (after.body?.totals?.pledgedUsd ?? 0) === pledgedBefore + 2_500,
    `${after.body?.totals?.pledgedUsd} vs ${pledgedBefore + 2500}`
  )
  const bag = (after.body?.pledges ?? []).find((p) => p.id === answered.body?.pledgeId)
  check("funded from realized profit", bag?.source === "realized_profit")
  check("attributed to the originating trade", bag?.originTradeId === tradeId)
  check("and it is not reported as donated", bag?.countsAsDonated === false)

  const answerAgain = await req("POST", "/api/donations/prompts",
    { action: "answer", promptId, ratePct: 50 }, { Cookie: cookieA })
  check("answering twice is refused", answerAgain.status === 422, `got ${answerAgain.status}`)

  // ── The floor cannot be undercut ──────────────────────────────────
  console.log("\n— you cannot answer below your pledge —")
  const lowTrade = `${tradeId}_low`
  const lowRaise = await req("POST", "/api/donations/prompts",
    { action: "raise", tradeId: lowTrade, charityId, profitUsd: 1_000, basis: "realized" }, { Cookie: cookieA })
  const floor = lowRaise.body?.prompt?.floorRatePct ?? 10
  const lowAnswer = await req("POST", "/api/donations/prompts",
    { action: "answer", promptId: lowRaise.body?.prompt?.id, ratePct: 0 }, { Cookie: cookieA })
  check("answering zero is accepted but raised to the floor",
    lowAnswer.body?.prompt?.chosenRatePct === floor, `got ${lowAnswer.body?.prompt?.chosenRatePct}`)
  check("so the charity still gets something", (lowAnswer.body?.prompt?.pledgeUsd ?? 0) > 0)
  check(
    "and the raise is reported",
    (lowAnswer.body?.violations ?? []).some((v) => v.code === "raised_to_pledged_minimum")
  )

  // ── Sweep boundary ─────────────────────────────────────────────────
  console.log("\n— the sweep —")
  const sweep = await req("POST", "/api/donations/prompts", { action: "sweep" }, { Cookie: cookieA })
  check("a sweep runs", sweep.status === 200, `got ${sweep.status}`)
  check("and reports what it settled", typeof sweep.body?.swept === "number")
  check("nothing has lapsed yet, so it settles nothing", sweep.body?.swept === 0, `got ${sweep.body?.swept}`)
  check("the caveat rides along", String(sweep.body?.sweepNote ?? "").length > 20)

  const stillOpen = await req("GET", "/api/donations/prompts", undefined, { Cookie: cookieA })
  check("a sweep does not close an un-lapsed prompt",
    (stillOpen.body?.pending ?? []).length === 0 ||
    (stillOpen.body?.pending ?? []).every((p) => p.state === "open"))

  // ── Scoping ────────────────────────────────────────────────────────
  console.log("\n— one trader's question is not another's —")
  const bobSees = await req("GET", "/api/donations/prompts", undefined, { Cookie: cookieB })
  check("Bob sees none of Alice's prompts",
    !(bobSees.body?.prompts ?? []).some((p) => p.userId === alice))

  const bobAnswers = await req("POST", "/api/donations/prompts",
    { action: "answer", promptId, ratePct: 100 }, { Cookie: cookieB })
  check("Bob cannot answer Alice's prompt", bobAnswers.status === 404, `got ${bobAnswers.status}`)
  check(
    "and gets the same answer as for one that does not exist",
    (await req("POST", "/api/donations/prompts",
      { action: "answer", promptId: "ask_nope", ratePct: 10 }, { Cookie: cookieB })).status === 404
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
