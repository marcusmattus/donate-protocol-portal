"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { CHARITIES } from "@/lib/demo-data"

/**
 * Give — the donation rails, priced against each other.
 *
 * Five ways to donate, each with a different custodian, settlement moment and
 * fee shape. The ranking by net-to-charity is live rather than static because a
 * flat exchange withdrawal fee and a per-transfer network fee cross over as the
 * gift changes size: at $20 the cheapest rail is not the one that wins at
 * $20,000.
 *
 * A rail the user's policy has not enabled is still shown, greyed, with what it
 * would cost. Hiding it would make the page a shorter list; showing it makes it
 * a decision.
 */

const mono = { fontFamily: "var(--font-jetbrains), monospace" } as const

const inputCls =
  "w-full bg-black/50 border border-slate-800 px-3 py-2 text-[11px] text-teal-300 outline-none focus:border-teal-500"

interface RailQuote {
  railId: string
  label: string
  grossUsd: number
  flatFeeUsd: number
  variableFeeUsd: number
  totalFeeUsd: number
  netToCharityUsd: number
  feeSharePct: number
  installments: number
  warning: string | null
}

interface RailRow {
  rail: {
    id: string
    label: string
    summary: string
    custodian: string
    settlement: string
    source: string
    needsExchange: boolean
    recurring: boolean
    tradeoff: string
  }
  available: boolean
  enabled: boolean
  missing: { code: string; label: string; why: string }[]
  quote: RailQuote | null
  settlementLabel: string
  custodianLabel: string
}

interface RailsResponse {
  amountUsd: number
  rails: RailRow[]
  ranked: RailQuote[]
  donatedTodayUsd: number
  dailyCapUsd: number
  minDonationUsd: number
  deferredBalanceUsd: number
  totalsByRail: { railId: string; count: number; grossUsd: number; netUsd: number; feeUsd: number }[]
  validatedExchanges: string[]
  settlement: string
  storage: string
}

const usd = (n: number) =>
  `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const SOURCE_LABEL: Record<string, string> = {
  gift: "Your own funds",
  yield: "Yield only",
  realized_profit: "Realized trading profit",
  managed_principal: "Managed principal",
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

export default function GivePage() {
  const [amount, setAmount] = useState(250)
  const [charityId, setCharityId] = useState(CHARITIES[0]?.id ?? "")
  const [installments, setInstallments] = useState(1)
  const [exchangeId, setExchangeId] = useState("")

  const [data, setData] = useState<RailsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [giving, setGiving] = useState<string | null>(null)
  const [receipt, setReceipt] = useState<any>(null)
  const [refusal, setRefusal] = useState<{ railId: string; violations: any[] } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const params = new URLSearchParams({ amountUsd: String(amount) })
      if (exchangeId) params.set("exchangeId", exchangeId)
      const res = await fetch(`/api/donations/rails?${params}`)
      const d = (await res.json()) as RailsResponse
      setData(d)
      if (!exchangeId && d.validatedExchanges?.[0]) setExchangeId(d.validatedExchanges[0])
    } catch {
      setError("could not load rails")
    } finally {
      setLoading(false)
    }
  }, [amount, exchangeId])

  useEffect(() => {
    const t = setTimeout(load, 180)
    return () => clearTimeout(t)
  }, [load])

  async function give(railId: string) {
    setGiving(railId)
    setError(null)
    setRefusal(null)
    setReceipt(null)
    try {
      const res = await fetch("/api/donations/rails", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ railId, amountUsd: amount, charityId, installments, exchangeId: exchangeId || undefined }),
      })
      const d = await res.json()
      if (res.status === 422) {
        setRefusal({ railId, violations: d.verdict?.violations ?? [] })
        return
      }
      if (!res.ok || !d.ok) throw new Error(d.error ?? "donation failed")
      setReceipt(d.receipt)
      load()
    } catch (e) {
      setError(e instanceof Error ? e.message : "donation failed")
    } finally {
      setGiving(null)
    }
  }

  const charity = useMemo(() => CHARITIES.find((c) => c.id === charityId), [charityId])
  const capUsed = data ? Math.min(100, (data.donatedTodayUsd / Math.max(1, data.dailyCapUsd)) * 100) : 0
  const best = data?.ranked[0]

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-50" style={mono}>
          Give
        </h1>
        <p className="text-[11px] text-slate-500 mt-1" style={mono}>
          Five rails to the same charity. Which one delivers most depends on how much you are giving.
        </p>
      </div>

      <div className="glass-panel border-l-2 border-amber-500/60 p-4" style={mono}>
        <div className="text-[10px] uppercase tracking-widest text-amber-400">Simulated settlement</div>
        <p className="text-[11px] text-slate-400 mt-1.5">
          The rule checks, the fee maths and the ledger are real. Nothing is broadcast to a chain and no
          exchange withdrawal endpoint is called — a receipt here is a simulated reference, not a transfer.
        </p>
      </div>

      <div className="grid lg:grid-cols-4 gap-4">
        <Stat
          label="Today's giving"
          value={usd(data?.donatedTodayUsd ?? 0)}
          sub={`of ${usd(data?.dailyCapUsd ?? 0)} cap`}
          accent="text-lime-300"
        />
        <Stat
          label="Accruing below floor"
          value={usd(data?.deferredBalanceUsd ?? 0)}
          sub={`floor is ${usd(data?.minDonationUsd ?? 0)}`}
          accent="text-teal-300"
        />
        <Stat
          label="Best rail at this size"
          value={best ? best.label : "—"}
          sub={best ? `${usd(best.netToCharityUsd)} delivered` : undefined}
          accent="text-teal-300"
        />
        <Stat
          label="Validated exchanges"
          value={String(data?.validatedExchanges.length ?? 0)}
          sub={data?.validatedExchanges.join(", ") || "none stored"}
        />
      </div>

      <div className="glass-panel p-5" style={mono}>
        <div className="text-[10px] uppercase tracking-widest text-teal-400">Daily cap</div>
        <div className="mt-2 h-1.5 bg-slate-900 overflow-hidden">
          <div
            className={`h-full ${capUsed > 90 ? "bg-rose-500" : capUsed > 60 ? "bg-amber-500" : "bg-lime-500"}`}
            style={{ width: `${capUsed}%` }}
          />
        </div>
        <div className="text-[9px] text-slate-600 mt-2">
          {data?.storage ?? ""}
        </div>
      </div>

      {/* ── Request ── */}
      <div className="glass-panel p-5 grid md:grid-cols-4 gap-4" style={mono}>
        <label className="block">
          <span className="text-[9px] uppercase tracking-widest text-slate-500">Amount (USD)</span>
          <input
            type="number"
            min={0}
            value={amount}
            onChange={(e) => setAmount(Math.max(0, Number(e.target.value)))}
            className={`${inputCls} mt-1.5`}
          />
        </label>
        <label className="block">
          <span className="text-[9px] uppercase tracking-widest text-slate-500">Charity</span>
          <select value={charityId} onChange={(e) => setCharityId(e.target.value)} className={`${inputCls} mt-1.5`}>
            {CHARITIES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.verified ? "" : " (unverified)"}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="text-[9px] uppercase tracking-widest text-slate-500">Installments</span>
          <input
            type="number"
            min={1}
            max={365}
            value={installments}
            onChange={(e) => setInstallments(Math.max(1, Number(e.target.value)))}
            className={`${inputCls} mt-1.5`}
          />
        </label>
        <label className="block">
          <span className="text-[9px] uppercase tracking-widest text-slate-500">Exchange</span>
          <select value={exchangeId} onChange={(e) => setExchangeId(e.target.value)} className={`${inputCls} mt-1.5`}>
            <option value="">none</option>
            {["kraken", "binance", "bybit", "coinbase", "okx", "kucoin"].map((id) => (
              <option key={id} value={id}>
                {id}
                {data?.validatedExchanges.includes(id) ? " ✓" : ""}
              </option>
            ))}
          </select>
        </label>
      </div>

      {charity && !charity.verified && (
        <div className="glass-panel border-l-2 border-rose-500/60 p-4" style={mono}>
          <div className="text-[10px] uppercase tracking-widest text-rose-400">Unverified destination</div>
          <p className="text-[11px] text-slate-400 mt-1.5">
            Every rail will refuse this charity. Only verified charities can receive funds — a donation cannot
            be recalled once it settles, so an unverified destination is an arbitrary address with a label.
          </p>
        </div>
      )}

      {/* ── Rails ── */}
      <div className="grid lg:grid-cols-2 gap-4">
        {(data?.rails ?? []).map((row) => {
          const q = row.quote
          const dim = !row.available
          return (
            <div
              key={row.rail.id}
              className={`glass-panel p-5 ${dim ? "opacity-60" : ""} ${
                best?.railId === row.rail.id && row.available ? "border border-lime-500/40" : ""
              }`}
              style={mono}
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="text-[13px] font-bold text-slate-50">{row.rail.label}</div>
                  <div className="text-[10px] text-slate-500 mt-0.5">{row.rail.summary}</div>
                </div>
                <div className="text-right shrink-0">
                  {q && <div className="text-lg font-bold text-lime-300 tabular-nums">{usd(q.netToCharityUsd)}</div>}
                  <div className="text-[9px] text-slate-600">delivered</div>
                </div>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1 text-[10px]">
                {[
                  ["Custody", row.custodianLabel],
                  ["Arrives", row.settlementLabel],
                  ["Funded by", SOURCE_LABEL[row.rail.source] ?? row.rail.source],
                  ["Fees", q ? `${usd(q.totalFeeUsd)} (${q.feeSharePct}%)` : "—"],
                ].map(([k, v]) => (
                  <div key={k} className="flex justify-between border-b border-slate-800/60 py-0.5">
                    <span className="text-slate-600">{k}</span>
                    <span className="text-slate-300">{v}</span>
                  </div>
                ))}
              </div>

              <p className="text-[10px] text-slate-500 mt-3 italic">{row.rail.tradeoff}</p>

              {q?.warning && (
                <div className="mt-3 border-l-2 border-amber-500/60 pl-3 text-[10px] text-amber-300">
                  {q.warning}
                </div>
              )}

              {!row.enabled && (
                <div className="mt-3 border-l-2 border-slate-700 pl-3 text-[10px] text-slate-500">
                  Not enabled in your rules. Switch it on under{" "}
                  <a href="/dashboard/rules" className="text-teal-400 underline">
                    base rules
                  </a>
                  .
                </div>
              )}

              {row.enabled && row.missing.length > 0 && (
                <div className="mt-3 space-y-1.5">
                  {row.missing.map((m) => (
                    <div key={m.code} className="border-l-2 border-amber-500/50 pl-3 text-[10px]">
                      <div className="text-amber-300">Needs: {m.label}</div>
                      <div className="text-slate-500">{m.why}</div>
                    </div>
                  ))}
                </div>
              )}

              {refusal?.railId === row.rail.id && (
                <div className="mt-3 space-y-1.5">
                  {refusal.violations.map((v: any, i: number) => (
                    <div key={i} className="border-l-2 border-rose-500/50 pl-3 text-[10px]">
                      <div className="text-rose-300">{v.code}</div>
                      <div className="text-slate-500">{v.message}</div>
                    </div>
                  ))}
                </div>
              )}

              <button
                onClick={() => give(row.rail.id)}
                disabled={!row.available || giving !== null || amount <= 0}
                className="mt-4 w-full border border-teal-500 text-teal-300 px-3 py-2 text-[10px] uppercase tracking-widest hover:bg-teal-500/10 disabled:opacity-30 disabled:cursor-not-allowed"
              >
                {giving === row.rail.id ? "Routing…" : `Give ${usd(amount)} via this rail`}
              </button>
            </div>
          )
        })}
      </div>

      {loading && !data && (
        <div className="glass-panel p-8 text-center text-[11px] text-slate-500" style={mono}>
          Loading rails…
        </div>
      )}

      {error && (
        <div className="glass-panel border-l-2 border-rose-500/60 p-4 text-[11px] text-rose-300" style={mono}>
          {error}
        </div>
      )}

      {/* ── Receipt ── */}
      {receipt && (
        <div className="glass-panel border border-lime-500/40 p-5" style={mono}>
          <div className="flex items-baseline justify-between">
            <div className="text-[10px] uppercase tracking-widest text-lime-400">
              {receipt.deferred ? "Accrued below the floor" : "Routed"}
            </div>
            <div className="text-[9px] text-slate-600">simulated</div>
          </div>
          <div className="mt-3 grid sm:grid-cols-2 gap-x-8 gap-y-1 text-[11px]">
            {[
              ["Rail", receipt.railLabel],
              ["Charity", receipt.charity.name],
              ["Gross", usd(receipt.grossUsd)],
              ["Delivered", usd(receipt.netUsd)],
              ["Fees", usd(receipt.feeUsd)],
              ["Arrives", receipt.settlementLabel],
              ["Reference", receipt.reference],
              ["Correlation", receipt.correlationId],
            ].map(([k, v]) => (
              <div key={k} className="flex justify-between border-b border-slate-800/60 py-1">
                <span className="text-slate-500">{k}</span>
                <span className="text-slate-200 truncate ml-3">{v}</span>
              </div>
            ))}
          </div>
          {receipt.deferred && (
            <p className="text-[10px] text-slate-500 mt-3">
              Below the dust floor, so it is accruing rather than transferring — the network fee would have
              taken too much of it. It will go out once the balance clears the floor.
            </p>
          )}
        </div>
      )}

      {/* ── Ranking ── */}
      {data && data.ranked.length > 0 && (
        <div className="glass-panel p-5" style={mono}>
          <div className="text-[10px] uppercase tracking-widest text-teal-400">
            {usd(data.amountUsd)} across every rail — most delivered first
          </div>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-[11px]">
              <thead>
                <tr className="text-[9px] uppercase tracking-widest text-slate-600 border-b border-slate-800">
                  <th className="text-left py-2">Rail</th>
                  <th className="text-right py-2">Flat fee</th>
                  <th className="text-right py-2">Variable</th>
                  <th className="text-right py-2">Fee share</th>
                  <th className="text-right py-2">Delivered</th>
                </tr>
              </thead>
              <tbody>
                {data.ranked.map((q, i) => (
                  <tr key={q.railId} className={`border-b border-slate-800/60 ${i === 0 ? "text-lime-300" : "text-slate-300"}`}>
                    <td className="py-2">{q.label}</td>
                    <td className="text-right tabular-nums">{usd(q.flatFeeUsd)}</td>
                    <td className="text-right tabular-nums">{usd(q.variableFeeUsd)}</td>
                    <td className="text-right tabular-nums">{q.feeSharePct}%</td>
                    <td className="text-right tabular-nums font-bold">{usd(q.netToCharityUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-[9px] text-slate-600 mt-3">
            Fee figures are estimates. Change the amount and the ranking changes — a flat exchange fee is
            ruinous on $20 and negligible on $20,000.
          </p>
        </div>
      )}

      {/* ── History ── */}
      {data && data.totalsByRail.length > 0 && (
        <div className="glass-panel p-5" style={mono}>
          <div className="text-[10px] uppercase tracking-widest text-teal-400">Which rail is doing the work</div>
          <div className="mt-3 space-y-1.5">
            {data.totalsByRail.map((t) => (
              <div key={t.railId} className="flex items-center justify-between text-[11px] border-b border-slate-800/60 py-1.5">
                <span className="text-slate-400">{t.railId}</span>
                <span className="text-slate-600 text-[10px]">{t.count} transfers</span>
                <span className="text-lime-300 tabular-nums">{usd(t.netUsd)} delivered</span>
                <span className="text-amber-400/70 tabular-nums text-[10px]">{usd(t.feeUsd)} fees</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
