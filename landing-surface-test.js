#!/usr/bin/env node

/**
 * HTTP surface regression for the landing page.
 *
 *   GET /
 *
 * Two properties are worth pinning here, and neither is cosmetic.
 *
 * The first is that the page tells the truth about execution. The trade desk
 * ships with `LIVE_EXECUTION_WIRED = false`, so a landing page that implies
 * orders reach an exchange would be telling a visitor their money is moving
 * when it is not. The old page also carried invented win rates, follower
 * counts and dollars-raised figures presented as protocol activity; this test
 * fails if any of them come back.
 *
 * The second is that the scroll animation degrades to something readable. The
 * constellation is the page's main explanatory device, so its six stages are
 * asserted as server-rendered text — if they only existed once the scroll
 * handler ran, a crawler, a reader-mode user or anyone whose JavaScript failed
 * would get an empty section where the explanation should be.
 *
 * Usage: BASE_URL=http://127.0.0.1:3100 node landing-surface-test.js
 */

const BASE_URL = process.env.BASE_URL || "http://localhost:3000"

let passed = 0
let failed = 0

function check(name, condition, detail) {
  if (condition) {
    passed += 1
  } else {
    failed += 1
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`)
  }
}

async function main() {
  const res = await fetch(BASE_URL + "/", { headers: { accept: "text/html" } })
  const html = await res.text()

  check("landing responds 200", res.status === 200, `got ${res.status}`)
  check("serves html", (res.headers.get("content-type") || "").includes("text/html"))

  // ── The constellation is server-rendered, not scroll-dependent ──
  check("constellation present", html.includes("scroll-constellation"))
  for (const stage of ["Signals", "Risk", "Execution", "Pledge", "Terminal", "Charity"]) {
    check(`stage rendered without scrolling: ${stage}`, html.includes(stage))
  }

  // ── Honest about what is not wired ──
  check(
    "says live order routing is not wired",
    /live order routing is not wired/i.test(html),
  )
  check(
    "execution described as intent, not a filled order",
    /intent only, never a direct order/i.test(html),
  )

  // ── No fabricated protocol activity ──
  for (const invented of [
    "Momentum Alpha",
    "Meme Rotator",
    "Whale Tracker",
    "Solar Future Foundation",
    "Kids First DAO",
    "Open Water Relief",
  ]) {
    check(`no invented metric: ${invented}`, !html.includes(invented))
  }
  check("no invented win rate", !/\d+% WIN/.test(html))

  // ── Auth entry points ──
  check("signup link", /href="\/signup"/.test(html))
  check("login link", /href="\/login"/.test(html))

  // ── Plug-in guide ──
  check("guide anchor", html.includes('id="connect"'))
  check("tradingview step", /href="\/connect\/tradingview"/.test(html))
  check("rules step", /href="\/rules"/.test(html))
  check("terminal step", /href="\/dashboard\/terminal"/.test(html))
  check("mcp endpoint shown", html.includes("8787/mcp"))
  check(
    "states TradingView password is never handled",
    /never asks for, stores, or proxies your TradingView password/i.test(html),
  )

  // ── Accessible fallback for the diagram ──
  check("screen-reader stage list", html.includes("sr-only"))

  console.log(`\n✅ Passed: ${passed}`)
  console.log(`❌ Failed: ${failed}`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((err) => {
  console.error("landing surface test crashed:", err.message)
  process.exit(1)
})
