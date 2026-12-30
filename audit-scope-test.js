#!/usr/bin/env node

/**
 * Regression: the audit ledger reader never returns another user's rows.
 *
 *   GET /api/audit
 *
 * Two cross-user reads existed on this route and are closed. This suite is the
 * thing that keeps them closed, so it asserts the *absence* of a capability
 * rather than the presence of one:
 *
 * 1. `?all=1` dropped the user filter, so an unauthenticated caller read every
 *    user's events including their Privy DIDs. The flag is gone; the tests
 *    below prove it is inert rather than merely undocumented, because a flag
 *    that is only undocumented comes back.
 *
 * 2. `?correlationId=` filtered on the ID alone, making the ID the entire
 *    authorisation. IDs are not guessable, but they travel in logs, referrers
 *    and screenshots, so a leaked one must not hand over the trace behind it.
 *
 * The method matters: two users each fund a pledge, which writes audit events
 * under their own identity, and then each is asked to read the other's. A test
 * that only checked "Alice sees her own events" would pass just as happily
 * against the leaking version.
 *
 * Usage: SESSION_SECRET=<the server's> node audit-scope-test.js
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
  } else {
    failed++
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`)
  }
}

async function req(method, path, body, headers = {}) {
  const res = await fetch(BASE_URL + path, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let parsed = null
  try { parsed = text ? JSON.parse(text) : null } catch { parsed = text }
  return { status: res.status, body: parsed, raw: text }
}

function sessionCookie(did) {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
  const now = Math.floor(Date.now() / 1000)
  const header = b({ alg: "HS256", typ: "JWT" })
  const payload = b({
    userId: did, sub: did,
    iss: "donate-protocol", aud: "donate-protocol-session",
    iat: now, exp: now + 3600,
  })
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(`${header}.${payload}`).digest("base64url")
  return `${SESSION_COOKIE}=${header}.${payload}.${sig}`
}

async function firstVerifiedCharityId() {
  const res = await req("GET", "/api/charities")
  const list = Array.isArray(res.body) ? res.body : (res.body?.charities ?? [])
  return (list.find((c) => c.verified) ?? list[0])?.id ?? null
}

async function main() {
  if (!SESSION_SECRET) {
    console.error("SESSION_SECRET is required — it must match the server's")
    process.exit(1)
  }

  const alice = `did:privy:audit_alice_${Date.now()}`
  const bob = `did:privy:audit_bob_${Date.now()}`
  const cookieA = sessionCookie(alice)
  const cookieB = sessionCookie(bob)
  const charityId = await firstVerifiedCharityId()

  // Each user writes audit events under their own identity.
  for (const [cookie, tag] of [[cookieA, "t_alice"], [cookieB, "t_bob"]]) {
    const r = await req(
      "POST", "/api/donations/pledges",
      { action: "fund", charityId, amountUsd: 120, source: "realized_profit", originTradeId: tag },
      { Cookie: cookie },
    )
    check(`${tag}: a pledge is recorded`, r.status === 200, `got ${r.status}`)
  }

  const aliceView = await req("GET", "/api/audit?limit=200", undefined, { Cookie: cookieA })
  const bobView = await req("GET", "/api/audit?limit=200", undefined, { Cookie: cookieB })
  check("audit reads succeed", aliceView.status === 200 && bobView.status === 200)

  const aEvents = aliceView.body?.events ?? []
  const bEvents = bobView.body?.events ?? []
  check("each caller sees their own events", aEvents.length > 0 && bEvents.length > 0,
    `alice ${aEvents.length}, bob ${bEvents.length}`)

  // ── The core property ──────────────────────────────────────────────────
  check("alice's events are all hers", aEvents.every((e) => e.userId === alice),
    `foreign userIds: ${[...new Set(aEvents.map((e) => e.userId))].filter((u) => u !== alice).join(", ")}`)
  check("bob's events are all his", bEvents.every((e) => e.userId === bob))
  check("alice's response never mentions bob", !aliceView.raw.includes(bob))
  check("bob's response never mentions alice", !bobView.raw.includes(alice))

  // ── ?all=1 is inert, not merely undocumented ───────────────────────────
  const aliceAll = await req("GET", "/api/audit?all=1&limit=200", undefined, { Cookie: cookieA })
  check("?all=1 still returns 200", aliceAll.status === 200)
  check("?all=1 does not widen scope", (aliceAll.body?.events ?? []).every((e) => e.userId === alice),
    "the removed flag still drops the user filter")
  check("?all=1 does not expose bob", !aliceAll.raw.includes(bob))

  // ── An anonymous caller gets the demo identity, nobody else's ──────────
  const anon = await req("GET", "/api/audit?all=1&limit=200")
  check("anonymous read returns 200", anon.status === 200)
  check("anonymous caller sees no alice events", !anon.raw.includes(alice))
  check("anonymous caller sees no bob events", !anon.raw.includes(bob))
  const anonUsers = new Set((anon.body?.events ?? []).map((e) => e.userId))
  check("anonymous caller sees at most one identity", anonUsers.size <= 1,
    `saw ${[...anonUsers].join(", ")}`)

  // ── A correlation ID is not an authorisation ───────────────────────────
  const bobCorrelation = bEvents.find((e) => e.correlationId)?.correlationId
  check("bob has a correlation id to test with", typeof bobCorrelation === "string" && bobCorrelation.length > 0)
  if (bobCorrelation) {
    const stolen = await req("GET", `/api/audit?correlationId=${encodeURIComponent(bobCorrelation)}`,
      undefined, { Cookie: cookieA })
    check("alice cannot read bob's trace by correlation id",
      (stolen.body?.trace ?? []).length === 0,
      `leaked ${(stolen.body?.trace ?? []).length} events`)
    check("and that response never mentions bob", !stolen.raw.includes(bob))

    // Bob still reads his own trace — the fix scopes, it does not break.
    const own = await req("GET", `/api/audit?correlationId=${encodeURIComponent(bobCorrelation)}`,
      undefined, { Cookie: cookieB })
    check("bob still reads his own trace", (own.body?.trace ?? []).length > 0)
  }

  // ── Chain verification survives without the flag ───────────────────────
  const verify = await req("GET", "/api/audit?verify=1&limit=5", undefined, { Cookie: cookieA })
  check("chain verification works scoped", verify.body?.chain?.ok === true,
    JSON.stringify(verify.body?.chain))
  check("the chain is checked ledger-wide, not just the caller's rows",
    (verify.body?.chain?.checked ?? 0) > (verify.body?.events ?? []).length,
    "verification must cover events the caller cannot see")

  console.log(`\n✅ Passed: ${passed}`)
  console.log(`❌ Failed: ${failed}`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((err) => {
  console.error("audit scope test crashed:", err.message)
  process.exit(1)
})
