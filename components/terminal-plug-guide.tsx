"use client"

import Link from "next/link"
import { useState } from "react"

/**
 * How to plug a trading terminal into the protocol.
 *
 * The endpoint and tool counts here are the real ones: DONATE_MCP_HTTP_URL
 * from .env.example, the official TradingView MCP URL, and the 22 tools in
 * lib/mcp/catalog.ts (20 read-only, 2 that write). Step four says plainly
 * that live execution is not wired, because `LIVE_EXECUTION_WIRED` in
 * lib/trading/desk.ts is false and a guide that implied otherwise would be
 * telling the reader their orders reach an exchange when they do not.
 */

const MCP_ENDPOINT = "http://localhost:8787/mcp"

const STEPS = [
  {
    n: "01",
    title: "Create an account",
    body: "Sign in with a wallet or an email. Privy mints an embedded wallet for email users, so there is no seed phrase to hand around.",
    href: "/signup",
    cta: "Create account",
  },
  {
    n: "02",
    title: "Connect your terminal",
    body: "TradingView connects over its official MCP endpoint through OAuth. The protocol never asks for, stores, or proxies your TradingView password, and there is no scraping layer behind it.",
    href: "/connect/tradingview",
    cta: "Connect TradingView",
  },
  {
    n: "03",
    title: "Set your base rules",
    body: "Eight invariants are fixed and ignore your settings. Everything else is a dial you can only make stricter — the daily cap, what counts as donatable, how much may ride at risk.",
    href: "/rules",
    cta: "Open the rulebook",
  },
  {
    n: "04",
    title: "Watch every hop",
    body: "A signal is one market input, never an authorisation to trade. Each hop lands in a hash-chained ledger you can replay. Execution intent is produced and recorded, but live order routing is not wired yet — nothing reaches an exchange.",
    href: "/dashboard/terminal",
    cta: "Open the terminal",
  },
] as const

export function TerminalPlugGuide() {
  const [copied, setCopied] = useState(false)

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(MCP_ENDPOINT)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      // Clipboard is unavailable over plain http on some browsers and in
      // locked-down contexts. The endpoint is selectable text either way, so
      // failing silently here is better than an error the reader cannot act on.
      setCopied(false)
    }
  }

  return (
    <section
      id="connect"
      aria-labelledby="plug-heading"
      className="border-t border-teal-500/10 px-6 py-24"
    >
      <div className="mx-auto max-w-5xl">
        <p
          className="text-xs uppercase tracking-[0.4em] text-teal-400/70"
          style={{ fontFamily: "var(--font-jetbrains), monospace" }}
        >
          Plug in
        </p>
        <h2
          id="plug-heading"
          className="mt-4 text-3xl font-semibold tracking-tight text-white sm:text-4xl"
        >
          Four steps from terminal to donation
        </h2>
        <p className="mt-4 max-w-2xl text-slate-400">
          Bring the terminal you already trade on. The protocol sits behind it as
          a risk and donation layer, not as a replacement for your charts.
        </p>

        <ol className="mt-12 grid gap-px overflow-hidden rounded-xl border border-teal-500/15 bg-teal-500/10 sm:grid-cols-2">
          {STEPS.map((step) => (
            <li key={step.n} className="flex flex-col bg-[#0b1220] p-8">
              <div className="flex items-center gap-3">
                <span className="dp-hex flex h-7 w-7 items-center justify-center bg-teal-400">
                  <span
                    className="text-[0.6rem] font-bold text-slate-950"
                    style={{ fontFamily: "var(--font-jetbrains), monospace" }}
                  >
                    {step.n}
                  </span>
                </span>
                <h3 className="text-lg font-semibold text-white">{step.title}</h3>
              </div>
              <p className="mt-4 flex-grow text-sm leading-relaxed text-slate-400">
                {step.body}
              </p>
              <Link
                href={step.href}
                className="mt-6 inline-flex w-fit items-center gap-2 text-xs font-semibold uppercase tracking-widest text-teal-400 transition-colors hover:text-teal-300"
                style={{ fontFamily: "var(--font-jetbrains), monospace" }}
              >
                {step.cta}
                <span aria-hidden="true">→</span>
              </Link>
            </li>
          ))}
        </ol>

        <div className="mt-10 rounded-xl border border-teal-500/15 bg-[#0b1220] p-8">
          <h3 className="text-sm font-semibold uppercase tracking-widest text-slate-300">
            Point an agent at it directly
          </h3>
          <p className="mt-3 max-w-2xl text-sm text-slate-400">
            The protocol speaks MCP, so any agent that does can read it. Twenty of
            its twenty-two tools are read-only; the two that write are the ones
            that record a pledge.
          </p>

          <div className="mt-5 flex flex-wrap items-center gap-3">
            <code
              className="rounded-lg border border-teal-500/20 bg-black/50 px-4 py-2 text-sm text-teal-300"
              style={{ fontFamily: "var(--font-jetbrains), monospace" }}
            >
              {MCP_ENDPOINT}
            </code>
            <button
              type="button"
              onClick={copy}
              className="rounded-lg border border-teal-500/30 px-4 py-2 text-xs font-semibold uppercase tracking-widest text-teal-300 transition-colors hover:bg-teal-500/10"
              style={{ fontFamily: "var(--font-jetbrains), monospace" }}
            >
              {copied ? "Copied" : "Copy"}
            </button>
            <Link
              href="/connect/mcp"
              className="text-xs font-semibold uppercase tracking-widest text-slate-400 transition-colors hover:text-teal-300"
              style={{ fontFamily: "var(--font-jetbrains), monospace" }}
            >
              Connection details →
            </Link>
          </div>
        </div>
      </div>
    </section>
  )
}
