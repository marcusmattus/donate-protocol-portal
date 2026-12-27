"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { NavDark } from "@/components/nav-dark"

/**
 * Charity-essential tabs only.
 *
 * Six tabs were removed because they serve a copy-trading social product
 * rather than the charity one: Signals (a raw feed the Agent Terminal already
 * replays with its decision context), Strategies and Leaderboard (following
 * and ranking other traders), Portfolio (personal P&L, which is not what this
 * protocol is for), TV Intelligence (an analytics surface; the TradingView
 * connection itself lives at /connect/tradingview) and Marketplace (browsing).
 *
 * The routes still exist and still render — only the navigation entries are
 * gone, so nothing that links to them breaks. Deleting the pages is a separate
 * decision.
 *
 * What is left is the path money actually takes: trade, pledge, give, and the
 * two surfaces that say whether it was allowed and where it went.
 */
const NAV = [
  { href: "/dashboard", label: "Overview", code: "00" },
  { href: "/dashboard/trade", label: "Trade Desk", code: "01" },
  { href: "/dashboard/pledges", label: "Pledge Pool", code: "02" },
  { href: "/dashboard/ramp", label: "Charity Ramp", code: "03" },
  { href: "/dashboard/give", label: "Give", code: "04" },
  { href: "/dashboard/donations", label: "Donation Impact", code: "05" },
  { href: "/dashboard/rules", label: "Base Rules", code: "06" },
  { href: "/dashboard/terminal", label: "Agent Terminal", code: "07" },
  { href: "/dashboard/settings", label: "Settings", code: "08" },
]

export function DashboardShell({ children }: { children: React.ReactNode }) {
  const path = usePathname()
  return (
    <div className="min-h-screen bg-[#020617] text-slate-50 terminal-grid">
      <NavDark />
      <div className="max-w-[1400px] mx-auto px-4 lg:px-6 py-6 grid lg:grid-cols-[220px_1fr] gap-6">
        <aside className="lg:sticky lg:top-20 self-start glass-panel p-3 space-y-1"
          style={{ fontFamily: "var(--font-jetbrains), monospace" }}>
          <div className="text-[9px] uppercase tracking-widest text-slate-500 px-2 pb-2 border-b border-slate-800 mb-2">
            Operator Console
          </div>
          {NAV.map((n) => {
            const active = path === n.href || (n.href !== "/dashboard" && path?.startsWith(n.href))
            return (
              <Link
                key={n.href}
                href={n.href}
                className={`flex items-center justify-between px-2 py-2 text-[11px] uppercase tracking-tighter transition-colors ${
                  active
                    ? "bg-teal-500/10 text-teal-300 border-l-2 border-teal-400"
                    : "text-slate-400 hover:text-teal-300 hover:bg-slate-900/60 border-l-2 border-transparent"
                }`}
              >
                <span>{n.label}</span>
                <span className="text-slate-600">{n.code}</span>
              </Link>
            )
          })}
          <div className="mt-4 pt-3 border-t border-slate-800 text-[9px] uppercase tracking-widest text-slate-500 px-2">
            Env: Solana Devnet
          </div>
        </aside>
        <main className="min-w-0 space-y-6">{children}</main>
      </div>
    </div>
  )
}
