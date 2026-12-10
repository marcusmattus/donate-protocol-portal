"use client"

import { useCallback, useEffect, useState } from "react"

/**
 * Base rules for trading and donation.
 *
 * Two tiers, shown as two tiers. The invariants are listed first and are not
 * controls — there is deliberately no switch beside them, because the page
 * would otherwise imply that a promise to a donor is a preference. Each one
 * carries the reason it is an invariant rather than a default.
 *
 * Below them, the dials. Clamps come back from the server in `corrections` and
 * are shown rather than silently applied: typing 150 into the donation rate
 * should tell you it became 100, and lowering the rate under your own pledge
 * should tell you the pledge won.
 */

const mono = { fontFamily: "var(--font-jetbrains), monospace" } as const

const inputCls =
  "w-full bg-black/50 border border-slate-800 px-3 py-2 text-[11px] text-teal-300 outline-none focus:border-teal-500"

interface Policy {
  liveTradingEnabled: boolean
  maxTradeNotionalUsd: number
  maxOpenExposureUsd: number
  maxSlippageBps: number
  allowedExchanges: string[]
  requireValidatedCredential: boolean
  donationRatePct: number
  pledgedMinRatePct: number
  donationSource: "yield_only" | "yield_and_realized_profit"
  minDonationUsd: number
  maxDailyDonationUsd: number
  allowedRails: string[]
  approvedCharityIds: string[]
}

interface Invariant {
  code: string
  title: string
  statement: string
  why: string
}

interface Correction {
  field: string
  submitted: unknown
  applied: unknown
  reason: string
}

interface RulesResponse {
  policy: Policy
  invariants: Invariant[]
  bounds: Record<string, { min: number; max: number }>
  rails: { id: string; label: string; source: string; needsExchange: boolean }[]
  storage: string
  corrections?: Correction[]
}

const EXCHANGES = ["kraken", "binance", "bybit", "coinbase", "okx", "kucoin"]

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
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

function Toggle({ on, onClick, label, danger }: { on: boolean; onClick: () => void; label: string; danger?: boolean }) {
  return (
    <button
      onClick={onClick}
      className={`w-full px-3 py-2 text-[10px] uppercase tracking-widest border text-left ${
        on
          ? danger
            ? "border-rose-500 text-rose-300 bg-rose-500/10"
            : "border-lime-500 text-lime-300 bg-lime-500/10"
          : "border-slate-800 text-slate-500"
      }`}
    >
      {on ? "▣" : "▢"} {label}
    </button>
  )
}

function Chips({
  options,
  selected,
  onToggle,
  emptyMeans,
}: {
  options: { id: string; label: string }[]
  selected: string[]
  onToggle: (id: string) => void
  emptyMeans: string
}) {
  return (
    <div>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => {
          const on = selected.includes(o.id)
          return (
            <button
              key={o.id}
              onClick={() => onToggle(o.id)}
              className={`px-2.5 py-1 text-[10px] border ${
                on ? "border-teal-500 text-teal-300 bg-teal-500/10" : "border-slate-800 text-slate-500"
              }`}
            >
              {o.label}
            </button>
          )
        })}
      </div>
      {selected.length === 0 && <div className="text-[9px] text-slate-600 mt-2">{emptyMeans}</div>}
    </div>
  )
}

export default function RulesPage() {
  const [data, setData] = useState<RulesResponse | null>(null)
  const [draft, setDraft] = useState<Policy | null>(null)
  const [corrections, setCorrections] = useState<Correction[]>([])
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/rules")
      const d = (await res.json()) as RulesResponse
      setData(d)
      setDraft(d.policy)
    } catch {
      setError("could not load rules")
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  function set<K extends keyof Policy>(key: K, value: Policy[K]) {
    setDraft((p) => (p ? { ...p, [key]: value } : p))
    setSaved(false)
  }

  function toggleIn(key: "allowedExchanges" | "allowedRails" | "approvedCharityIds", id: string) {
    setDraft((p) => {
      if (!p) return p
      const list = p[key]
      return { ...p, [key]: list.includes(id) ? list.filter((x) => x !== id) : [...list, id] }
    })
    setSaved(false)
  }

  async function save() {
    if (!draft) return
    setSaving(true)
    setError(null)
    setCorrections([])
    try {
      const res = await fetch("/api/rules", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(draft),
      })
      const d = await res.json()
      if (res.status === 401) throw new Error("sign in to change your rules")
      if (!res.ok) throw new Error(d.error ?? "could not save")
      setData(d)
      setDraft(d.policy)
      setCorrections(d.corrections ?? [])
      setSaved(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : "could not save")
    } finally {
      setSaving(false)
    }
  }

  async function reset() {
    setSaving(true)
    setError(null)
    try {
      const res = await fetch("/api/rules", { method: "DELETE" })
      const d = await res.json()
      if (res.status === 401) throw new Error("sign in to change your rules")
      if (!res.ok) throw new Error(d.error ?? "could not reset")
      setData(d)
      setDraft(d.policy)
      setCorrections([])
      setSaved(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : "could not reset")
    } finally {
      setSaving(false)
    }
  }

  if (!data || !draft) {
    return (
      <div className="glass-panel p-8 text-center text-[11px] text-slate-500" style={mono}>
        {error ?? "Loading rules…"}
      </div>
    )
  }

  const b = data.bounds

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-50" style={mono}>
          Base rules
        </h1>
        <p className="text-[11px] text-slate-500 mt-1" style={mono}>
          What every trade and every donation is checked against, before the Risk Engine and before any venue.
        </p>
      </div>

      {/* ── Invariants ── */}
      <div className="glass-panel p-5" style={mono}>
        <div className="text-[10px] uppercase tracking-widest text-teal-400">
          Invariants — not configurable, by design
        </div>
        <p className="text-[10px] text-slate-500 mt-1.5">
          These are promises, not preferences, so there is no switch beside them. Each says why it is an
          invariant rather than a default you could flip.
        </p>
        <div className="mt-4 space-y-3">
          {data.invariants.map((i) => (
            <div key={i.code} className="border-l-2 border-teal-500/40 pl-3">
              <div className="flex items-baseline gap-2 flex-wrap">
                <span className="text-[12px] font-bold text-slate-100">{i.title}</span>
                <span className="text-[9px] text-slate-600">{i.code}</span>
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">{i.statement}</div>
              <div className="text-[10px] text-slate-600 mt-1 italic">Why: {i.why}</div>
            </div>
          ))}
        </div>
      </div>

      {/* ── Corrections ── */}
      {corrections.length > 0 && (
        <div className="glass-panel border-l-2 border-amber-500/60 p-4" style={mono}>
          <div className="text-[10px] uppercase tracking-widest text-amber-400">
            {corrections.length} value{corrections.length === 1 ? "" : "s"} adjusted on save
          </div>
          <div className="mt-2 space-y-1.5">
            {corrections.map((c, i) => (
              <div key={i} className="text-[10px]">
                <span className="text-amber-300">{c.field}</span>
                <span className="text-slate-500">
                  {" "}
                  — {String(c.submitted)} became {String(c.applied)}: {c.reason}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="grid lg:grid-cols-2 gap-6">
        {/* ── Trading ── */}
        <div className="glass-panel p-5 space-y-4" style={mono}>
          <div className="text-[10px] uppercase tracking-widest text-teal-400">Trading</div>

          <Toggle
            on={draft.liveTradingEnabled}
            danger
            onClick={() => set("liveTradingEnabled", !draft.liveTradingEnabled)}
            label="Allow live execution"
          />
          <p className="text-[9px] text-slate-600 -mt-2">
            Off means nothing reaches a live venue whatever else is set. Even on, a trade still needs a risk
            approval and a validated credential.
          </p>

          <Toggle
            on={draft.requireValidatedCredential}
            onClick={() => set("requireValidatedCredential", !draft.requireValidatedCredential)}
            label="Require a validated credential"
          />

          <Row label="Max per trade" hint={`${b.maxTradeNotionalUsd.min}–${b.maxTradeNotionalUsd.max} USD`}>
            <input
              type="number"
              value={draft.maxTradeNotionalUsd}
              onChange={(e) => set("maxTradeNotionalUsd", Number(e.target.value))}
              className={inputCls}
            />
          </Row>

          <Row label="Max open exposure" hint={`${b.maxOpenExposureUsd.min}–${b.maxOpenExposureUsd.max} USD`}>
            <input
              type="number"
              value={draft.maxOpenExposureUsd}
              onChange={(e) => set("maxOpenExposureUsd", Number(e.target.value))}
              className={inputCls}
            />
          </Row>

          <Row label="Max slippage" hint={`${b.maxSlippageBps.min}–${b.maxSlippageBps.max} bps · refused, not resized`}>
            <input
              type="number"
              value={draft.maxSlippageBps}
              onChange={(e) => set("maxSlippageBps", Number(e.target.value))}
              className={inputCls}
            />
          </Row>

          <Row label="Allowed exchanges">
            <Chips
              options={EXCHANGES.map((id) => ({ id, label: id }))}
              selected={draft.allowedExchanges}
              onToggle={(id) => toggleIn("allowedExchanges", id)}
              emptyMeans="Empty means any exchange in the catalog is allowed."
            />
          </Row>
        </div>

        {/* ── Donation ── */}
        <div className="glass-panel p-5 space-y-4" style={mono}>
          <div className="text-[10px] uppercase tracking-widest text-teal-400">Donation</div>

          <Row label="Donation rate" hint={`${draft.donationRatePct}% of eligible yield / profit`}>
            <input
              type="range"
              min={draft.pledgedMinRatePct}
              max={100}
              value={draft.donationRatePct}
              onChange={(e) => set("donationRatePct", Number(e.target.value))}
              className="w-full accent-teal-500"
            />
          </Row>

          <Row label="Pledged minimum" hint="the rate can never go below this">
            <input
              type="number"
              min={0}
              max={100}
              value={draft.pledgedMinRatePct}
              onChange={(e) => set("pledgedMinRatePct", Number(e.target.value))}
              className={inputCls}
            />
          </Row>

          <Row label="What may be donated">
            <div className="grid grid-cols-1 gap-2">
              {(
                [
                  ["yield_only", "Yield only"],
                  ["yield_and_realized_profit", "Yield and realized trading profit"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  onClick={() => set("donationSource", id)}
                  className={`px-3 py-2 text-[10px] border text-left ${
                    draft.donationSource === id
                      ? "border-teal-500 text-teal-300 bg-teal-500/10"
                      : "border-slate-800 text-slate-500"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="text-[9px] text-slate-600 mt-2">
              Managed principal is on neither list and cannot be added — that is an invariant.
            </div>
          </Row>

          <Row label="Dust floor" hint={`below ${draft.minDonationUsd} USD it accrues instead`}>
            <input
              type="number"
              value={draft.minDonationUsd}
              onChange={(e) => set("minDonationUsd", Number(e.target.value))}
              className={inputCls}
            />
          </Row>

          <Row label="Daily donation cap" hint="UTC days">
            <input
              type="number"
              value={draft.maxDailyDonationUsd}
              onChange={(e) => set("maxDailyDonationUsd", Number(e.target.value))}
              className={inputCls}
            />
          </Row>

          <Row label="Enabled rails">
            <Chips
              options={data.rails.map((r) => ({ id: r.id, label: r.label }))}
              selected={draft.allowedRails}
              onToggle={(id) => toggleIn("allowedRails", id)}
              emptyMeans="Empty means no rail is enabled — every donation will be refused."
            />
          </Row>
        </div>
      </div>

      <div className="glass-panel p-5 flex flex-wrap items-center gap-3" style={mono}>
        <button
          onClick={save}
          disabled={saving}
          className="border border-teal-500 text-teal-300 px-5 py-2.5 text-[10px] uppercase tracking-widest hover:bg-teal-500/10 disabled:opacity-40"
        >
          {saving ? "Saving…" : "Save rules"}
        </button>
        <button
          onClick={reset}
          disabled={saving}
          className="border border-slate-700 text-slate-400 px-5 py-2.5 text-[10px] uppercase tracking-widest hover:bg-slate-800/40 disabled:opacity-40"
        >
          Reset to defaults
        </button>
        {saved && <span className="text-[10px] text-lime-400">saved</span>}
        {error && <span className="text-[10px] text-rose-400">{error}</span>}
        <span className="text-[9px] text-slate-600 ml-auto max-w-md">{data.storage}</span>
      </div>
    </div>
  )
}
