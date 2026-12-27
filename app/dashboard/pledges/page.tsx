"use client"

import { useCallback, useEffect, useState } from "react"

/**
 * The pledge pool — charity-bound money that has not settled yet.
 *
 * The whole page is organised around one distinction the product depends on:
 * an earmarked amount is not a donation until it settles. So the totals row
 * never shows a single "donated" figure, the state of every bag is written out
 * in words next to the number, and the only tile tinted as money delivered is
 * the settled one. A bag that is riding on a trade is tinted amber, because it
 * can still shrink.
 *
 * The compounding figure is shown signed and can be negative. A pool UI that
 * only ever shows growth would be lying by omission about what re-staking is.
 */

const mono = { fontFamily: "var(--font-jetbrains), monospace" } as const

const inputCls =
  "w-full bg-black/50 border border-slate-800 px-3 py-2 text-[11px] text-teal-300 outline-none focus:border-teal-500"

const btnPrimary =
  "border border-teal-500 text-teal-300 px-4 py-2 text-[10px] uppercase tracking-widest hover:bg-teal-500/10 disabled:opacity-40"
const btnGhost =
  "border border-slate-700 text-slate-400 px-4 py-2 text-[10px] uppercase tracking-widest hover:bg-slate-800/40 disabled:opacity-40"

type PledgeState = "pledged" | "locked" | "settled"

interface Pledge {
  id: string
  charityId: string
  amountUsd: number
  originalAmountUsd: number
  source: "yield" | "realized_profit"
  state: PledgeState
  originTradeId: string
  restakeCount: number
  restakeNetUsd: number
  atRiskUsd: number
  stateLabel: string
  countsAsDonated: boolean
  compoundedUsd: number
}

interface Totals {
  pledgedUsd: number
  lockedUsd: number
  settledUsd: number
  atRiskUsd: number
  compoundedUsd: number
}

interface RestakePolicy {
  allowPledgeRestake: boolean
  maxRestakeCount: number
  maxPledgeAtRiskPct: number
}

interface Violation {
  code: string
  detail: string
  origin: "invariant" | "policy"
  severity: "block" | "note"
}

interface Charity {
  id: string
  name: string
  verified?: boolean
}

interface SplitChoice {
  ratePct: number
  pledgeUsd: number
  keptUsd: number
  raisedToPledgeFloor: boolean
  exceedsDailyCap: boolean
}

/** A question the agent raised against one closed trade. */
interface Prompt {
  id: string
  tradeId: string
  charityId: string
  profitUsd: number
  choices: SplitChoice[]
  floorRatePct: number
  state: "open" | "answered" | "auto_resolved"
  msUntilExpiry: number
  expired: boolean
}

function hoursLeft(ms: number): string {
  const h = Math.floor(ms / 3_600_000)
  if (h >= 1) return `${h}h left to answer`
  const m = Math.max(Math.round(ms / 60_000), 0)
  return `${m}m left to answer`
}

function usd(v: number): string {
  const sign = v < 0 ? "-" : ""
  return `${sign}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

const STATE_TONE: Record<PledgeState, string> = {
  pledged: "border-amber-500/60 text-amber-300",
  locked: "border-teal-500/60 text-teal-300",
  settled: "border-lime-500/60 text-lime-300",
}

export default function PledgePoolPage() {
  const [pledges, setPledges] = useState<Pledge[]>([])
  const [totals, setTotals] = useState<Totals | null>(null)
  const [policy, setPolicy] = useState<RestakePolicy | null>(null)
  const [storage, setStorage] = useState("")
  const [reporting, setReporting] = useState("")
  const [charities, setCharities] = useState<Charity[]>([])
  const [violations, setViolations] = useState<Violation[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // Funding a new bag.
  const [charityId, setCharityId] = useState("")
  const [amountUsd, setAmountUsd] = useState(250)

  // The "give 10% or 5%?" preview is computed locally from the same rates the
  // server uses, so the page can show it without a round trip per keystroke.
  // The *real* prompts below come from the server and are answered there.
  const [profitUsd, setProfitUsd] = useState(10_000)
  const [floorPct, setFloorPct] = useState(10)

  // Questions the agent has actually raised against closed trades.
  const [pending, setPending] = useState<Prompt[]>([])
  const [lapsed, setLapsed] = useState<Prompt[]>([])
  const [floorNote, setFloorNote] = useState("")

  const load = useCallback(async () => {
    try {
      const [poolRes, charityRes, rulesRes, promptRes] = await Promise.all([
        fetch("/api/donations/pledges"),
        fetch("/api/charities"),
        fetch("/api/rules"),
        fetch("/api/donations/prompts"),
      ])
      const pool = await poolRes.json()
      setPledges(pool.pledges ?? [])
      setTotals(pool.totals ?? null)
      setPolicy(pool.restakePolicy ?? null)
      setStorage(pool.storage ?? "")
      setReporting(pool.reporting ?? "")

      const asks = await promptRes.json()
      setPending(asks.pending ?? [])
      setLapsed(asks.lapsed ?? [])
      setFloorNote(asks.floorNote ?? "")

      const cs = await charityRes.json()
      const list: Charity[] = Array.isArray(cs) ? cs : (cs.charities ?? [])
      setCharities(list)
      if (!charityId && list.length > 0) setCharityId(list[0].id)

      const rules = await rulesRes.json()
      if (typeof rules?.policy?.pledgedMinRatePct === "number") {
        setFloorPct(rules.policy.pledgedMinRatePct)
      }
    } catch {
      setError("Could not load the pledge pool.")
    }
  }, [charityId])

  useEffect(() => {
    void load()
  }, [load])

  /** Answer a real prompt. The server funds the bag; this page just reloads. */
  async function answerAsk(promptId: string, ratePct: number) {
    setBusy(true)
    setError(null)
    setViolations([])
    try {
      const res = await fetch("/api/donations/prompts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "answer", promptId, ratePct }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(
          res.status === 401
            ? "Sign in to answer a donation prompt."
            : (data.error ?? "refused")
        )
        setViolations(data.violations ?? [])
      } else {
        setViolations(data.violations ?? [])
        await load()
      }
    } catch {
      setError("Request failed.")
    } finally {
      setBusy(false)
    }
  }

  async function act(body: Record<string, unknown>) {
    setBusy(true)
    setError(null)
    setViolations([])
    try {
      const res = await fetch("/api/donations/pledges", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(
          res.status === 401
            ? "Sign in to manage a pledge. Reading the pool is public; changing it is not."
            : (data.error ?? "refused")
        )
        setViolations(data.violations ?? [])
      } else {
        setViolations(data.violations ?? [])
        await load()
      }
    } catch {
      setError("Request failed.")
    } finally {
      setBusy(false)
    }
  }

  // Mirrors `proposeSplits`: rates below the public pledge are raised to it and
  // then collapse into it, so a 10% floor turns [5, 10, 25] into [10, 25].
  const choices: SplitChoice[] = (() => {
    if (!(profitUsd > 0)) return []
    const seen = new Set<number>()
    const out: SplitChoice[] = []
    for (const raw of [5, 10, 25]) {
      const raised = raw < floorPct
      const ratePct = Math.max(raw, floorPct)
      if (seen.has(ratePct)) continue
      seen.add(ratePct)
      const pledgeUsd = Math.round(((profitUsd * ratePct) / 100) * 100) / 100
      out.push({
        ratePct,
        pledgeUsd,
        keptUsd: Math.round((profitUsd - pledgeUsd) * 100) / 100,
        raisedToPledgeFloor: raised,
        exceedsDailyCap: false,
      })
    }
    return out
  })()

  const restakeOff = policy && !policy.allowPledgeRestake

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-50">Pledge Pool</h1>
        <p className="text-[11px] text-slate-500 mt-1" style={mono}>
          Profit earmarked for a charity, before it settles. A bag can be let ride on another
          trade to grow the eventual gift — which means it can also shrink.
        </p>
      </div>

      {/* The one thing this page exists to keep straight. */}
      <div className="glass-panel border-l-2 border-amber-500/60 p-4">
        <p className="text-[11px] text-amber-200" style={mono}>
          {reporting ||
            "Only settled money means the charity has it. A pledged amount is still at risk and is never reported as donated."}
        </p>
      </div>

      {/* Questions the agent raised. These are decisions, so they sit above the
          numbers rather than below them. */}
      {pending.length > 0 && (
        <div className="space-y-3">
          <h2 className="text-sm font-semibold text-slate-200">
            {pending.length} trade{pending.length === 1 ? "" : "s"} waiting on you
          </h2>
          {floorNote && (
            <p className="text-[10px] text-slate-500" style={mono}>
              {floorNote}
            </p>
          )}
          {pending.map((ask) => {
            const charity = charities.find((c) => c.id === ask.charityId)
            return (
              <div key={ask.id} className="glass-panel border-l-2 border-teal-500/60 p-5 space-y-3">
                <div className="flex items-baseline justify-between flex-wrap gap-2">
                  <p className="text-[12px] text-slate-200" style={mono}>
                    <span className="text-lime-300">{usd(ask.profitUsd)}</span> profit on{" "}
                    <span className="text-slate-400">{ask.tradeId}</span>. How much goes to{" "}
                    {charity?.name ?? ask.charityId}?
                  </p>
                  <span className="text-[10px] text-amber-400" style={mono}>
                    {hoursLeft(ask.msUntilExpiry)}
                  </span>
                </div>

                <div className="flex flex-wrap gap-2">
                  {ask.choices.map((c) => (
                    <button
                      key={c.ratePct}
                      className="border border-teal-500 text-teal-300 px-4 py-2 text-[11px] hover:bg-teal-500/10 disabled:opacity-40"
                      style={mono}
                      disabled={busy}
                      onClick={() => void answerAsk(ask.id, c.ratePct)}
                    >
                      {c.ratePct}% · {usd(c.pledgeUsd)}
                    </button>
                  ))}
                  <button
                    className="border border-slate-700 text-slate-400 px-4 py-2 text-[11px] hover:bg-slate-800/40 disabled:opacity-40"
                    style={mono}
                    disabled={busy}
                    title={`Your pledge of ${ask.floorRatePct}% still applies`}
                    onClick={() => void answerAsk(ask.id, ask.floorRatePct)}
                  >
                    just my pledge · {ask.floorRatePct}%
                  </button>
                </div>

                <p className="text-[10px] text-slate-600" style={mono}>
                  Ignore this and your pledged {ask.floorRatePct}% applies when the window closes. A
                  pledge that lapses when you stop clicking is not a pledge.
                </p>
              </div>
            )
          })}
        </div>
      )}

      {/* Lapsed but unsettled: the gap this build cannot close without a scheduler. */}
      {lapsed.length > 0 && (
        <div className="glass-panel border-l-2 border-amber-500/60 p-4">
          <p className="text-[11px] text-amber-200" style={mono}>
            {lapsed.length} prompt(s) passed their window and are still waiting to settle at your
            pledged minimum. This build has no scheduler, so that happens when a sweep runs.
          </p>
        </div>
      )}

      {totals && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <Tile label="Pledged · at risk" value={usd(totals.pledgedUsd)} tone="text-amber-300" note="not donated" />
          <Tile label="Locked" value={usd(totals.lockedUsd)} tone="text-teal-300" note="out of trading" />
          <Tile label="Settled" value={usd(totals.settledUsd)} tone="text-lime-300" note="charity has it" />
          <Tile label="Riding now" value={usd(totals.atRiskUsd)} tone="text-amber-400" note="on an open trade" />
          <Tile
            label="Compounded"
            value={usd(totals.compoundedUsd)}
            tone={totals.compoundedUsd < 0 ? "text-rose-400" : "text-lime-400"}
            note={totals.compoundedUsd < 0 ? "re-staking has cost" : "re-staking has added"}
          />
        </div>
      )}

      <div className="grid lg:grid-cols-2 gap-6">
        {/* ── The agent's split prompt ── */}
        <div className="glass-panel p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-200">How much of this trade goes to charity?</h2>
            <p className="text-[10px] text-slate-500 mt-1" style={mono}>
              What the agent asks when a trade closes in profit. Rates below your public pledge of{" "}
              {floorPct}% are raised to it.
            </p>
          </div>

          <label className="block">
            <span className="text-[10px] uppercase tracking-widest text-slate-500">Realized profit (USD)</span>
            <input
              type="number"
              className={`${inputCls} mt-1.5`}
              style={mono}
              value={profitUsd}
              onChange={(e) => setProfitUsd(Number(e.target.value))}
            />
          </label>

          {choices.length === 0 ? (
            <p className="text-[11px] text-slate-500" style={mono}>
              {profitUsd < 0
                ? "This trade is down. There is no profit to split, and a loss is never donated."
                : "This trade is flat. There is nothing to split yet."}
            </p>
          ) : (
            <div className="space-y-2">
              {choices.map((c) => (
                <div
                  key={c.ratePct}
                  className="border border-slate-800 p-3 flex items-baseline justify-between gap-3"
                >
                  <div>
                    <span className="text-teal-300 text-sm font-semibold" style={mono}>
                      {c.ratePct}%
                    </span>
                    {c.raisedToPledgeFloor && (
                      <span className="text-[10px] text-amber-400 ml-2">raised to your pledge</span>
                    )}
                  </div>
                  <div className="text-right" style={mono}>
                    <div className="text-[11px] text-lime-300">{usd(c.pledgeUsd)} to charity</div>
                    <div className="text-[10px] text-slate-500">{usd(c.keptUsd)} kept</div>
                  </div>
                </div>
              ))}
            </div>
          )}

          <p className="text-[10px] text-slate-600" style={mono}>
            Setting a profit threshold gives the charity a larger share when a trade clears it. Clearing
            the bar never pays you more — it pays the charity more — so this is a conditional transfer on
            a position you already hold, not a wager. No pooled staking is implemented.
          </p>
        </div>

        {/* ── Open a bag ── */}
        <div className="glass-panel p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-200">Earmark profit for a charity</h2>
            <p className="text-[10px] text-slate-500 mt-1" style={mono}>
              Only realized profit and yield can fund a bag. Principal never can, and a direct gift is
              donated rather than staked.
            </p>
          </div>

          <label className="block">
            <span className="text-[10px] uppercase tracking-widest text-slate-500">Charity</span>
            <select
              className={`${inputCls} mt-1.5`}
              style={mono}
              value={charityId}
              onChange={(e) => setCharityId(e.target.value)}
            >
              {charities.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className="text-[10px] uppercase tracking-widest text-slate-500">Amount (USD)</span>
            <input
              type="number"
              className={`${inputCls} mt-1.5`}
              style={mono}
              value={amountUsd}
              onChange={(e) => setAmountUsd(Number(e.target.value))}
            />
          </label>

          <button
            className={btnPrimary}
            disabled={busy || !charityId}
            onClick={() =>
              void act({
                action: "fund",
                charityId,
                amountUsd,
                source: "realized_profit",
                originTradeId: "manual",
              })
            }
          >
            Earmark it
          </button>

          {policy && (
            <div className="border-l-2 border-slate-700 pl-3 space-y-1">
              <p className="text-[10px] text-slate-500" style={mono}>
                Re-staking: {policy.allowPledgeRestake ? "on" : "off"} · up to {policy.maxRestakeCount}{" "}
                ride(s) · at most {policy.maxPledgeAtRiskPct}% of a bag at risk at once
              </p>
              {restakeOff && (
                <p className="text-[10px] text-amber-400" style={mono}>
                  Letting a bag ride is off in your Base Rules. Turn it on there to compound a gift.
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      {(error || violations.length > 0) && (
        <div className="glass-panel border-l-2 border-amber-500/60 p-4 space-y-2">
          {error && (
            <p className="text-[11px] text-amber-200" style={mono}>
              {error}
            </p>
          )}
          {violations.map((v, i) => (
            <div key={`${v.code}-${i}`} className="flex items-baseline gap-2 flex-wrap">
              <span
                className={`text-[9px] uppercase tracking-widest border px-1.5 py-0.5 ${
                  v.origin === "invariant" ? "border-rose-500/60 text-rose-300" : "border-slate-600 text-slate-400"
                }`}
              >
                {v.origin === "invariant" ? "invariant" : "your policy"}
              </span>
              <span className="text-[11px] text-slate-300" style={mono}>
                {v.detail}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* ── The bags ── */}
      <div className="space-y-3">
        <h2 className="text-sm font-semibold text-slate-200">Your bags</h2>
        {pledges.length === 0 ? (
          <div className="glass-panel p-8 text-center text-[11px] text-slate-500" style={mono}>
            No bags yet. Earmark some realized profit above to open one.
          </div>
        ) : (
          pledges.map((p) => {
            const charity = charities.find((c) => c.id === p.charityId)
            return (
              <div key={p.id} className="glass-panel p-5 space-y-3">
                <div className="flex items-baseline justify-between flex-wrap gap-2">
                  <div className="flex items-baseline gap-3 flex-wrap">
                    <span className="text-slate-100 text-sm font-semibold">
                      {charity?.name ?? p.charityId}
                    </span>
                    <span
                      className={`text-[9px] uppercase tracking-widest border px-1.5 py-0.5 ${STATE_TONE[p.state]}`}
                    >
                      {p.stateLabel}
                    </span>
                    {p.atRiskUsd > 0 && (
                      <span className="text-[10px] text-amber-400" style={mono}>
                        {usd(p.atRiskUsd)} riding
                      </span>
                    )}
                  </div>
                  <div className="text-right" style={mono}>
                    <div className="text-teal-300 text-base font-semibold">{usd(p.amountUsd)}</div>
                    <div className="text-[10px] text-slate-500">
                      opened at {usd(p.originalAmountUsd)}
                      {p.compoundedUsd !== 0 && (
                        <span className={p.compoundedUsd < 0 ? " text-rose-400" : " text-lime-400"}>
                          {" "}
                          · {p.compoundedUsd > 0 ? "+" : ""}
                          {usd(p.compoundedUsd)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="text-[10px] text-slate-500" style={mono}>
                  funded by {p.source === "yield" ? "yield" : "realized profit"} · {p.restakeCount} ride(s)
                  {p.countsAsDonated ? " · received by the charity" : " · not yet donated"}
                </div>

                {p.state === "pledged" && (
                  <div className="flex flex-wrap gap-2 items-center">
                    {p.atRiskUsd > 0 ? (
                      <>
                        <span className="text-[10px] text-slate-500 mr-1" style={mono}>
                          resolve the open ride:
                        </span>
                        <button
                          className={btnPrimary}
                          disabled={busy}
                          onClick={() =>
                            void act({ action: "resolve", pledgeId: p.id, pnlUsd: p.atRiskUsd * 0.5 })
                          }
                        >
                          won +50%
                        </button>
                        <button
                          className={btnGhost}
                          disabled={busy}
                          onClick={() => void act({ action: "resolve", pledgeId: p.id, pnlUsd: -p.atRiskUsd })}
                        >
                          lost the stake
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          className={btnGhost}
                          disabled={busy || !policy?.allowPledgeRestake}
                          title={restakeOff ? "Re-staking is off in your Base Rules" : undefined}
                          onClick={() =>
                            void act({
                              action: "restake",
                              pledgeId: p.id,
                              stakeUsd: (p.amountUsd * (policy?.maxPledgeAtRiskPct ?? 25)) / 100,
                            })
                          }
                        >
                          Let it ride
                        </button>
                        <button className={btnPrimary} disabled={busy} onClick={() => void act({ action: "lock", pledgeId: p.id })}>
                          Lock for the charity
                        </button>
                      </>
                    )}
                  </div>
                )}

                {p.state === "locked" && (
                  <button className={btnPrimary} disabled={busy} onClick={() => void act({ action: "settle", pledgeId: p.id })}>
                    Settle (simulated)
                  </button>
                )}
              </div>
            )
          })
        )}
      </div>

      {storage && (
        <p className="text-[10px] text-slate-600" style={mono}>
          {storage}
        </p>
      )}
    </div>
  )
}

function Tile({
  label,
  value,
  tone,
  note,
}: {
  label: string
  value: string
  tone: string
  note: string
}) {
  const mono = { fontFamily: "var(--font-jetbrains), monospace" } as const
  return (
    <div className="glass-panel p-4">
      <div className="text-[9px] uppercase tracking-widest text-slate-500">{label}</div>
      <div className={`text-lg font-semibold mt-1 ${tone}`} style={mono}>
        {value}
      </div>
      <div className="text-[9px] text-slate-600 mt-0.5">{note}</div>
    </div>
  )
}
