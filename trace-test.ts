#!/usr/bin/env node --experimental-strip-types

/**
 * Unit suite for pipeline traces.
 *
 * The assertion this file exists for is that a refused trace is not a broken
 * one. A monitor that paints every short journey amber trains its operator to
 * ignore amber, and then the one journey that really did die mid-flight looks
 * like all the others. Several assertions below pin that separation from
 * different angles, including in the aggregate counts.
 *
 * Usage: node --experimental-strip-types --import ./scripts/node-alias-hook.mjs trace-test.ts
 */

import {
  buildTrace,
  groupTraces,
  scanTraces,
  terminalStats,
  refusalsByStage,
  stageRole,
  DECISION_PATH,
  STAGE_LABEL,
  DISPOSITION_NOTE,
  STALL_MS,
  type Trace,
} from "@/lib/pipeline/trace"
import type { AuditEvent, AuditOutcome, AuditStage } from "@/lib/pipeline/audit"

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

const NOW = 1_766_000_000_000

let seqCounter = 0

function ev(
  correlationId: string,
  stage: AuditStage,
  outcome: AuditOutcome = "ok",
  over: Partial<AuditEvent> = {}
): AuditEvent {
  seqCounter += 1
  return {
    id: `evt_${seqCounter}`,
    correlationId,
    seq: seqCounter,
    ts: NOW - 1_000,
    stage,
    outcome,
    userId: "did:privy:tester",
    summary: `${stage} ${outcome}`,
    detail: {},
    prevHash: null,
    hash: `h${seqCounter}`,
    ...over,
  }
}

const opts = { now: NOW }

console.log("🖥  Pipeline Trace Suite\n")

// ── The distinction the module exists for ────────────────────────────
console.log("— a refusal is not a breakage —")
{
  const refused = buildTrace(
    [
      ev("c_refused", "tradingview.webhook"),
      ev("c_refused", "signal_normalized"),
      ev("c_refused", "risk_decision", "rejected", {
        summary: "notional above the per-trade ceiling",
      }),
    ],
    opts
  )!
  check("a trace stopped by a refusal is 'refused'", refused.disposition === "refused")
  check("not 'broken'", refused.disposition !== "broken")
  check("the refusing stage is named", refused.refusedAt === "risk_decision")
  check("and its reason is carried through verbatim", refused.refusedBecause === "notional above the per-trade ceiling")
  check(
    "and the note says it is the controls working",
    DISPOSITION_NOTE.refused.toLowerCase().includes("on purpose")
  )
  check("a refused trace proposes no next stage", refused.expectedNext === null)

  // Same shape, no refusal, gone quiet: this is the one to worry about.
  const broken = buildTrace(
    [
      ev("c_broken", "tradingview.webhook", "ok", { ts: NOW - STALL_MS - 60_000 }),
      ev("c_broken", "signal_normalized", "ok", { ts: NOW - STALL_MS - 30_000 }),
    ],
    opts
  )!
  check("a silent stall with no refusal is 'broken'", broken.disposition === "broken")
  check("and it is the one flagged to look at", DISPOSITION_NOTE.broken.toLowerCase().includes("look at"))
  check("a broken trace has no refusing stage", broken.refusedAt === null)

  // Identical stages, still fresh.
  const running = buildTrace(
    [ev("c_run", "tradingview.webhook"), ev("c_run", "signal_normalized")],
    opts
  )!
  check("the same stages, recently active, read as 'running'", running.disposition === "running")
  check("and a running trace does propose a next stage", running.expectedNext === "risk_decision")
}

// ── Completion ───────────────────────────────────────────────────────
console.log("\n— reaching the end —")
{
  const done = buildTrace(
    [
      ev("c_done", "signal_normalized"),
      ev("c_done", "risk_decision"),
      ev("c_done", "execution_intent"),
      ev("c_done", "execution"),
      ev("c_done", "donation"),
    ],
    opts
  )!
  check("a trace reaching donation is 'completed'", done.disposition === "completed")
  check("the furthest decision stage is donation", done.furthestDecisionStage === "donation")
  check("a completed trace proposes no next stage", done.expectedNext === null)

  const notified = buildTrace([ev("c_n", "signal_normalized"), ev("c_n", "notification")], opts)!
  check("ending on a notification also completes", notified.disposition === "completed")
}

// ── Ordering is by sequence, not timestamp ───────────────────────────
console.log("\n— ordering is deterministic —")
{
  // Same millisecond throughout: a timestamp sort would be arbitrary here.
  const sameMs = buildTrace(
    [
      ev("c_ms", "execution", "ok", { seq: 3, ts: NOW - 5 }),
      ev("c_ms", "signal_normalized", "ok", { seq: 1, ts: NOW - 5 }),
      ev("c_ms", "risk_decision", "ok", { seq: 2, ts: NOW - 5 }),
    ],
    opts
  )!
  check(
    "events are ordered by ledger sequence",
    sameMs.stagesSeen.join(">") === "signal_normalized>risk_decision>execution",
    sameMs.stagesSeen.join(">")
  )
  check("so the headline is the last by sequence", sameMs.headline === "execution ok")

  // The furthest point is by path order, not arrival order.
  const outOfOrder = buildTrace(
    [
      ev("c_oo", "signal_normalized"),
      ev("c_oo", "execution"),
      ev("c_oo", "risk_decision"),
    ],
    opts
  )!
  check(
    "a later-arriving earlier stage does not undo progress",
    outOfOrder.furthestDecisionStage === "execution",
    String(outOfOrder.furthestDecisionStage)
  )
}

// ── Not every trace is on the path ───────────────────────────────────
console.log("\n— traces that were never on the decision path —")
{
  const cred = buildTrace([ev("c_cred", "exchange.credential")], opts)!
  check("a credential check has no decision stage", cred.furthestDecisionStage === null)
  check("and no next stage is invented for it", cred.expectedNext === null)
  check("it is still a real trace", cred.eventCount === 1 && cred.lastStage === "exchange.credential")

  const manualGift = buildTrace([ev("c_gift", "donation")], opts)!
  check("a standalone donation completes without a risk decision", manualGift.disposition === "completed")
  check("and does not claim it passed risk", !manualGift.stagesSeen.includes("risk_decision"))
}

// ── Trouble is tracked separately from disposition ───────────────────
console.log("\n— degraded is not the same as stopped —")
{
  const degraded = buildTrace(
    [
      ev("c_deg", "signal_normalized"),
      ev("c_deg", "market_intelligence", "degraded", { summary: "stale quote, served from cache" }),
      ev("c_deg", "risk_decision"),
      ev("c_deg", "execution_intent"),
      ev("c_deg", "execution"),
      ev("c_deg", "donation"),
    ],
    opts
  )!
  check("a trace can complete and still have had trouble", degraded.disposition === "completed")
  check("and the trouble is recorded", degraded.hadTrouble === true)

  const clean = buildTrace([ev("c_clean", "signal_normalized"), ev("c_clean", "donation")], opts)!
  check("a clean trace reports none", clean.hadTrouble === false)
}

// ── Stage roles ──────────────────────────────────────────────────────
console.log("\n— stage classification —")
{
  check("risk is a decision stage", stageRole("risk_decision") === "decision")
  check("an alert is ingress", stageRole("tradingview.webhook") === "ingress")
  check("authorizing is supporting", stageRole("tradingview.oauth") === "supporting")
  check("a tool call is supporting", stageRole("tradingview.mcp_call") === "supporting")
  check(
    "every stage has a label",
    (Object.keys(STAGE_LABEL) as AuditStage[]).every((s) => STAGE_LABEL[s].length > 0)
  )
  check(
    "no stage is classified twice",
    DECISION_PATH.every((s) => stageRole(s) === "decision")
  )
}

// ── Grouping ─────────────────────────────────────────────────────────
console.log("\n— grouping a flat feed —")
{
  const feed = [
    ev("a", "signal_normalized", "ok", { ts: NOW - 9_000 }),
    ev("b", "signal_normalized", "ok", { ts: NOW - 3_000 }),
    ev("a", "risk_decision", "rejected", { ts: NOW - 8_000 }),
    ev("b", "risk_decision", "ok", { ts: NOW - 2_000 }),
  ]
  const traces = groupTraces(feed, opts)
  check("one trace per correlation id", traces.length === 2)
  check("newest first", traces[0].correlationId === "b", traces[0].correlationId)
  check("each trace keeps only its own events", traces.every((t) => t.eventCount === 2))
  check("an empty feed yields no traces", groupTraces([], opts).length === 0)
  check("an empty bucket builds nothing", buildTrace([], opts) === null)
}

// ── Scanning ─────────────────────────────────────────────────────────
console.log("\n— scanning —")
{
  const traces: Trace[] = groupTraces(
    [
      ev("s_ref", "signal_normalized"),
      ev("s_ref", "risk_decision", "rejected", { summary: "slippage above the ceiling on SOL/USDC" }),
      ev("s_ok", "signal_normalized"),
      ev("s_ok", "donation", "ok", { summary: "donated to solar-future" }),
      ev("s_deg", "signal_normalized", "degraded", { summary: "cache served" }),
      ev("s_deg", "donation"),
    ],
    opts
  )

  check("an empty filter changes nothing", scanTraces(traces).length === traces.length)
  check("filtering by disposition", scanTraces(traces, { disposition: "refused" }).length === 1)
  check("'any' matches everything", scanTraces(traces, { disposition: "any" }).length === traces.length)
  check(
    "filtering by a stage the trace touched",
    scanTraces(traces, { stage: "risk_decision" }).length === 1
  )
  check("trouble-only narrows to degraded", scanTraces(traces, { troubleOnly: true }).length === 1)
  check(
    "text search reaches the headline, not just the id",
    scanTraces(traces, { text: "solar-future" }).length === 1
  )
  check(
    "text search is case-insensitive",
    scanTraces(traces, { text: "SOLAR-FUTURE" }).length === 1
  )
  check(
    "filters combine as AND",
    scanTraces(traces, { disposition: "refused", stage: "donation" }).length === 0
  )
  check("a miss returns nothing rather than everything", scanTraces(traces, { text: "zzzz" }).length === 0)
}

// ── Aggregates ───────────────────────────────────────────────────────
console.log("\n— counts keep refused and broken apart —")
{
  const traces = groupTraces(
    [
      // refused
      ev("t1", "signal_normalized"),
      ev("t1", "risk_decision", "rejected"),
      // completed
      ev("t2", "signal_normalized"),
      ev("t2", "execution_intent"),
      ev("t2", "execution"),
      ev("t2", "donation"),
      // broken
      ev("t3", "signal_normalized", "ok", { ts: NOW - STALL_MS - 10_000 }),
      // running
      ev("t4", "signal_normalized"),
    ],
    opts
  )
  const s = terminalStats(traces)
  check("four traces", s.traces === 4)
  check("one refused", s.refused === 1)
  check("one broken", s.broken === 1)
  check("one completed", s.completed === 1)
  check("one running", s.running === 1)
  check(
    "refused and broken are never summed into one figure",
    !Object.keys(s).some((k) => /incomplete|failed|notCompleted/i.test(k))
  )
  check("reached-intent counts only those that did", s.reachedIntent === 1)
  check("reached-execution likewise", s.reachedExecution === 1)
  check("all four entered the decision path", s.enteredDecisionPath === 4)

  // The median must ignore traces still in flight, whose duration is only
  // "so far" and would drag the figure down.
  const settledOnly = terminalStats(traces.filter((t) => t.disposition !== "running"))
  check(
    "the median covers settled traces only",
    s.medianSettledMs === settledOnly.medianSettledMs,
    `${s.medianSettledMs} vs ${settledOnly.medianSettledMs}`
  )
  check("no traces means a zero median, not a crash", terminalStats([]).medianSettledMs === 0)
}

console.log("\n— what is stopping the agent —")
{
  const traces = groupTraces(
    [
      ev("r1", "risk_decision", "rejected"),
      ev("r2", "risk_decision", "rejected"),
      ev("r3", "execution_intent", "rejected"),
      ev("r4", "donation"),
    ],
    opts
  )
  const byStage = refusalsByStage(traces)
  check("refusals are grouped by stage", byStage.length === 2)
  check("busiest first", byStage[0].stage === "risk_decision" && byStage[0].count === 2)
  check("a clean trace contributes none", byStage.reduce((a, x) => a + x.count, 0) === 3)
  check("no refusals yields an empty list", refusalsByStage([groupTraces([ev("q", "donation")], opts)[0]]).length === 0)
}

console.log("\n" + "=".repeat(60))
console.log(`✅ Passed: ${passed}`)
console.log(`❌ Failed: ${failed}`)
console.log("=".repeat(60))
process.exit(failed > 0 ? 1 : 0)
