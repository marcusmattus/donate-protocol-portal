/**
 * Traces — the audit ledger read as journeys rather than as a list of events.
 *
 * ## Why this module exists
 *
 * `lib/pipeline/audit.ts` already records everything the agent does, each event
 * tagged with a correlation id. What it cannot tell you is the shape of a
 * journey: whether a signal reached an exchange, where it stopped, and whether
 * stopping was the system working or the system breaking. Reading a flat feed
 * to answer that means reconstructing the pipeline in your head on every row.
 *
 * So this groups events by correlation id and computes the one thing a monitor
 * actually needs: **how far did it get, and why did it stop there.**
 *
 * ## The distinction the whole module turns on
 *
 * A trace that ends at `risk_decision` with outcome `rejected` is not an
 * incomplete trace. It is a *correctly refused* one — the risk engine did its
 * job and the signal never became an order. A monitor that paints every short
 * trace amber teaches its operator to ignore amber, and the one trace that
 * really did die mid-flight looks like all the others.
 *
 * `TraceDisposition` therefore separates three endings that a naive "did it
 * finish" check would collapse into one:
 *
 *   completed  — ran to the end of the path it was on
 *   refused    — a stage said no, on purpose, and said so
 *   broken     — stopped without a refusal and without finishing
 *
 * Only `broken` is a problem. `refused` is the product working, and the
 * terminal colours it as such.
 *
 * ## Not every trace visits every stage
 *
 * A manual donation has no `risk_decision`; a credential check has no pipeline
 * at all. So the furthest stage reached is computed from the events that are
 * actually present, never by assuming a trace should have passed through a
 * fixed list. `expectedNext` is only offered when the stages seen so far
 * establish which path the trace is on.
 *
 * Pure: no I/O, no clock beyond an injected `now`, no randomness. The same
 * events always produce the same traces, which is what lets the terminal render
 * identically on server and client.
 */

import type { AuditEvent, AuditOutcome, AuditStage } from "@/lib/pipeline/audit"

/**
 * The decision path, in the order a signal travels it.
 *
 * These are the stages that turn a signal into money moving. Anything else is
 * supporting work — authorizing, fetching market data, telling someone — and is
 * classified as such rather than being forced into this sequence.
 */
export const DECISION_PATH: readonly AuditStage[] = [
  "signal_normalized",
  "risk_decision",
  "execution_intent",
  "execution",
  "reconciliation",
  "donation",
]

/** Stages that start a journey but are not themselves decisions. */
export const INGRESS_STAGES: readonly AuditStage[] = [
  "tradingview.webhook",
  "strategy",
  "market_intelligence",
]

/** Everything else: authorization, tool calls, outbound messages. */
export const SUPPORTING_STAGES: readonly AuditStage[] = [
  "tradingview.oauth",
  "tradingview.mcp_call",
  "exchange.credential",
  "notification",
]

export type StageRole = "ingress" | "decision" | "supporting"

export function stageRole(stage: AuditStage): StageRole {
  if (DECISION_PATH.includes(stage)) return "decision"
  if (INGRESS_STAGES.includes(stage)) return "ingress"
  return "supporting"
}

/** Short labels, so no surface invents its own wording for a stage. */
export const STAGE_LABEL: Record<AuditStage, string> = {
  "tradingview.webhook": "Alert in",
  "tradingview.oauth": "TV authorize",
  "tradingview.mcp_call": "TV tool call",
  "exchange.credential": "Credential",
  market_intelligence: "Market data",
  strategy: "Strategy",
  signal_normalized: "Normalized",
  risk_decision: "Risk",
  execution_intent: "Intent",
  execution: "Execution",
  reconciliation: "Reconcile",
  donation: "Donation",
  notification: "Notify",
}

/**
 * How a trace ended.
 *
 * `refused` is a success of the system, not a failure of it. See the header.
 */
export type TraceDisposition = "running" | "completed" | "refused" | "broken"

export interface Trace {
  correlationId: string
  userId: string
  startedAt: number
  /** Timestamp of the last event seen. */
  lastAt: number
  durationMs: number
  eventCount: number
  /** Every stage the trace touched, in the order first touched. */
  stagesSeen: AuditStage[]
  /** The furthest decision-path stage reached, or null if it never entered it. */
  furthestDecisionStage: AuditStage | null
  /** Where the trace stopped, whatever role that stage had. */
  lastStage: AuditStage
  lastOutcome: AuditOutcome
  disposition: TraceDisposition
  /** The stage that refused, when the disposition is `refused`. */
  refusedAt: AuditStage | null
  /** Why it refused, taken from that event's own summary. */
  refusedBecause: string | null
  /** Set only when the stages seen establish which path the trace is on. */
  expectedNext: AuditStage | null
  /** True when any event on the trace was degraded or errored. */
  hadTrouble: boolean
  /** The last summary, for a one-line read of what happened. */
  headline: string
}

/** How long a trace with no terminal event may be quiet before it reads broken. */
export const STALL_MS = 120_000

export interface BuildTraceOptions {
  /** Injected so a trace is reproducible rather than clock-dependent. */
  now: number
  stallMs?: number
}

/**
 * Collapse one correlation id's events into a trace.
 *
 * Events are sorted by `seq` rather than `ts`: the ledger's sequence is
 * authoritative and two events can share a millisecond, which would make a
 * timestamp sort non-deterministic and the terminal flicker between renders.
 */
export function buildTrace(events: readonly AuditEvent[], opts: BuildTraceOptions): Trace | null {
  if (events.length === 0) return null

  const ordered = [...events].sort((a, b) => a.seq - b.seq)
  const first = ordered[0]
  const last = ordered[ordered.length - 1]
  const stallMs = opts.stallMs ?? STALL_MS

  const stagesSeen: AuditStage[] = []
  for (const e of ordered) if (!stagesSeen.includes(e.stage)) stagesSeen.push(e.stage)

  // Furthest point along the decision path, by the path's own order rather than
  // by arrival order — a late `donation` does not undo having reached
  // `execution`.
  let furthestDecisionStage: AuditStage | null = null
  let furthestIndex = -1
  for (const stage of stagesSeen) {
    const i = DECISION_PATH.indexOf(stage)
    if (i > furthestIndex) {
      furthestIndex = i
      furthestDecisionStage = stage
    }
  }

  const refusal = ordered.find((e) => e.outcome === "rejected") ?? null
  const hadTrouble = ordered.some((e) => e.outcome === "error" || e.outcome === "degraded")

  const quietFor = opts.now - last.ts
  const reachedEnd = furthestDecisionStage === "donation" || last.stage === "notification"

  let disposition: TraceDisposition
  if (refusal) {
    // A refusal is terminal and intentional, whatever came before it.
    disposition = "refused"
  } else if (reachedEnd) {
    disposition = "completed"
  } else if (quietFor > stallMs) {
    disposition = "broken"
  } else {
    disposition = "running"
  }

  return {
    correlationId: first.correlationId,
    userId: first.userId,
    startedAt: first.ts,
    lastAt: last.ts,
    durationMs: Math.max(last.ts - first.ts, 0),
    eventCount: ordered.length,
    stagesSeen,
    furthestDecisionStage,
    lastStage: last.stage,
    lastOutcome: last.outcome,
    disposition,
    refusedAt: refusal ? refusal.stage : null,
    refusedBecause: refusal ? refusal.summary : null,
    expectedNext: nextOnPath(furthestDecisionStage, disposition),
    hadTrouble,
    headline: last.summary,
  }
}

/**
 * What should come next, when that is actually knowable.
 *
 * Returns null for a trace that has ended, and for one that never entered the
 * decision path — guessing a next stage for a credential check would be
 * inventing a pipeline it was never on.
 */
function nextOnPath(furthest: AuditStage | null, disposition: TraceDisposition): AuditStage | null {
  if (disposition !== "running") return null
  if (furthest === null) return null
  const i = DECISION_PATH.indexOf(furthest)
  if (i === -1 || i === DECISION_PATH.length - 1) return null
  return DECISION_PATH[i + 1]
}

/** Group a flat event list into traces, newest first. */
export function groupTraces(events: readonly AuditEvent[], opts: BuildTraceOptions): Trace[] {
  const byId = new Map<string, AuditEvent[]>()
  for (const e of events) {
    const bucket = byId.get(e.correlationId)
    if (bucket) bucket.push(e)
    else byId.set(e.correlationId, [e])
  }

  const traces: Trace[] = []
  for (const bucket of byId.values()) {
    const t = buildTrace(bucket, opts)
    if (t) traces.push(t)
  }
  return traces.sort((a, b) => b.lastAt - a.lastAt)
}

// ── Scanning ─────────────────────────────────────────────────────────

export interface TraceFilter {
  disposition?: TraceDisposition | "any"
  /** Match traces that touched this stage at all. */
  stage?: AuditStage
  /** Case-insensitive match against the correlation id, headline or user. */
  text?: string
  /** Only traces that had a degraded or errored event. */
  troubleOnly?: boolean
}

/**
 * Filter traces.
 *
 * Every predicate is an AND, and an unset field matches everything, so an empty
 * filter returns the input unchanged. The text search deliberately covers the
 * headline as well as the ids: an operator scanning for "refused" or a market
 * symbol is searching for what happened, not for a uuid they have memorised.
 */
export function scanTraces(traces: readonly Trace[], filter: TraceFilter = {}): Trace[] {
  const needle = filter.text?.trim().toLowerCase() ?? ""
  return traces.filter((t) => {
    if (filter.disposition && filter.disposition !== "any" && t.disposition !== filter.disposition) {
      return false
    }
    if (filter.stage && !t.stagesSeen.includes(filter.stage)) return false
    if (filter.troubleOnly && !t.hadTrouble) return false
    if (needle) {
      const hay = `${t.correlationId} ${t.headline} ${t.userId} ${t.lastStage}`.toLowerCase()
      if (!hay.includes(needle)) return false
    }
    return true
  })
}

// ── Aggregates ───────────────────────────────────────────────────────

export interface TerminalStats {
  traces: number
  running: number
  completed: number
  refused: number
  broken: number
  withTrouble: number
  /** How many entered the decision path at all. */
  enteredDecisionPath: number
  /** How many got as far as an execution intent. */
  reachedIntent: number
  /** How many actually executed. */
  reachedExecution: number
  /** Median duration of traces that are no longer running, in ms. */
  medianSettledMs: number
}

/**
 * Counts for the header strip.
 *
 * `refused` is reported beside `broken` rather than summed into a single
 * "did not complete" figure, because the two mean opposite things about the
 * health of the system.
 */
export function terminalStats(traces: readonly Trace[]): TerminalStats {
  const settled = traces.filter((t) => t.disposition !== "running").map((t) => t.durationMs)
  settled.sort((a, b) => a - b)

  const median =
    settled.length === 0
      ? 0
      : settled.length % 2 === 1
        ? settled[(settled.length - 1) / 2]
        : Math.round((settled[settled.length / 2 - 1] + settled[settled.length / 2]) / 2)

  const reached = (stage: AuditStage) =>
    traces.filter((t) => t.stagesSeen.includes(stage)).length

  return {
    traces: traces.length,
    running: traces.filter((t) => t.disposition === "running").length,
    completed: traces.filter((t) => t.disposition === "completed").length,
    refused: traces.filter((t) => t.disposition === "refused").length,
    broken: traces.filter((t) => t.disposition === "broken").length,
    withTrouble: traces.filter((t) => t.hadTrouble).length,
    enteredDecisionPath: traces.filter((t) => t.furthestDecisionStage !== null).length,
    reachedIntent: reached("execution_intent"),
    reachedExecution: reached("execution"),
    medianSettledMs: median,
  }
}

/**
 * How often each stage refused, busiest first.
 *
 * This is the scan that answers "what is the agent being stopped by", which is
 * the question an operator actually has when a strategy is not trading.
 */
export function refusalsByStage(traces: readonly Trace[]): { stage: AuditStage; count: number }[] {
  const counts = new Map<AuditStage, number>()
  for (const t of traces) {
    if (t.refusedAt) counts.set(t.refusedAt, (counts.get(t.refusedAt) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([stage, count]) => ({ stage, count }))
    .sort((a, b) => b.count - a.count || a.stage.localeCompare(b.stage))
}

/** Plain-language one-liner for a disposition, for the UI and the API alike. */
export const DISPOSITION_NOTE: Record<TraceDisposition, string> = {
  running: "Still in flight.",
  completed: "Ran to the end of its path.",
  refused: "A stage refused it on purpose — the controls working, not a fault.",
  broken: "Stopped without finishing and without a refusal. This is the one to look at.",
}
