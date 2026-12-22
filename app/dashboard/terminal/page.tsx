"use client"

import { useCallback, useEffect, useRef, useState } from "react"

/**
 * The agent terminal — monitor and scan what the agentic layer actually did.
 *
 * The page is built around one visual decision: a refusal is not an error.
 * `refused` is drawn in the same calm teal as a completed trace, because a risk
 * engine stopping a trade is the product working. Only `broken` — stopped
 * without finishing and without a refusal — is drawn in rose, and only its
 * count is given a prominent tile. Colouring every short journey as a problem
 * would train an operator to ignore the colour, which is the failure mode this
 * layout exists to avoid.
 *
 * The chain-integrity line sits above everything else, because if the hash
 * chain is broken then every trace below it is an unreliable record and no
 * amount of green in the rest of the page should reassure anyone.
 */

const mono = { fontFamily: "var(--font-jetbrains), monospace" } as const

const inputCls =
  "bg-black/50 border border-slate-800 px-3 py-2 text-[11px] text-teal-300 outline-none focus:border-teal-500"

type Disposition = "running" | "completed" | "refused" | "broken"

interface Trace {
  correlationId: string
  userId: string
  startedAt: number
  lastAt: number
  durationMs: number
  eventCount: number
  stagesSeen: string[]
  furthestDecisionStage: string | null
  lastStage: string
  lastOutcome: string
  disposition: Disposition
  refusedAt: string | null
  refusedBecause: string | null
  expectedNext: string | null
  hadTrouble: boolean
  headline: string
}

interface Payload {
  scope: { userId: string; note: string }
  traces: Trace[]
  stats: Record<string, number>
  statsUnfiltered: Record<string, number>
  refusals: { stage: string; count: number }[]
  chain: { ok: boolean; brokenAt: number | null; checked: number }
  ledger: Record<string, unknown>
  filter: { applied: boolean }
  stages: {
    decisionPath: string[]
    labels: Record<string, string>
    roles: Record<string, string>
  }
  dispositionNotes: Record<Disposition, string>
}

interface AuditEventRow {
  id: string
  seq: number
  ts: number
  stage: string
  outcome: string
  summary: string
}

/** Refused is deliberately as calm as completed. Only broken is alarming. */
const DISPOSITION_TONE: Record<Disposition, string> = {
  running: "border-amber-500/60 text-amber-300",
  completed: "border-lime-500/60 text-lime-300",
  refused: "border-teal-500/60 text-teal-300",
  broken: "border-rose-500/70 text-rose-300",
}

const OUTCOME_TONE: Record<string, string> = {
  ok: "text-lime-400",
  rejected: "text-teal-300",
  degraded: "text-amber-400",
  error: "text-rose-400",
}

function ago(ts: number): string {
  const s = Math.max(Math.round((Date.now() - ts) / 1000), 0)
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  return `${Math.round(s / 3600)}h ago`
}

function dur(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.round(ms / 60_000)}m`
}

export default function AgentTerminalPage() {
  const [data, setData] = useState<Payload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [live, setLive] = useState(true)
  const [disposition, setDisposition] = useState<Disposition | "any">("any")
  const [stage, setStage] = useState("")
  const [q, setQ] = useState("")
  const [trouble, setTrouble] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const [detail, setDetail] = useState<AuditEventRow[]>([])
  const timer = useRef<ReturnType<typeof setInterval> | null>(null)

  const load = useCallback(async () => {
    const params = new URLSearchParams()
    if (disposition !== "any") params.set("disposition", disposition)
    if (stage) params.set("stage", stage)
    if (q.trim()) params.set("q", q.trim())
    if (trouble) params.set("trouble", "1")
    try {
      const res = await fetch(`/api/terminal?${params.toString()}`)
      if (!res.ok) {
        setError(`terminal unavailable (${res.status})`)
        return
      }
      setData(await res.json())
      setError(null)
    } catch {
      setError("Could not reach the terminal.")
    }
  }, [disposition, stage, q, trouble])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (timer.current) clearInterval(timer.current)
    if (live) {
      timer.current = setInterval(() => void load(), 4000)
    }
    return () => {
      if (timer.current) clearInterval(timer.current)
    }
  }, [live, load])

  async function openTrace(correlationId: string) {
    if (open === correlationId) {
      setOpen(null)
      setDetail([])
      return
    }
    setOpen(correlationId)
    setDetail([])
    try {
      const res = await fetch(`/api/audit?correlationId=${encodeURIComponent(correlationId)}`)
      const body = await res.json()
      setDetail(body.trace ?? [])
    } catch {
      setDetail([])
    }
  }

  const path = data?.stages.decisionPath ?? []
  const labels = data?.stages.labels ?? {}
  const stats = data?.stats ?? {}
  const unfiltered = data?.statsUnfiltered ?? {}

  return (
    <div className="space-y-6">
      <div className="flex items-baseline justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-50">Agent Terminal</h1>
          <p className="text-[11px] text-slate-500 mt-1" style={mono}>
            Every decision the agent made, as a journey rather than a log line. A refusal is the
            controls working — only a silent stall is a fault.
          </p>
        </div>
        <button
          className={`border px-4 py-2 text-[10px] uppercase tracking-widest ${
            live ? "border-teal-500 text-teal-300" : "border-slate-700 text-slate-400"
          }`}
          onClick={() => setLive((v) => !v)}
        >
          {live ? "● live" : "paused"}
        </button>
      </div>

      {/* Chain integrity sits above everything: if this is broken, nothing below is evidence. */}
      {data && (
        <div
          className={`glass-panel border-l-2 p-4 ${
            data.chain.ok ? "border-lime-500/60" : "border-rose-500/70"
          }`}
        >
          <p className={`text-[11px] ${data.chain.ok ? "text-lime-300" : "text-rose-300"}`} style={mono}>
            {data.chain.ok
              ? `Audit chain intact across ${data.chain.checked} retained event(s).`
              : `AUDIT CHAIN BROKEN at entry ${data.chain.brokenAt}. Every trace below is an unreliable record until this is explained.`}
          </p>
        </div>
      )}

      {error && (
        <div className="glass-panel border-l-2 border-amber-500/60 p-4">
          <p className="text-[11px] text-amber-200" style={mono}>
            {error}
          </p>
        </div>
      )}

      {/* Counts. Broken gets its own emphasis; refused deliberately does not read as a fault. */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
        <Tile label="Traces" value={String(stats.traces ?? 0)} tone="text-slate-200" />
        <Tile label="Running" value={String(stats.running ?? 0)} tone="text-amber-300" />
        <Tile label="Completed" value={String(stats.completed ?? 0)} tone="text-lime-300" />
        <Tile label="Refused" value={String(stats.refused ?? 0)} tone="text-teal-300" note="controls working" />
        <Tile
          label="Broken"
          value={String(stats.broken ?? 0)}
          tone={(stats.broken ?? 0) > 0 ? "text-rose-300" : "text-slate-500"}
          note={(stats.broken ?? 0) > 0 ? "look at these" : "none"}
        />
        <Tile label="Median settle" value={dur(stats.medianSettledMs ?? 0)} tone="text-slate-300" />
      </div>

      {/* A filter must never be able to hide a broken trace. */}
      {data?.filter.applied && (unfiltered.broken ?? 0) > (stats.broken ?? 0) && (
        <div className="glass-panel border-l-2 border-rose-500/70 p-4">
          <p className="text-[11px] text-rose-300" style={mono}>
            This filter is hiding {(unfiltered.broken ?? 0) - (stats.broken ?? 0)} broken trace(s).
            {" "}
            <button className="underline" onClick={() => { setDisposition("broken"); setStage(""); setQ(""); setTrouble(false) }}>
              Show them
            </button>
          </p>
        </div>
      )}

      {/* ── Scan bar ── */}
      <div className="glass-panel p-4 flex flex-wrap items-center gap-3">
        <select
          className={inputCls}
          style={mono}
          value={disposition}
          onChange={(e) => setDisposition(e.target.value as Disposition | "any")}
        >
          <option value="any">any outcome</option>
          <option value="running">running</option>
          <option value="completed">completed</option>
          <option value="refused">refused</option>
          <option value="broken">broken</option>
        </select>

        <select className={inputCls} style={mono} value={stage} onChange={(e) => setStage(e.target.value)}>
          <option value="">any stage</option>
          {Object.entries(labels).map(([s, l]) => (
            <option key={s} value={s}>
              {l}
            </option>
          ))}
        </select>

        <input
          className={`${inputCls} flex-1 min-w-[180px]`}
          style={mono}
          placeholder="scan summaries, ids, stages…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />

        <label className="flex items-center gap-2 text-[10px] uppercase tracking-widest text-slate-400">
          <input type="checkbox" checked={trouble} onChange={(e) => setTrouble(e.target.checked)} />
          trouble only
        </label>
      </div>

      <div className="grid lg:grid-cols-3 gap-6">
        {/* ── What is stopping the agent ── */}
        <div className="glass-panel p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-200">What is stopping it</h2>
          {(data?.refusals.length ?? 0) === 0 ? (
            <p className="text-[11px] text-slate-500" style={mono}>
              Nothing refused in this window.
            </p>
          ) : (
            data?.refusals.map((r) => (
              <div key={r.stage} className="flex items-baseline justify-between">
                <span className="text-[11px] text-teal-300" style={mono}>
                  {labels[r.stage] ?? r.stage}
                </span>
                <span className="text-[11px] text-slate-400" style={mono}>
                  {r.count}
                </span>
              </div>
            ))
          )}
          <p className="text-[10px] text-slate-600 pt-2" style={mono}>
            A high count here is usually a policy set tighter than the strategy expects, not a bug.
          </p>
        </div>

        {/* ── Traces ── */}
        <div className="lg:col-span-2 space-y-3">
          <h2 className="text-sm font-semibold text-slate-200">
            Traces{data?.filter.applied ? " (filtered)" : ""}
          </h2>

          {(data?.traces.length ?? 0) === 0 ? (
            <div className="glass-panel p-8 text-center text-[11px] text-slate-500" style={mono}>
              {data ? "No traces match." : "Loading…"}
            </div>
          ) : (
            data?.traces.map((t) => (
              <div key={t.correlationId} className="glass-panel p-4 space-y-3">
                <div className="flex items-baseline justify-between gap-3 flex-wrap">
                  <div className="flex items-baseline gap-2 flex-wrap">
                    <span
                      className={`text-[9px] uppercase tracking-widest border px-1.5 py-0.5 ${DISPOSITION_TONE[t.disposition]}`}
                    >
                      {t.disposition}
                    </span>
                    {t.hadTrouble && (
                      <span className="text-[9px] uppercase tracking-widest border border-amber-500/60 text-amber-400 px-1.5 py-0.5">
                        trouble
                      </span>
                    )}
                    <button
                      className="text-[11px] text-slate-400 hover:text-teal-300 underline"
                      style={mono}
                      onClick={() => void openTrace(t.correlationId)}
                    >
                      {t.correlationId}
                    </button>
                  </div>
                  <span className="text-[10px] text-slate-500" style={mono}>
                    {dur(t.durationMs)} · {t.eventCount} events · {ago(t.lastAt)}
                  </span>
                </div>

                {/* The decision path as a track, so "how far did it get" is one glance. */}
                <div className="flex items-center gap-1 flex-wrap">
                  {path.map((s) => {
                    const seen = t.stagesSeen.includes(s)
                    const isRefusal = t.refusedAt === s
                    const isNext = t.expectedNext === s
                    return (
                      <span
                        key={s}
                        title={labels[s] ?? s}
                        className={`text-[9px] px-1.5 py-0.5 border ${
                          isRefusal
                            ? "border-teal-500/70 text-teal-300"
                            : seen
                              ? "border-lime-500/50 text-lime-300"
                              : isNext
                                ? "border-amber-500/50 text-amber-400 border-dashed"
                                : "border-slate-800 text-slate-700"
                        }`}
                        style={mono}
                      >
                        {labels[s] ?? s}
                        {isRefusal ? " ✕" : ""}
                      </span>
                    )
                  })}
                </div>

                <p className="text-[11px] text-slate-300" style={mono}>
                  {t.headline}
                </p>

                {t.disposition === "refused" && t.refusedBecause && (
                  <p className="text-[10px] text-teal-400 border-l-2 border-teal-500/40 pl-2" style={mono}>
                    Refused at {labels[t.refusedAt ?? ""] ?? t.refusedAt}: {t.refusedBecause}
                  </p>
                )}
                {t.disposition === "broken" && (
                  <p className="text-[10px] text-rose-400 border-l-2 border-rose-500/50 pl-2" style={mono}>
                    {data?.dispositionNotes.broken}
                  </p>
                )}

                {open === t.correlationId && (
                  <div className="border-t border-slate-800 pt-3 space-y-1.5">
                    {detail.length === 0 ? (
                      <p className="text-[10px] text-slate-600" style={mono}>
                        Loading trace…
                      </p>
                    ) : (
                      detail.map((e) => (
                        <div key={e.id} className="flex items-baseline gap-3">
                          <span className="text-[10px] text-slate-600 w-10 shrink-0" style={mono}>
                            #{e.seq}
                          </span>
                          <span className="text-[10px] text-slate-400 w-28 shrink-0" style={mono}>
                            {labels[e.stage] ?? e.stage}
                          </span>
                          <span className={`text-[10px] w-20 shrink-0 ${OUTCOME_TONE[e.outcome] ?? "text-slate-400"}`} style={mono}>
                            {e.outcome}
                          </span>
                          <span className="text-[10px] text-slate-300" style={mono}>
                            {e.summary}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>

      {data && (
        <p className="text-[10px] text-slate-600" style={mono}>
          {data.scope.note}
        </p>
      )}
    </div>
  )
}

function Tile({ label, value, tone, note }: { label: string; value: string; tone: string; note?: string }) {
  const mono = { fontFamily: "var(--font-jetbrains), monospace" } as const
  return (
    <div className="glass-panel p-4">
      <div className="text-[9px] uppercase tracking-widest text-slate-500">{label}</div>
      <div className={`text-lg font-semibold mt-1 ${tone}`} style={mono}>
        {value}
      </div>
      {note && <div className="text-[9px] text-slate-600 mt-0.5">{note}</div>}
    </div>
  )
}
