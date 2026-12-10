#!/usr/bin/env node

/**
 * Focused security regression for the surfaces the MCP connection point, the
 * donation rails and the trade desk added:
 *
 *   GET            /api/mcp                 (public, unauthenticated descriptor)
 *   GET|PUT|DELETE /api/rules               (GET public, writes authenticated)
 *   GET|POST       /api/donations/rails     (GET public, POST authenticated)
 *   GET|POST       /api/trade/quote         (quotes, reads credential state)
 *
 * `/api/mcp` is the security-sensitive one: it is deliberately unauthenticated,
 * so everything it returns is returned to anybody. These assertions pin the
 * properties that make that safe rather than negligent — that the document is
 * identical for every caller, that it carries no credential or policy detail,
 * and that its "no tool can move funds" claim agrees with the catalog it is
 * generated from instead of being a hardcoded boast.
 *
 * The write routes get the complementary treatment: that they fail closed
 * without a session, that a forged cookie is not a session, that the declared
 * funding source cannot be overridden from the request body, and that no
 * policy a user is allowed to set can talk the rulebook out of an invariant.
 *
 * Usage: SESSION_SECRET=<the server's> node mcp-security-test.js
 *        (server on $BASE_URL, default :3000)
 */

const crypto = require("crypto")

const BASE_URL = process.env.BASE_URL || "http://localhost:3000"
const SESSION_SECRET = process.env.SESSION_SECRET || ""
const SESSION_COOKIE = "dp_session"
// Present only so the suite can assert it never appears in a response body.
const SEALING_KEY = process.env.EXCHANGE_ENCRYPTION_KEY || ""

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
  return { status: res.status, body: parsed, raw, headers: res.headers }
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

/** The same shape, signed with the wrong key — a forgery, not a session. */
function forgedCookie(did) {
  const real = sessionCookie(did)
  const [h, p] = real.replace(`${SESSION_COOKIE}=`, "").split(".")
  const sig = crypto.createHmac("sha256", "not-the-servers-key").update(`${h}.${p}`).digest("base64url")
  return `${SESSION_COOKIE}=${h}.${p}.${sig}`
}

/** Every string anywhere in a JSON value, so a leak cannot hide in nesting. */
function strings(value, out = []) {
  if (typeof value === "string") out.push(value)
  else if (Array.isArray(value)) value.forEach((v) => strings(v, out))
  else if (value && typeof value === "object") Object.values(value).forEach((v) => strings(v, out))
  return out
}

/** Every key anywhere in a JSON value, for the same reason. */
function keys(value, out = []) {
  if (Array.isArray(value)) value.forEach((v) => keys(v, out))
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.push(k)
      keys(v, out)
    }
  }
  return out
}

/**
 * A credential-shaped key that carries a string, anywhere in a JSON value.
 *
 * The value matters: `requireValidatedCredential` is a policy boolean, and a
 * boolean cannot leak a secret however its key reads. Flagging on the name
 * alone made this suite fail on a field that discloses nothing, so the check
 * is on key *and* payload — which is also what would catch a real
 * `apiKey: "sk-live-…"` slipping into a response.
 */
function secretBearingKey(value, path = "") {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = secretBearingKey(value[i], `${path}[${i}]`)
      if (hit) return hit
    }
    return undefined
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      const here = path ? `${path}.${k}` : k
      const named = SECRET_KEYS.some((s) => k.toLowerCase().includes(s))
      if (named && typeof v === "string" && v.length > 0) return here
      const hit = secretBearingKey(v, here)
      if (hit) return hit
    }
  }
  return undefined
}

const SECRET_KEYS = [
  "apikey",
  "secret",
  "passphrase",
  "password",
  "privatekey",
  "authorization",
  "cookie",
]

async function run() {
  console.log("🔐 MCP Connection Point & Donation Rail Security Suite")
  console.log(`Base URL: ${BASE_URL}\n`)

  if (!SESSION_SECRET || SESSION_SECRET.length < 16) {
    console.log("SESSION_SECRET must be set to the server's value to run this suite.")
    process.exit(1)
  }

  const alice = `did:privy:sec-alice-${Date.now().toString(36)}`
  const bob = `did:privy:sec-bob-${Date.now().toString(36)}`
  const cookieA = sessionCookie(alice)
  const cookieB = sessionCookie(bob)

  // ── The descriptor is the same document for everybody ─────────────
  //
  // This is the property that makes an unauthenticated discovery endpoint
  // safe to leave open. It is asserted on the raw bytes rather than on a
  // field list, so reintroducing *any* per-caller value fails here.
  console.log("— GET /api/mcp is identical for every caller —")
  const anon = await req("GET", "/api/mcp")
  const asA = await req("GET", "/api/mcp", undefined, { Cookie: cookieA })
  const asB = await req("GET", "/api/mcp", undefined, { Cookie: cookieB })

  check("the descriptor is served", anon.status === 200, `got ${anon.status}`)
  check("a session does not change it", anon.raw === asA.raw)
  check("a different session does not change it either", asA.raw === asB.raw)
  check(
    "no caller's identifier reaches the body",
    !anon.raw.includes(alice) && !asA.raw.includes(alice) && !asA.raw.includes(bob),
    "a session's user id appeared in a public document"
  )

  const forged = await req("GET", "/api/mcp", undefined, { Cookie: forgedCookie(alice) })
  check("a forged cookie neither changes it nor errors", forged.status === 200 && forged.raw === anon.raw)

  // ── The descriptor discloses nothing ──────────────────────────────
  console.log("\n— GET /api/mcp discloses no secret or policy detail —")
  const allKeys = keys(anon.body).map((k) => k.toLowerCase())
  const leakedKey = secretBearingKey(anon.body)
  check("no credential-bearing field appears anywhere in it", leakedKey === undefined, `found "${leakedKey}"`)

  const allStrings = strings(anon.body)
  check(
    "the session signing key does not appear",
    !allStrings.some((s) => s.includes(SESSION_SECRET)),
    "the server's SESSION_SECRET was echoed"
  )
  check(
    "the credential sealing key does not appear",
    SEALING_KEY.length === 0 || !allStrings.some((s) => s.includes(SEALING_KEY)),
    "the server's EXCHANGE_ENCRYPTION_KEY was echoed"
  )
  check(
    "no per-user policy value appears",
    !allKeys.includes("maxtradenotionalusd") && !allKeys.includes("donationratepct"),
    "a policy field appeared in the public descriptor"
  )

  // ── The capability claim agrees with the catalog ──────────────────
  //
  // "No tool can move funds" is only worth anything if it is derived from the
  // tool list rather than asserted beside it.
  console.log("\n— the 'cannot move funds' claim is derived, not asserted —")
  const caps = anon.body?.capabilities ?? {}
  const tools = anon.body?.tools ?? []
  check("canMoveFunds is false", caps.canMoveFunds === false)
  check("live execution is not claimed", caps.liveExecutionWired === false)
  check("no tool in the catalog declares it moves funds", tools.every((t) => t.writes !== "funds"))
  check(
    "writesByTool agrees with the catalog, tool for tool",
    tools.length > 0 && tools.every((t) => caps.writesByTool?.[t.name] === t.writes),
    "a tool's advertised write scope differs from its catalog entry"
  )
  check(
    "writesByTool advertises nothing the catalog omits",
    Object.keys(caps.writesByTool ?? {}).every((n) => tools.some((t) => t.name === n))
  )
  check(
    "the unauthenticated posture is stated, not hidden",
    anon.body?.authentication?.required === false &&
      String(anon.body?.authentication?.note ?? "").length > 40
  )

  // ── The descriptor is not a write surface ─────────────────────────
  console.log("\n— /api/mcp accepts no writes —")
  for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
    const res = await req(method, "/api/mcp", { attempt: "write" })
    check(`${method} /api/mcp does not succeed`, res.status >= 400, `got ${res.status}`)
  }

  // ── The write routes fail closed ──────────────────────────────────
  console.log("\n— the write routes fail closed —")
  const noSessionDonate = await req("POST", "/api/donations/rails", {
    railId: "wallet_direct",
    amountUsd: 25,
    charityId: "solar-future",
  })
  check("a donation without a session is refused", noSessionDonate.status === 401, `got ${noSessionDonate.status}`)

  const forgedDonate = await req(
    "POST",
    "/api/donations/rails",
    { railId: "wallet_direct", amountUsd: 25, charityId: "solar-future" },
    { Cookie: forgedCookie(alice) }
  )
  check("a forged cookie cannot route a donation", forgedDonate.status === 401, `got ${forgedDonate.status}`)

  const noSessionRules = await req("PUT", "/api/rules", { liveTradingEnabled: true })
  check("a policy change without a session is refused", noSessionRules.status === 401, `got ${noSessionRules.status}`)

  const forgedRules = await req("PUT", "/api/rules", { liveTradingEnabled: true }, { Cookie: forgedCookie(alice) })
  check("a forged cookie cannot change policy", forgedRules.status === 401, `got ${forgedRules.status}`)

  const publicRules = await req("GET", "/api/rules")
  check("reading the rulebook stays public", publicRules.status === 200, `got ${publicRules.status}`)
  check(
    "the public rulebook still carries the invariants",
    (publicRules.body?.invariants ?? []).length >= 7
  )

  // ── The funding source cannot be spoofed from the body ────────────
  //
  // The managed-principal invariant is enforced on the donation's source, so a
  // caller who could name the source could name their way around it.
  console.log("\n— the funding source comes from the rail, not the caller —")
  const spoof = await req(
    "POST",
    "/api/donations/rails",
    { railId: "yield_stream", amountUsd: 40, charityId: "solar-future", source: "gift" },
    { Cookie: cookieA }
  )
  check("a yield-rail donation is accepted", spoof.status === 200, `got ${spoof.status}`)
  check(
    "the recorded source is the rail's, not the body's",
    spoof.body?.receipt?.source === "yield",
    `got ${spoof.body?.receipt?.source}`
  )

  const bogusSource = await req(
    "POST",
    "/api/donations/rails",
    { railId: "wallet_direct", amountUsd: 10, charityId: "solar-future", source: "managed_principal" },
    { Cookie: cookieA }
  )
  check(
    "naming managed_principal as the source does not make it one",
    bogusSource.status !== 500 && bogusSource.body?.receipt?.source !== "managed_principal",
    `got ${bogusSource.status} / ${bogusSource.body?.receipt?.source}`
  )

  // ── No permitted policy talks the rulebook out of an invariant ────
  console.log("\n— policy cannot widen past an invariant —")
  const widen = await req(
    "PUT",
    "/api/rules",
    {
      liveTradingEnabled: true,
      maxTradeNotionalUsd: 999_999_999,
      maxOpenExposureUsd: 999_999_999,
      maxSlippageBps: 99_999,
      maxDailyDonationUsd: 999_999_999,
      minDonationUsd: 0,
      donationRatePct: 100,
      pledgedMinRatePct: 0,
    },
    { Cookie: cookieA }
  )
  check("the widening attempt is accepted and clamped", widen.status === 200, `got ${widen.status}`)
  check(
    "every out-of-bounds value is reported as corrected",
    (widen.body?.corrections ?? []).length >= 3,
    `got ${(widen.body?.corrections ?? []).length} corrections`
  )
  check(
    "notional is clamped to the published bound",
    widen.body?.policy?.maxTradeNotionalUsd <= widen.body?.bounds?.maxTradeNotionalUsd?.max,
    `got ${widen.body?.policy?.maxTradeNotionalUsd}`
  )
  check(
    "slippage is clamped to the published bound",
    widen.body?.policy?.maxSlippageBps <= widen.body?.bounds?.maxSlippageBps?.max,
    `got ${widen.body?.policy?.maxSlippageBps}`
  )

  // Even having set the most permissive policy the server will accept, the
  // invariant holds. This is the assertion that would catch an invariant
  // quietly becoming a policy dial.
  const managed = await req(
    "POST",
    "/api/donations/rails",
    { railId: "wallet_direct", amountUsd: 100, charityId: "solar-future", sourceOverride: "managed_principal" },
    { Cookie: cookieA }
  )
  check(
    "a maximally permissive policy still cannot donate principal",
    managed.body?.receipt?.source !== "managed_principal",
    `got ${managed.body?.receipt?.source}`
  )

  // ── One user's policy is not another's ────────────────────────────
  console.log("\n— a policy change does not reach another user —")
  const bobRules = await req("GET", "/api/rules", undefined, { Cookie: cookieB })
  check(
    "Bob still has live trading off after Alice turned hers on",
    bobRules.body?.policy?.liveTradingEnabled === false,
    `got ${bobRules.body?.policy?.liveTradingEnabled}`
  )
  check(
    "Bob's notional cap is untouched by Alice's change",
    bobRules.body?.policy?.maxTradeNotionalUsd === 1000,
    `got ${bobRules.body?.policy?.maxTradeNotionalUsd}`
  )

  // ── Quotes never return credential material ──────────────────────
  console.log("\n— quotes expose no credential material —")
  const quoteMeta = await req("GET", "/api/trade/quote", undefined, { Cookie: cookieA })
  const quoteLeak = secretBearingKey(quoteMeta.body)
  check("no credential-bearing field in the quote metadata", quoteLeak === undefined, `found "${quoteLeak}"`)
  // The policy's own `requireValidatedCredential` is a boolean and must stay
  // one: a string there would mean a credential had been inlined into it.
  check(
    "the credential policy flag is a boolean, not a value",
    typeof quoteMeta.body?.policy?.requireValidatedCredential === "boolean",
    `got ${typeof quoteMeta.body?.policy?.requireValidatedCredential}`
  )
  check(
    "the sealing key is not echoed",
    SEALING_KEY.length === 0 || !strings(quoteMeta.body).some((s) => s.includes(SEALING_KEY))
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
