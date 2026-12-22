#!/usr/bin/env node

/**
 * HTTP surface regression for the agent terminal.
 *
 *   GET /api/terminal
 *
 * Traces are generated through real code paths rather than synthesised: funding
 * a pledge writes a `donation` event, and funding one from managed principal
 * writes a refused one. So this exercises the terminal against audit data the
 * app actually produced, which is the only way to catch a grouping bug that a
 * hand-built event would step around.
 *
 * The properties pinned here:
 *   - one caller never sees another's traces, and there is no `all=1` to ask
 *   - refused and broken are counted apart at the boundary, not just in the lib
 *   - a filter cannot hide a broken trace, because unfiltered counts ride along
 *   - a junk filter value is ignored rather than erroring or matching nothing
 *
 * Usage: SESSION_SECRET=<the server's> node terminal-surface-test.js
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

async function firstVerifiedCharityId() {
  const res = await req("GET", "/api/charities")
  const list = Array.isArray(res.body) ? res.body : (res.body?.charities ?? [])
  return (list.find((c) => c.verified) ?? list[0])?.id ?? null
}

async function run() {
  console.log("🖥  Agent Terminal Surface Suite")
  console.log(`Base URL: ${BASE_URL}\n`)

  if (!SESSION_SECRET || SESSION_SECRET.length < 16) {
    console.log("SESSION_SECRET must be set to the server's value to run this suite.")
    process.exit(1)
  }

  const alice = `did:privy:term-alice-${Date.now().toString(36)}`
  const bob = `did:privy:term-bob-${Date.now().toString(36)}`
  const cookieA = sessionCookie(alice)
  const cookieB = sessionCookie(bob)
  const charityId = await firstVerifiedCharityId()

  // ── Generate real traces through the pledge route ──────────────────
  console.log("— generating traces through real code paths —")
  const ok = await req(
    "POST",
    "/api/donations/pledges",
    { action: "fund", charityId, amountUsd: 120, source: "realized_profit", originTradeId: "t_term" },
    { Cookie: cookieA }
  )
  check("a funded pledge is recorded", ok.status === 200, `got ${ok.status}`)

  const refused = await req(
    "POST",
    "/api/donations/pledges",
    { action: "fund", charityId, amountUsd: 120, source: "managed_principal" },
    { Cookie: cookieA }
  )
  check("a refused pledge is recorded", refused.status === 422, `got ${refused.status}`)

  // ── Shape ──────────────────────────────────────────────────────────
  console.log("\n— the terminal reads them back —")
  const t = await req("GET", "/api/terminal", undefined, { Cookie: cookieA })
  check("GET succeeds", t.status === 200, `got ${t.status}`)
  check("traces are returned", Array.isArray(t.body?.traces) && t.body.traces.length >= 2,
    `got ${t.body?.traces?.length}`)
  check("the decision path is published for the client", (t.body?.stages?.decisionPath ?? []).length >= 5)
  check("every stage has a label", Object.keys(t.body?.stages?.labels ?? {}).length >= 10)
  check("the chain is checked on every request", typeof t.body?.chain?.ok === "boolean")
  check("disposition notes are published", typeof t.body?.dispositionNotes?.refused === "string")
  check(
    "and the refused note says it is deliberate",
    String(t.body?.dispositionNotes?.refused ?? "").toLowerCase().includes("on purpose")
  )

  const dispositions = (t.body?.traces ?? []).map((x) => x.disposition)
  check("a completed trace is present", dispositions.includes("completed"), dispositions.join(","))
  check("a refused trace is present", dispositions.includes("refused"), dispositions.join(","))

  const refusedTrace = (t.body?.traces ?? []).find((x) => x.disposition === "refused")
  check("the refused trace names the refusing stage", refusedTrace?.refusedAt === "donation")
  check("and carries the reason", String(refusedTrace?.refusedBecause ?? "").length > 0)
  check("and is not marked broken", refusedTrace?.disposition !== "broken")

  // ── Counts keep the two apart ──────────────────────────────────────
  console.log("\n— counts —")
  check("refused is counted", (t.body?.stats?.refused ?? 0) >= 1)
  check("broken is its own figure", typeof t.body?.stats?.broken === "number")
  check(
    "there is no combined 'did not complete' figure",
    !Object.keys(t.body?.stats ?? {}).some((k) => /incomplete|failed|notCompleted/i.test(k)),
    Object.keys(t.body?.stats ?? {}).join(",")
  )
  check("unfiltered counts ride along so a filter cannot hide a fault",
    typeof t.body?.statsUnfiltered?.broken === "number")
  check("refusals are broken down by stage", Array.isArray(t.body?.refusals))

  // ── Filtering over HTTP ────────────────────────────────────────────
  console.log("\n— scanning over HTTP —")
  const onlyRefused = await req("GET", "/api/terminal?disposition=refused", undefined, { Cookie: cookieA })
  check("filtering by disposition works", (onlyRefused.body?.traces ?? []).every((x) => x.disposition === "refused"))
  check("and the filter is reported as applied", onlyRefused.body?.filter?.applied === true)

  const byStage = await req("GET", "/api/terminal?stage=donation", undefined, { Cookie: cookieA })
  check("filtering by stage works", (byStage.body?.traces ?? []).every((x) => x.stagesSeen.includes("donation")))

  const byText = await req("GET", "/api/terminal?q=principal", undefined, { Cookie: cookieA })
  check("text scanning reaches the summaries", (byText.body?.traces ?? []).length >= 1)

  const junkDisposition = await req("GET", "/api/terminal?disposition=banana", undefined, { Cookie: cookieA })
  check("a junk disposition is ignored, not an error", junkDisposition.status === 200)
  check(
    "and does not silently match nothing",
    (junkDisposition.body?.traces ?? []).length === (t.body?.traces ?? []).length
  )

  const junkStage = await req("GET", "/api/terminal?stage=not_a_stage", undefined, { Cookie: cookieA })
  check("a junk stage is ignored too", junkStage.status === 200 &&
    (junkStage.body?.traces ?? []).length === (t.body?.traces ?? []).length)

  // ── Scoping ────────────────────────────────────────────────────────
  console.log("\n— one agent's traces are not another's —")
  const bobSees = await req("GET", "/api/terminal", undefined, { Cookie: cookieB })
  check("Bob sees none of Alice's traces",
    !(bobSees.body?.traces ?? []).some((x) => x.userId === alice))
  check("Bob's scope names Bob", bobSees.body?.scope?.userId === bob, bobSees.body?.scope?.userId)

  // The audit route accepts ?all=1; the terminal deliberately does not.
  const bobAll = await req("GET", "/api/terminal?all=1", undefined, { Cookie: cookieB })
  check(
    "there is no all-users escape hatch",
    !(bobAll.body?.traces ?? []).some((x) => x.userId === alice),
    "?all=1 leaked another user's traces"
  )
  check("and the scope note says so", String(bobAll.body?.scope?.note ?? "").toLowerCase().includes("no all-users"))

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
