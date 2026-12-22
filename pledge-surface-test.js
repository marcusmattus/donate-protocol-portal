#!/usr/bin/env node

/**
 * HTTP surface regression for the pledge pool route.
 *
 *   GET|POST /api/donations/pledges
 *
 * The properties worth pinning at the boundary are the ones a caller could
 * otherwise talk the server out of: that the response hands back no single
 * "donated" figure, that funding refuses principal and gifts whatever the body
 * claims, that a bag belonging to someone else is indistinguishable from one
 * that does not exist, and that the lifecycle cannot skip the lock.
 *
 * Usage: SESSION_SECRET=<the server's> node pledge-surface-test.js
 *        (server on $BASE_URL, default :3000)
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
    userId: did,
    sub: did,
    iss: "donate-protocol",
    aud: "donate-protocol-session",
    iat: now,
    exp: now + 3600,
  })
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(`${header}.${payload}`).digest("base64url")
  return `${SESSION_COOKIE}=${header}.${payload}.${sig}`
}

function forgedCookie(did) {
  const real = sessionCookie(did).replace(`${SESSION_COOKIE}=`, "")
  const [h, p] = real.split(".")
  const sig = crypto.createHmac("sha256", "not-the-servers-key").update(`${h}.${p}`).digest("base64url")
  return `${SESSION_COOKIE}=${h}.${p}.${sig}`
}

async function firstVerifiedCharityId() {
  const res = await req("GET", "/api/charities")
  const list = Array.isArray(res.body) ? res.body : (res.body?.charities ?? [])
  const verified = list.find((c) => c.verified) ?? list[0]
  return verified?.id ?? null
}

async function run() {
  console.log("🪙  Pledge Pool Surface Suite")
  console.log(`Base URL: ${BASE_URL}\n`)

  if (!SESSION_SECRET || SESSION_SECRET.length < 16) {
    console.log("SESSION_SECRET must be set to the server's value to run this suite.")
    process.exit(1)
  }

  const alice = `did:privy:pledge-alice-${Date.now().toString(36)}`
  const bob = `did:privy:pledge-bob-${Date.now().toString(36)}`
  const cookieA = sessionCookie(alice)
  const cookieB = sessionCookie(bob)
  const charityId = await firstVerifiedCharityId()

  // ── Reading ────────────────────────────────────────────────────────
  console.log("— reading the pool —")
  const pub = await req("GET", "/api/donations/pledges")
  check("GET is public", pub.status === 200, `got ${pub.status}`)
  check("totals are split by state", typeof pub.body?.totals?.pledgedUsd === "number" &&
    typeof pub.body?.totals?.lockedUsd === "number" &&
    typeof pub.body?.totals?.settledUsd === "number")
  check(
    "there is no single 'donated' total to misreport",
    !Object.keys(pub.body?.totals ?? {}).some((k) => /donated|totalGiven|given/i.test(k)),
    `keys: ${Object.keys(pub.body?.totals ?? {}).join(",")}`
  )
  check(
    "the reporting rule is stated in the response",
    String(pub.body?.reporting ?? "").toLowerCase().includes("settled")
  )
  check(
    "the simulated outcome source is declared, not implied",
    pub.body?.outcomeSource === "client_supplied_simulation"
  )
  check("the in-memory storage caveat is stated", String(pub.body?.storage ?? "").length > 20)

  // ── Writes fail closed ─────────────────────────────────────────────
  console.log("\n— writes fail closed —")
  const noSession = await req("POST", "/api/donations/pledges", {
    action: "fund",
    charityId,
    amountUsd: 100,
  })
  check("funding without a session is refused", noSession.status === 401, `got ${noSession.status}`)

  const forged = await req(
    "POST",
    "/api/donations/pledges",
    { action: "fund", charityId, amountUsd: 100 },
    { Cookie: forgedCookie(alice) }
  )
  check("a forged cookie cannot fund", forged.status === 401, `got ${forged.status}`)

  const badAction = await req("POST", "/api/donations/pledges", { action: "liquidate" }, { Cookie: cookieA })
  check("an unknown action is rejected", badAction.status === 400, `got ${badAction.status}`)

  // ── Funding invariants hold at the boundary ────────────────────────
  console.log("\n— what the boundary refuses to fund —")
  const principal = await req(
    "POST",
    "/api/donations/pledges",
    { action: "fund", charityId, amountUsd: 100, source: "managed_principal" },
    { Cookie: cookieA }
  )
  check("principal cannot fund a pledge over HTTP", principal.status === 422, `got ${principal.status}`)
  check(
    "and the invariant is named",
    (principal.body?.violations ?? []).some((v) => v.code === "managed_principal_never_donated")
  )

  const gift = await req(
    "POST",
    "/api/donations/pledges",
    { action: "fund", charityId, amountUsd: 100, source: "gift" },
    { Cookie: cookieA }
  )
  check("a gift cannot be staked over HTTP", gift.status === 422, `got ${gift.status}`)

  const unknownCharity = await req(
    "POST",
    "/api/donations/pledges",
    { action: "fund", charityId: "no-such-charity", amountUsd: 100 },
    { Cookie: cookieA }
  )
  check("an unknown charity is rejected", unknownCharity.status === 400, `got ${unknownCharity.status}`)

  const zero = await req(
    "POST",
    "/api/donations/pledges",
    { action: "fund", charityId, amountUsd: 0 },
    { Cookie: cookieA }
  )
  check("a zero pledge is refused as unprocessable", zero.status === 422, `got ${zero.status}`)

  // ── A real bag ─────────────────────────────────────────────────────
  console.log("\n— the lifecycle —")
  const funded = await req(
    "POST",
    "/api/donations/pledges",
    { action: "fund", charityId, amountUsd: 400, source: "realized_profit", originTradeId: "t_surface" },
    { Cookie: cookieA }
  )
  check("realized profit funds a bag", funded.status === 200, `got ${funded.status}`)
  const pledgeId = funded.body?.pledge?.id
  check("the bag starts pledged", funded.body?.pledge?.state === "pledged")
  check("and is not reported as donated", funded.body?.pledge?.countsAsDonated === false)
  check("the state carries a plain-language label", String(funded.body?.pledge?.stateLabel ?? "").length > 3)

  // Re-staking is off under the default policy, so this must refuse.
  const ride = await req(
    "POST",
    "/api/donations/pledges",
    { action: "restake", pledgeId, stakeUsd: 100 },
    { Cookie: cookieA }
  )
  check("re-staking is off by default and refused", ride.status === 422, `got ${ride.status}`)
  check(
    "and it is reported as the user's own setting",
    (ride.body?.violations ?? []).some((v) => v.code === "restake_not_enabled" && v.origin === "policy")
  )

  const settleFirst = await req(
    "POST",
    "/api/donations/pledges",
    { action: "settle", pledgeId },
    { Cookie: cookieA }
  )
  check("settling before locking is refused", settleFirst.status === 422, `got ${settleFirst.status}`)
  check(
    "and explains the lock comes first",
    (settleFirst.body?.violations ?? []).some((v) => v.code === "settle_requires_lock")
  )

  const locked = await req("POST", "/api/donations/pledges", { action: "lock", pledgeId }, { Cookie: cookieA })
  check("a pledged bag locks", locked.status === 200 && locked.body?.pledge?.state === "locked")
  check("a locked bag is still not donated", locked.body?.pledge?.countsAsDonated === false)

  const rideLocked = await req(
    "POST",
    "/api/donations/pledges",
    { action: "restake", pledgeId, stakeUsd: 10 },
    { Cookie: cookieA }
  )
  check("a locked bag cannot be put back at risk", rideLocked.status === 422, `got ${rideLocked.status}`)
  check(
    "and that is an invariant, not a dial",
    (rideLocked.body?.violations ?? []).some((v) => v.origin === "invariant")
  )

  const settled = await req("POST", "/api/donations/pledges", { action: "settle", pledgeId }, { Cookie: cookieA })
  check("a locked bag settles", settled.status === 200 && settled.body?.pledge?.state === "settled")
  check("only now does it count as donated", settled.body?.pledge?.countsAsDonated === true)
  check("and the settlement is marked simulated", settled.body?.settlement === "simulated")

  const rideSettled = await req(
    "POST",
    "/api/donations/pledges",
    { action: "restake", pledgeId, stakeUsd: 10 },
    { Cookie: cookieA }
  )
  check("a settled donation cannot be recalled", rideSettled.status === 422, `got ${rideSettled.status}`)
  check(
    "and donation_is_final is named",
    (rideSettled.body?.violations ?? []).some((v) => v.code === "donation_is_final")
  )

  // ── Tenant isolation ───────────────────────────────────────────────
  console.log("\n— one donor's bag is not another's —")
  const bobSees = await req("GET", "/api/donations/pledges", undefined, { Cookie: cookieB })
  check(
    "Bob does not see Alice's bag",
    !(bobSees.body?.pledges ?? []).some((p) => p.id === pledgeId)
  )
  check("and Bob's settled total is unaffected", bobSees.body?.totals?.settledUsd === 0)

  const bobLocks = await req(
    "POST",
    "/api/donations/pledges",
    { action: "lock", pledgeId },
    { Cookie: cookieB }
  )
  check("Bob cannot act on Alice's bag", bobLocks.status === 404, `got ${bobLocks.status}`)
  check(
    "and gets the same answer as for a bag that does not exist",
    (await req("POST", "/api/donations/pledges", { action: "lock", pledgeId: "plg_nope" }, { Cookie: cookieB }))
      .status === 404
  )

  const aliceTotals = await req("GET", "/api/donations/pledges", undefined, { Cookie: cookieA })
  check("Alice's settled total reflects the transfer", aliceTotals.body?.totals?.settledUsd === 400)
  check("and nothing is left pledged", aliceTotals.body?.totals?.pledgedUsd === 0)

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
