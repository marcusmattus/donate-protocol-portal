"use client"

import { useMemo, useState } from "react"
import { AppKit } from "@circle-fin/app-kit"
import { createViemAdapterFromProvider } from "@circle-fin/adapter-viem-v2"
import { createSolanaKitAdapterFromProvider } from "@circle-fin/adapter-solana-kit"
import {
  AGGREGATOR_NOTE,
  MAINNET_NOTE,
  RAMP_CHAINS,
  STABLE_TARGETS,
  validateRampLeg,
  type RampChain,
  type StableTarget,
} from "@/lib/ramp/stable-ramp"

/**
 * Stable ramp execution panel.
 *
 * Keyless by construction. `AppKit` is constructed with no `kitKey`, because a
 * kit key is a secret and this component runs in the browser; the permissionless
 * path is what browser swaps are meant to use. There is no `NEXT_PUBLIC_` kit
 * key to add later either — if one is ever wanted it belongs behind a server
 * route, not here.
 *
 * The flow is review-then-swap and cannot be collapsed. `estimate()` only ever
 * fills in a quote; `swap()` is reachable from exactly one place, the Swap
 * button's click handler, which does not render until a quote is on screen.
 * Nothing calls `swap()` from an effect, from render, or on mount.
 *
 * Providers arrive as props rather than being pulled from a wallet hook, so the
 * panel works with whichever wallet the page has connected — Privy's
 * `getEthereumProvider()` for EVM, a Wallet Standard provider for Solana — and
 * stays unit-testable without a wallet.
 */

const kit = new AppKit()

type Props = {
  /** EIP-1193 provider, e.g. from Privy's `wallet.getEthereumProvider()`. */
  getEvmProvider?: () => Promise<unknown>
  /** Wallet Standard provider from Phantom, Solflare, Backpack, etc. */
  getSolanaProvider?: () => unknown
  /** Connected EVM address, used to detect an account switch mid-review. */
  evmAddress?: string
}

type Quote = {
  estimatedOutput: { amount: string; token: string }
  fees?: Array<{ type: string; amount: string; token: string }>
  leg: Extract<ReturnType<typeof validateRampLeg>, { ok: true }>
  account?: string
}

export function StableRampPanel({ getEvmProvider, getSolanaProvider, evmAddress }: Props) {
  const [chain, setChain] = useState<RampChain>("Solana")
  const [tokenIn, setTokenIn] = useState("WSOL")
  const [tokenOut, setTokenOut] = useState<StableTarget>("USDC")
  const [amountIn, setAmountIn] = useState("1.00")
  const [quote, setQuote] = useState<Quote | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ txHash?: string; explorerUrl?: string; amountOut?: string } | null>(null)

  // Validated on every keystroke so an impossible leg — an Arc same-asset pair,
  // a non-stable target — is refused before any network call is made.
  const leg = useMemo(
    () =>
      validateRampLeg({
        chain,
        tokenIn,
        tokenOut,
        amountIn,
        sizeUsd: Number(amountIn) || 0,
      }),
    [chain, tokenIn, tokenOut, amountIn],
  )

  const adapterFor = async () => {
    if (leg.ok === false) throw new Error(leg.detail)
    if (leg.adapter === "solana") {
      if (!getSolanaProvider) throw new Error("No Solana wallet connected")
      return createSolanaKitAdapterFromProvider({ provider: getSolanaProvider() as never })
    }
    if (!getEvmProvider) throw new Error("No EVM wallet connected")
    const provider = await getEvmProvider()
    return await createViemAdapterFromProvider({ provider: provider as never })
  }

  const reviewQuote = async () => {
    setError(null)
    setResult(null)
    setQuote(null)
    if (!leg.ok) {
      setError(leg.detail)
      return
    }
    setBusy(true)
    try {
      const adapter = await adapterFor()
      const estimate = await kit.estimateSwap({
        from: { adapter, chain: leg.chain },
        tokenIn: leg.tokenIn,
        tokenOut: leg.tokenOut,
        amountIn: leg.amountIn,
        config: { slippageBps: leg.slippageBps },
      })
      setQuote({
        estimatedOutput: estimate.estimatedOutput as Quote["estimatedOutput"],
        fees: estimate.fees as Quote["fees"],
        leg,
        account: evmAddress,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  /** The only call site of swap(). Reachable solely from the Swap button. */
  const executeSwap = async () => {
    if (!quote) return
    // A wallet switched between quote and click would sign from an account the
    // user never saw a quote for.
    if (evmAddress !== quote.account) {
      setError("Wallet account changed since the quote. Review again.")
      setQuote(null)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const adapter = await adapterFor()
      const swapped = await kit.swap({
        from: { adapter, chain: quote.leg.chain },
        tokenIn: quote.leg.tokenIn,
        tokenOut: quote.leg.tokenOut,
        amountIn: quote.leg.amountIn,
        config: { slippageBps: quote.leg.slippageBps },
      })
      setResult({
        txHash: swapped.txHash,
        explorerUrl: swapped.explorerUrl,
        amountOut: swapped.amountOut,
      })
      setQuote(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const field = "w-full rounded-lg border border-teal-500/20 bg-black/40 px-3 py-2 text-sm text-slate-100"
  const mono = { fontFamily: "var(--font-jetbrains), monospace" } as const

  return (
    <section className="rounded-2xl border border-teal-500/15 bg-[#0b1220] p-8" data-testid="stable-ramp">
      <h2 className="text-xl font-semibold tracking-tight text-white">Stable ramp</h2>
      <p className="mt-2 max-w-2xl text-sm text-slate-400">
        Settle a tranche into a stablecoin using the wallet you already have
        connected. No key of any kind is held by this app.
      </p>

      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5">
          <span className="text-[0.65rem] uppercase tracking-widest text-slate-500" style={mono}>Chain</span>
          <select className={field} value={chain} onChange={(e) => setChain(e.target.value as RampChain)}>
            {RAMP_CHAINS.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-[0.65rem] uppercase tracking-widest text-slate-500" style={mono}>Settle into</span>
          <select className={field} value={tokenOut} onChange={(e) => setTokenOut(e.target.value as StableTarget)}>
            {STABLE_TARGETS.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-[0.65rem] uppercase tracking-widest text-slate-500" style={mono}>From token</span>
          <input className={field} value={tokenIn} onChange={(e) => setTokenIn(e.target.value)} />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-[0.65rem] uppercase tracking-widest text-slate-500" style={mono}>Amount</span>
          <input className={field} value={amountIn} onChange={(e) => setAmountIn(e.target.value)} inputMode="decimal" />
        </label>
      </div>

      {!leg.ok && amountIn !== "" && (
        <p className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-sm text-amber-300">
          {leg.detail}
        </p>
      )}

      {leg.ok && (
        <p className="mt-4 text-xs text-slate-500" style={mono}>
          Slippage {leg.slippageBps} bps · derived from the tranche&apos;s modelled impact
        </p>
      )}

      <div className="mt-6 flex flex-wrap gap-3">
        <button
          type="button"
          onClick={() => void reviewQuote()}
          disabled={busy || !leg.ok}
          className="rounded-lg border border-teal-500/30 px-5 py-2.5 text-xs font-semibold uppercase tracking-widest text-teal-300 transition-colors hover:bg-teal-500/10 disabled:opacity-40"
          style={mono}
        >
          {busy ? "Working…" : "Review quote"}
        </button>
      </div>

      {error && (
        <p className="mt-4 rounded-lg border border-rose-500/30 bg-rose-500/5 px-4 py-3 text-sm text-rose-300">
          {error}
        </p>
      )}

      {/* The Swap button renders only once a quote is on screen. */}
      {quote && (
        <div className="mt-6 rounded-xl border border-teal-500/20 bg-black/30 p-6">
          <h3 className="text-sm font-semibold uppercase tracking-widest text-slate-300">Review</h3>
          <dl className="mt-4 grid gap-2 text-sm">
            <div className="flex justify-between"><dt className="text-slate-500">Swap</dt>
              <dd className="text-slate-200">{quote.leg.amountIn} {quote.leg.tokenIn} on {quote.leg.chain}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Estimated output</dt>
              <dd className="text-teal-300">{quote.estimatedOutput.amount} {quote.estimatedOutput.token}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Slippage tolerance</dt>
              <dd className="text-slate-200">{quote.leg.slippageBps} bps</dd></div>
            {quote.fees?.map((f, i) => (
              <div key={i} className="flex justify-between"><dt className="text-slate-500">Fee ({f.type})</dt>
                <dd className="text-slate-200">{f.amount} {f.token}</dd></div>
            ))}
          </dl>

          <p className="mt-4 text-xs leading-relaxed text-amber-300">{MAINNET_NOTE}</p>
          {quote.leg.large && (
            <p className="mt-2 text-xs leading-relaxed text-amber-300">
              This is over ${quote.leg.sizeUsd.toFixed(2)} — larger than the $100 review threshold. Consider a smaller test first.
            </p>
          )}
          <p className="mt-2 text-xs leading-relaxed text-slate-500">{AGGREGATOR_NOTE}</p>
          <p className="mt-2 text-xs leading-relaxed text-slate-500">
            An estimate is not a guarantee; the rate can move between this quote and execution.
          </p>

          <button
            type="button"
            onClick={() => void executeSwap()}
            disabled={busy}
            className="mt-5 rounded-lg bg-teal-400 px-5 py-2.5 text-xs font-semibold uppercase tracking-widest text-slate-950 transition-colors hover:bg-teal-300 disabled:opacity-40"
            style={mono}
          >
            {busy ? "Swapping…" : `Swap ${quote.leg.amountIn} ${quote.leg.tokenIn} to ${quote.leg.tokenOut}`}
          </button>
        </div>
      )}

      {result && (
        <div className="mt-6 rounded-xl border border-teal-500/25 bg-teal-500/5 p-5 text-sm">
          <p className="text-teal-300">Swap submitted.</p>
          {result.amountOut && <p className="mt-1 text-slate-300">Received {result.amountOut}</p>}
          {result.explorerUrl && (
            <a href={result.explorerUrl} target="_blank" rel="noreferrer"
               className="mt-2 inline-block text-xs text-teal-400 underline" style={mono}>
              View on explorer →
            </a>
          )}
        </div>
      )}
    </section>
  )
}
