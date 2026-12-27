"use client"

import { useEffect, useState } from "react"
import { McpPluginExample } from "@/components/mcp-plugin-example"

/**
 * MCP connection point.
 *
 * Where an agent plugs in. Two transports, the full tool catalog, and — the
 * part this page exists to make unmissable — which tools can change anything.
 * The honest answer is that none can move money, and that is stated at the top
 * rather than inferred from reading twenty tool descriptions.
 *
 * The catalog is fetched from `/api/mcp` rather than written here, and the MCP
 * server's own smoke test asserts the catalog matches its registrations in both
 * directions. So this page cannot advertise a tool that does not exist.
 */

const mono = { fontFamily: "var(--font-jetbrains), monospace" } as const

interface Tool {
  name: string
  group: "discovery" | "rules" | "donation" | "trading" | "telemetry" | "pipeline"
  summary: string
  writes: "none" | "ledger" | "funds"
}

interface Transport {
  kind: string
  command?: string
  url?: string
  health?: string
  clientConfig: unknown
  configuredBy?: string
}

interface Descriptor {
  server: { name: string; version: string; protocol: string }
  transports: Transport[]
  authentication: { required: boolean; note: string }
  capabilities: { canMoveFunds: boolean; liveExecutionWired: boolean }
  tools: Tool[]
  toolCount: number
  context: {
    donationRails: { id: string; label: string; custodian: string; source: string; tradeoff: string }[]
    invariants: { code: string; statement: string }[]
    markets: string[]
    exchanges: { id: string; label: string; canValidate: boolean }[]
  }
}

const GROUP_ORDER: Tool["group"][] = ["rules", "donation", "trading", "discovery", "pipeline", "telemetry"]

const GROUP_LABEL: Record<Tool["group"], string> = {
  rules: "Rules — read these first",
  donation: "Donation rails",
  trading: "Trading",
  discovery: "Discovery",
  pipeline: "Signal pipeline",
  telemetry: "Telemetry",
}

const WRITES_STYLE: Record<Tool["writes"], string> = {
  none: "text-slate-600",
  ledger: "text-amber-400",
  funds: "text-rose-400",
}

const WRITES_LABEL: Record<Tool["writes"], string> = {
  none: "read-only",
  ledger: "writes a record",
  funds: "moves funds",
}

function Copy({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      onClick={() => {
        navigator.clipboard?.writeText(text).then(
          () => {
            setDone(true)
            setTimeout(() => setDone(false), 1500)
          },
          () => setDone(false)
        )
      }}
      className="text-[9px] uppercase tracking-widest border border-slate-700 text-slate-400 px-2 py-1 hover:border-teal-500 hover:text-teal-300"
    >
      {done ? "copied" : label}
    </button>
  )
}

export default function McpConnectPage() {
  const [d, setD] = useState<Descriptor | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    fetch("/api/mcp")
      .then((r) => r.json())
      .then(setD)
      .catch(() => setError("could not load the connection descriptor"))
  }, [])

  if (!d) {
    return (
      <div className="min-h-screen bg-black p-8">
        <div className="glass-panel p-8 text-center text-[11px] text-slate-500 max-w-3xl mx-auto" style={mono}>
          {error ?? "Loading connection point…"}
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-black terminal-grid">
      <div className="max-w-5xl mx-auto px-6 py-12 space-y-6">
        <div>
          <div className="text-[10px] uppercase tracking-widest text-teal-400" style={mono}>
            MCP connection point
          </div>
          <h1 className="text-3xl font-bold text-slate-50 mt-2" style={mono}>
            {d.server.name}
            <span className="text-slate-600 text-lg ml-2">v{d.server.version}</span>
          </h1>
          <p className="text-[12px] text-slate-500 mt-2 max-w-2xl" style={mono}>
            {d.toolCount} tools for agents: read the rules, compare donation rails, price a trade across
            venues, and route a simulated donation. Charities and exchanges are reachable through the same
            surface the web app uses.
          </p>
        </div>

        {/* ── Capability statement ── */}
        <div
          className={`glass-panel border-l-2 p-5 ${
            d.capabilities.canMoveFunds ? "border-rose-500/60" : "border-lime-500/60"
          }`}
          style={mono}
        >
          <div
            className={`text-[10px] uppercase tracking-widest ${
              d.capabilities.canMoveFunds ? "text-rose-400" : "text-lime-400"
            }`}
          >
            {d.capabilities.canMoveFunds ? "This server can move funds" : "No tool on this server can move funds"}
          </div>
          <p className="text-[11px] text-slate-400 mt-2">
            Every tool is read-only or writes a simulated record. Live order placement is{" "}
            {d.capabilities.liveExecutionWired ? "wired" : "not wired"}, and donations routed through MCP mint a
            reference without broadcasting anything.
          </p>
          <p className="text-[10px] text-slate-500 mt-2">
            <span className="text-slate-400">Authentication: </span>
            {d.authentication.required ? "required" : "none"} — {d.authentication.note}
          </p>
        </div>

        {/* ── Transports ── */}
        <div className="grid md:grid-cols-2 gap-4">
          {d.transports.map((t) => {
            const config = JSON.stringify(t.clientConfig, null, 2)
            return (
              <div key={t.kind} className="glass-panel p-5" style={mono}>
                <div className="flex items-baseline justify-between gap-3">
                  <div className="text-[10px] uppercase tracking-widest text-teal-400">{t.kind}</div>
                  <Copy text={config} label="copy config" />
                </div>
                <div className="text-[10px] text-slate-500 mt-2">
                  {t.kind === "stdio"
                    ? "For local agents and desktop hosts that spawn the server themselves."
                    : "For remote agents. The session id travels in the mcp-session-id header."}
                </div>
                {t.url && (
                  <div className="mt-2 text-[10px]">
                    <span className="text-slate-600">url </span>
                    <span className="text-teal-300 break-all">{t.url}</span>
                  </div>
                )}
                {t.command && (
                  <div className="mt-2 text-[10px]">
                    <span className="text-slate-600">command </span>
                    <span className="text-teal-300">{t.command}</span>
                  </div>
                )}
                {t.health && (
                  <div className="mt-1 text-[10px]">
                    <span className="text-slate-600">health </span>
                    <span className="text-slate-400 break-all">{t.health}</span>
                  </div>
                )}
                {t.configuredBy && (
                  <div className="mt-1 text-[9px] text-slate-600">set with {t.configuredBy}</div>
                )}
                <pre className="mt-3 bg-black/60 border border-slate-800 p-3 text-[9px] text-slate-400 overflow-x-auto">
                  {config}
                </pre>
              </div>
            )
          })}
        </div>

        {/* ── Tools ── */}
        <div className="glass-panel p-5" style={mono}>
          <div className="text-[10px] uppercase tracking-widest text-teal-400">Tool catalog</div>
          <p className="text-[10px] text-slate-500 mt-1.5">
            Grouped by what an agent is trying to do. Each tool says what invoking it changes.
          </p>
          <div className="mt-4 space-y-5">
            {GROUP_ORDER.filter((g) => d.tools.some((t) => t.group === g)).map((group) => (
              <div key={group}>
                <div className="text-[9px] uppercase tracking-widest text-slate-500 border-b border-slate-800 pb-1">
                  {GROUP_LABEL[group]}
                </div>
                <div className="mt-2 space-y-1.5">
                  {d.tools
                    .filter((t) => t.group === group)
                    .map((t) => (
                      <div key={t.name} className="flex items-baseline gap-3 text-[11px]">
                        <code className="text-teal-300 shrink-0">{t.name}</code>
                        <span className="text-slate-500 flex-1">{t.summary}</span>
                        <span className={`text-[8px] uppercase tracking-widest shrink-0 ${WRITES_STYLE[t.writes]}`}>
                          {WRITES_LABEL[t.writes]}
                        </span>
                      </div>
                    ))}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* ── Rails context ── */}
        <div className="glass-panel p-5" style={mono}>
          <div className="text-[10px] uppercase tracking-widest text-teal-400">
            Donation rails an agent can choose between
          </div>
          <div className="mt-3 space-y-2.5">
            {d.context.donationRails.map((r) => (
              <div key={r.id} className="border-l-2 border-slate-700 pl-3">
                <div className="flex items-baseline gap-2 flex-wrap">
                  <span className="text-[11px] font-bold text-slate-100">{r.label}</span>
                  <code className="text-[9px] text-slate-600">{r.id}</code>
                  <span className="text-[9px] text-slate-600">
                    {r.custodian} custody · funded by {r.source}
                  </span>
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5">{r.tradeoff}</div>
              </div>
            ))}
          </div>
        </div>

        {/* ── Invariants ── */}
        <div className="glass-panel p-5" style={mono}>
          <div className="text-[10px] uppercase tracking-widest text-teal-400">
            Rules an agent cannot negotiate around
          </div>
          <div className="mt-3 space-y-2">
            {d.context.invariants.map((i) => (
              <div key={i.code} className="text-[10px]">
                <code className="text-teal-400">{i.code}</code>
                <span className="text-slate-500"> — {i.statement}</span>
              </div>
            ))}
          </div>
        </div>

        {/* ── Markets and exchanges ── */}
        <div className="grid md:grid-cols-2 gap-4">
          <div className="glass-panel p-5" style={mono}>
            <div className="text-[10px] uppercase tracking-widest text-teal-400">Markets</div>
            <div className="mt-2 flex flex-wrap gap-2">
              {d.context.markets.map((m) => (
                <code key={m} className="text-[10px] border border-slate-800 px-2 py-1 text-slate-400">
                  {m}
                </code>
              ))}
            </div>
          </div>
          <div className="glass-panel p-5" style={mono}>
            <div className="text-[10px] uppercase tracking-widest text-teal-400">Exchanges</div>
            <div className="mt-2 space-y-1">
              {d.context.exchanges.map((e) => (
                <div key={e.id} className="flex justify-between text-[10px]">
                  <span className="text-slate-400">{e.label}</span>
                  <span className={e.canValidate ? "text-lime-400" : "text-slate-600"}>
                    {e.canValidate ? "credential checkable" : "signing unverified here"}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <McpPluginExample />

        <div className="flex flex-wrap gap-3 text-[10px]" style={mono}>
          <a href="/dashboard/rules" className="border border-slate-700 text-slate-400 px-4 py-2 uppercase tracking-widest hover:border-teal-500 hover:text-teal-300">
            Base rules
          </a>
          <a href="/dashboard/give" className="border border-slate-700 text-slate-400 px-4 py-2 uppercase tracking-widest hover:border-teal-500 hover:text-teal-300">
            Donation rails
          </a>
          <a href="/dashboard/trade" className="border border-slate-700 text-slate-400 px-4 py-2 uppercase tracking-widest hover:border-teal-500 hover:text-teal-300">
            Trade desk
          </a>
          <a href="/api/mcp" className="border border-slate-700 text-slate-400 px-4 py-2 uppercase tracking-widest hover:border-teal-500 hover:text-teal-300">
            Raw descriptor
          </a>
        </div>
      </div>
    </div>
  )
}
