"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { TradingViewChart } from "@/components/tradingview-chart"

/**
 * Trade desk.
 *
 * One notional, priced on-chain and on every connected exchange, with the
 * rulebook's verdict beside it. The comparison is the point: the cheapest venue
 * genuinely changes with size, so the table re-ranks on every quote rather than
 * showing a fixed preference.
 *
 * The quote is server-side because the rule verdict depends on the user's
 * policy and on whether their stored credential validated — neither of which
 * the client may be trusted to assert about itself.
 */

const mono = { fontFamily: "var(--font-jetbrains), monospace" } as const

const selectCls =
  "w-full bg-black/50 border border-slate-800 px-3 py-2 text-[11px] text-teal-300 outline-none focus:border-teal-500"

type Side = "BUY" | "SELL"
type Kind = "defi_swap" | "cex_spot"
type Venue = "paper" | "live"

interface Market {
  id: string
  base: string
  quote: string
  stable: boolean
  ammFeeBps: number
  cexSpreadBps: number
  markUsd: number
}

interface Violation {
  code: string
  severity: "block" | "reduce" | "note"
  message: string
  origin: "invariant" | "policy"
}

interface Quote {
  kind: Kind
  marketId: string
  exchangeId: string | null
  priceImpactBps: number
  feeBps: number
  spreadBps: number
  totalCostBps: number
  totalCostUsd: number
  effectiveNotionalUsd: number
  route: string[]
  markUsd: number
  baseQuantity: number
  notionalUsd: number
}

interface Plan {
  quote: Quote
  rules: {
    decision: "allow" | "allow_reduced" | "block"
    violations: Violation[]
    approvedNotionalUsd: number
    venue: Venue
    pledgedDonationRatePct: number
  }
  pledge: {
    ratePct: number
    scenarios: { profitUsd: number; donationUsd: number; retainedUsd: number }[]
    permittedBySourcePolicy: boolean
    note: string
  }
  executable: boolean
  executionNote: string
}

const usd = (n: number) =>
  `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <div className="flex items-baseline justify-between">
        <span className="text-[9px] uppercase tracking-widest text-slate-500">{label}</span>
        {hint && <span className="text-[9px] text-slate-600">{hint}</span>}
      </div>
      <div className="mt-1.5">{children}</div>
    </label>
  )
}

function Stat({ label, value, sub, accent = "text-slate-50" }: { label: string; value: string; sub?: string; accent?: string }) {
  return (
    <div className="glass-panel p-4" style={mono}>
      <div className="text-[9px] uppercase tracking-widest text-slate-500">{label}</div>
      <div className={`text-xl font-bold mt-1 tabular-nums ${accent}`}>{value}</div>
      {sub && <div className="text-[10px] text-slate-500 mt-1">{sub}</div>}
    </div>
  )
}

const SEVERITY_STYLE: Record<Violation["severity"], string> = {
  block: "border-rose-500/50 text-rose-300",
  reduce: "border-amber-500/50 text-amber-300",
  note: "border-slate-700 text-slate-400",
}

function ViolationRow({ v }: { v: Violation }) {
  return (
    <div className={`border-l-2 pl-3 py-1.5 ${SEVERITY_STYLE[v.severity]}`}>
      <div className="flex items-baseline gap-2">
        <span className="text-[10px] font-bold">{v.code}</span>
        <span className="text-[8px] uppercase tracking-widest text-slate-600">
          {v.origin === "invariant" ? "invariant" : "your policy"}
        </span>
      </div>
      <div className="text-[10px] text-slate-400 mt-0.5">{v.message}</div>
    </div>
  )
}

export default function TradeDeskPage() {
  const [markets, setMarkets] = useState<Market[]>([])
  const [connected, setConnected] = useState<string[]>([])
  const [catalog, setCatalog] = useState<{ id: string; label: string }[]>([])
  const [liveWired, setLiveWired] = useState(true)

  const [kind, setKind] = useState<Kind>("defi_swap")
  const [marketId, setMarketId] = useState("SOL/USDC")
  const [side, setSide] = useState<Side>("BUY")
  const [notional, setNotional] = useState(2_500)
  const [exchangeId, setExchangeId] = useState("")
  const [venue, setVenue] = useState<Venue>("paper")

  const [plan, setPlan] = useState<Plan | null>(null)
  const [comparison, setComparison] = useState<Quote[]>([])
  const [usedConnected, setUsedConnected] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    fetch("/api/trade/quote")
      .then((r) => r.json())
      .then((d) => {
        if (!live) return
        setMarkets(d.markets ?? [])
        setConnected(d.connectedExchanges ?? [])
        setCatalog(d.catalogExchanges ?? [])
        setLiveWired(Boolean(d.liveExecutionWired))
        const first = (d.connectedExchanges ?? [])[0] ?? (d.catalogExchanges ?? [])[0]?.id
        if (first) setExchangeId(first)
      })
      .catch(() => setError("could not load markets"))
    return () => {
      live = false
    }
  }, [])

  const quote = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch("/api/trade/quote", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind,
          marketId,
          side,
          notionalUsd: notional,
          exchangeId: kind === "cex_spot" ? exchangeId : undefined,
          requestedVenue: venue,
          origin: "manual",
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? "quote failed")
      setPlan(data.plan)
      setComparison(data.comparison ?? [])
      setUsedConnected(Boolean(data.usedConnectedExchanges))
    } catch (e) {
      setPlan(null)
      setError(e instanceof Error ? e.message : "quote failed")
    } finally {
      setLoading(false)
    }
  }, [kind, marketId, side, notional, exchangeId, venue])

  // Re-quote whenever the request changes. Server-side because the verdict
  // depends on policy and credential state the client cannot assert.
  useEffect(() => {
    if (markets.length === 0) return
    if (kind === "cex_spot" && !exchangeId) return
    const t = setTimeout(quote, 180)
    return () => clearTimeout(t)
  }, [markets.length, kind, exchangeId, quote])

  const market = useMemo(() => markets.find((m) => m.id === marketId), [markets, marketId])
  const chartSymbol = useMemo(() => {
    if (!market) return "BINANCE:SOLUSDT"
    return `BINANCE:${market.base}${market.quote === "USDC" ? "USDT" : market.quote}`
  }, [market])

  const exchangeOptions = connected.length > 0 ? connected.map((id) => ({ id, label: id })) : catalog
  const blocked = plan?.rules.decision === "block"

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-50" style={mono}>
          Trade desk
        </h1>
        <p className="text-[11px] text-slate-500 mt-1" style={mono}>
          DeFi swaps and exchange spot, priced against each other and checked against your rules.
        </p>
      </div>

      {!liveWired && (
        <div className="glass-panel border-l-2 border-amber-500/60 p-4" style={mono}>
          <div className="text-[10px] uppercase tracking-widest text-amber-400">Paper only</div>
          <p className="text-[11px] text-slate-400 mt-1.5">
            Live order placement is not wired in this build. Quotes, rule checks and the pledge preview are
            real; fills are simulated and recorded in the audit ledger. Nothing is sent to an exchange.
          </p>
        </div>
      )}

      <div className="grid lg:grid-cols-3 gap-6">
        {/* ── Request ── */}
        <div className="glass-panel p-5 space-y-4" style={mono}>
          <div className="text-[10px] uppercase tracking-widest text-teal-400">Request</div>

          <Field label="Venue type">
            <div className="grid grid-cols-2 gap-2">
              {(["defi_swap", "cex_spot"] as Kind[]).map((k) => (
                <button
                  key={k}
                  onClick={() => setKind(k)}
                  className={`px-3 py-2 text-[10px] border ${
                    kind === k ? "border-teal-500 text-teal-300 bg-teal-500/10" : "border-slate-800 text-slate-500"
                  }`}
                >
                  {k === "defi_swap" ? "DeFi swap" : "Exchange spot"}
                </button>
              ))}
            </div>
          </Field>

          {kind === "cex_spot" && (
            <Field label="Exchange" hint={connected.length > 0 ? "connected" : "no credential stored"}>
              <select value={exchangeId} onChange={(e) => setExchangeId(e.target.value)} className={selectCls}>
                {exchangeOptions.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.label}
                  </option>
                ))}
              </select>
            </Field>
          )}

          <Field label="Market">
            <select value={marketId} onChange={(e) => setMarketId(e.target.value)} className={selectCls}>
              {markets.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id}
                  {m.stable ? " (stable)" : ""}
                </option>
              ))}
            </select>
          </Field>

          <Field label="Side">
            <div className="grid grid-cols-2 gap-2">
              {(["BUY", "SELL"] as Side[]).map((s) => (
                <button
                  key={s}
                  onClick={() => setSide(s)}
                  className={`px-3 py-2 text-[10px] border ${
                    side === s
                      ? s === "BUY"
                        ? "border-lime-500 text-lime-300 bg-lime-500/10"
                        : "border-rose-500 text-rose-300 bg-rose-500/10"
                      : "border-slate-800 text-slate-500"
                  }`}
                >
                  {s}
                </button>
              ))}
            </div>
          </Field>

          <Field label="Notional" hint="USD">
            <input
              type="number"
              min={1}
              value={notional}
              onChange={(e) => setNotional(Math.max(0, Number(e.target.value)))}
              className={selectCls}
            />
          </Field>

          <Field label="Requested venue" hint="rules decide the final one">
            <div className="grid grid-cols-2 gap-2">
              {(["paper", "live"] as Venue[]).map((v) => (
                <button
                  key={v}
                  onClick={() => setVenue(v)}
                  className={`px-3 py-2 text-[10px] border ${
                    venue === v ? "border-teal-500 text-teal-300 bg-teal-500/10" : "border-slate-800 text-slate-500"
                  }`}
                >
                  {v}
                </button>
              ))}
            </div>
          </Field>

          <button
            onClick={quote}
            disabled={loading}
            className="w-full border border-teal-500 text-teal-300 px-3 py-2.5 text-[10px] uppercase tracking-widest hover:bg-teal-500/10 disabled:opacity-40"
          >
            {loading ? "Quoting…" : "Re-quote"}
          </button>

          {error && <div className="text-[10px] text-rose-400">{error}</div>}
        </div>

        {/* ── Plan ── */}
        <div className="lg:col-span-2 space-y-4">
          {plan ? (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <Stat
                  label="Approved size"
                  value={usd(plan.rules.approvedNotionalUsd)}
                  sub={
                    plan.rules.approvedNotionalUsd !== plan.quote.notionalUsd
                      ? `reduced from ${usd(plan.quote.notionalUsd)}`
                      : "as requested"
                  }
                  accent={blocked ? "text-rose-400" : "text-lime-300"}
                />
                <Stat
                  label="Total cost"
                  value={`${plan.quote.totalCostBps} bps`}
                  sub={usd(plan.quote.totalCostUsd)}
                  accent="text-amber-300"
                />
                <Stat
                  label="Routes to"
                  value={plan.rules.venue}
                  sub={plan.executable ? "executable" : "not executable"}
                  accent={plan.rules.venue === "live" ? "text-lime-300" : "text-teal-300"}
                />
                <Stat
                  label="Pledged"
                  value={`${plan.pledge.ratePct}%`}
                  sub={plan.pledge.permittedBySourcePolicy ? "of realized profit" : "yield only — profit retained"}
                  accent="text-teal-300"
                />
              </div>

              <div className="glass-panel p-5" style={mono}>
                <div className="text-[10px] uppercase tracking-widest text-teal-400">Cost breakdown</div>
                <div className="mt-3 grid sm:grid-cols-2 gap-x-8 gap-y-1.5 text-[11px]">
                  {[
                    ["Price impact", `${plan.quote.priceImpactBps} bps`],
                    ["Venue fee", `${plan.quote.feeBps} bps`],
                    ["Half-spread", `${plan.quote.spreadBps} bps`],
                    ["Mark", usd(plan.quote.markUsd)],
                    ["Quantity", `${plan.quote.baseQuantity} ${market?.base ?? ""}`],
                    ["Working after costs", usd(plan.quote.effectiveNotionalUsd)],
                  ].map(([k, v]) => (
                    <div key={k} className="flex justify-between border-b border-slate-800/60 py-1">
                      <span className="text-slate-500">{k}</span>
                      <span className="text-slate-200 tabular-nums">{v}</span>
                    </div>
                  ))}
                </div>
                <div className="mt-3 text-[10px] text-slate-500">
                  Route: <span className="text-teal-400">{plan.quote.route.join(" → ")}</span>
                </div>
              </div>

              <div className="glass-panel p-5" style={mono}>
                <div className="flex items-baseline justify-between">
                  <div className="text-[10px] uppercase tracking-widest text-teal-400">Rulebook</div>
                  <div
                    className={`text-[10px] uppercase tracking-widest ${
                      blocked ? "text-rose-400" : plan.rules.decision === "allow_reduced" ? "text-amber-400" : "text-lime-400"
                    }`}
                  >
                    {plan.rules.decision}
                  </div>
                </div>
                {plan.rules.violations.length === 0 ? (
                  <p className="text-[11px] text-slate-500 mt-2">
                    Nothing to report — this trade is inside every cap and every invariant.
                  </p>
                ) : (
                  <div className="mt-3 space-y-2">
                    {plan.rules.violations.map((v, i) => (
                      <ViolationRow key={`${v.code}-${i}`} v={v} />
                    ))}
                  </div>
                )}
                <p className="text-[10px] text-slate-500 mt-3 border-t border-slate-800 pt-3">
                  {plan.executionNote}
                </p>
              </div>

              <div className="glass-panel p-5" style={mono}>
                <div className="text-[10px] uppercase tracking-widest text-teal-400">
                  What the charity gets if this trade works
                </div>
                <p className="text-[10px] text-slate-500 mt-1.5">{plan.pledge.note}</p>
                <div className="mt-3 space-y-1.5">
                  {plan.pledge.scenarios.map((s, i) => (
                    <div
                      key={i}
                      className="flex items-center justify-between text-[11px] border-b border-slate-800/60 py-1.5"
                    >
                      <span className="text-slate-500">profit {usd(s.profitUsd)}</span>
                      <span className="text-lime-300 tabular-nums">donates {usd(s.donationUsd)}</span>
                      <span className="text-slate-400 tabular-nums">you keep {usd(s.retainedUsd)}</span>
                    </div>
                  ))}
                </div>
                <p className="text-[9px] text-slate-600 mt-3">
                  Scenarios, not forecasts. The desk has no view on where the trade lands; these show what the
                  pledge rate does at three profit levels.
                </p>
              </div>
            </>
          ) : (
            <div className="glass-panel p-8 text-center text-[11px] text-slate-500" style={mono}>
              {loading ? "Quoting…" : "Choose a market to quote."}
            </div>
          )}
        </div>
      </div>

      {/* ── Venue comparison ── */}
      {comparison.length > 0 && (
        <div className="glass-panel p-5" style={mono}>
          <div className="flex items-baseline justify-between">
            <div className="text-[10px] uppercase tracking-widest text-teal-400">
              Same size, every venue — cheapest first
            </div>
            <div className="text-[9px] text-slate-600">
              {usedConnected ? "your connected exchanges" : "full catalog (no credentials stored)"}
            </div>
          </div>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-[11px]">
              <thead>
                <tr className="text-[9px] uppercase tracking-widest text-slate-600 border-b border-slate-800">
                  <th className="text-left py-2">Venue</th>
                  <th className="text-right py-2">Impact</th>
                  <th className="text-right py-2">Fee</th>
                  <th className="text-right py-2">Spread</th>
                  <th className="text-right py-2">Total</th>
                  <th className="text-right py-2">Cost</th>
                </tr>
              </thead>
              <tbody>
                {comparison.map((q, i) => (
                  <tr
                    key={`${q.kind}-${q.exchangeId ?? "chain"}`}
                    className={`border-b border-slate-800/60 ${i === 0 ? "text-lime-300" : "text-slate-300"}`}
                  >
                    <td className="py-2">
                      {q.kind === "defi_swap" ? "On-chain (Jupiter)" : q.exchangeId}
                      {i === 0 && <span className="ml-2 text-[8px] uppercase tracking-widest">best</span>}
                    </td>
                    <td className="text-right tabular-nums">{q.priceImpactBps}</td>
                    <td className="text-right tabular-nums">{q.feeBps}</td>
                    <td className="text-right tabular-nums">{q.spreadBps}</td>
                    <td className="text-right tabular-nums font-bold">{q.totalCostBps} bps</td>
                    <td className="text-right tabular-nums">{usd(q.totalCostUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-[9px] text-slate-600 mt-3">
            On-chain impact grows with size; an exchange taker fee does not. The winner changes with the
            notional, which is why this re-ranks on every quote.
          </p>
        </div>
      )}

      <div className="glass-panel p-2">
        <TradingViewChart symbol={chartSymbol} height={360} />
      </div>
    </div>
  )
}
