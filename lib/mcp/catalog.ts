/**
 * The MCP tool catalog.
 *
 * Shared on purpose. The web app serves this list from `/api/mcp` as a
 * discovery document, and `services/mcp-server/scripts/smoke.ts` asserts that
 * the server's actual registrations are exactly these names — in both
 * directions, so a tool added to the server without a catalog entry fails the
 * smoke test just as loudly as a catalog entry with no tool behind it.
 *
 * That bidirectional check is the whole reason this file exists rather than a
 * list typed into the route. A discovery document that drifts from the server
 * is worse than none: an agent plans against tools that are not there, and the
 * failure surfaces as a confusing tool-call error rather than as a build break.
 *
 * It lives under `lib/` rather than in the MCP server package because the
 * dependency has to point this way. The app must not import the MCP SDK to
 * serve a JSON document, whereas the server already reaches into `lib/` for its
 * data.
 */

export type Writes = "none" | "ledger" | "funds"

export interface ToolDescriptor {
  name: string
  group: "discovery" | "rules" | "donation" | "trading" | "telemetry" | "pipeline"
  summary: string
  /**
   * What invoking it changes. `none` is read-only; `ledger` writes an audit or
   * donation record; `funds` would move money. Nothing is `funds` today.
   */
  writes: Writes
}

/**
 * The catalog itself.
 *
 * Grouped by what an agent is trying to do, not by which file registers the
 * tool, because the grouping is what an agent reads to plan with.
 */
export const TOOLS: readonly ToolDescriptor[] = [
  { name: "list_charities", group: "discovery", summary: "Browse verified charities, filterable by category.", writes: "none" },
  { name: "get_charity", group: "discovery", summary: "One charity's full profile.", writes: "none" },
  { name: "list_strategies", group: "discovery", summary: "Copy-trading strategies with win rate and donation rate.", writes: "none" },
  { name: "get_strategy", group: "discovery", summary: "One strategy by id.", writes: "none" },
  { name: "list_exchanges", group: "discovery", summary: "Exchanges a credential may be stored for, and whether it can be validated.", writes: "none" },

  { name: "get_trading_donation_rules", group: "rules", summary: "The invariants and the default policy every trade and donation is checked against.", writes: "none" },
  { name: "check_donation_rules", group: "rules", summary: "Dry-run a donation against the rulebook and get the violations back.", writes: "none" },
  { name: "check_trade_rules", group: "rules", summary: "Dry-run a trade against the rulebook, including which venue it would route to.", writes: "none" },

  { name: "list_donation_rails", group: "donation", summary: "Every way to donate, with custodian, settlement moment and fee shape.", writes: "none" },
  { name: "quote_donation", group: "donation", summary: "Price one donation through one rail, net of fees.", writes: "none" },
  { name: "compare_donation_rails", group: "donation", summary: "The same amount across every rail, best net-to-charity first.", writes: "none" },
  { name: "route_donation", group: "donation", summary: "Simulate routing a donation and return a receipt. Nothing is broadcast.", writes: "ledger" },

  { name: "quote_trade", group: "trading", summary: "Price a DeFi swap or an exchange spot order.", writes: "none" },
  { name: "compare_trade_venues", group: "trading", summary: "The same notional on-chain and on each exchange, cheapest first.", writes: "none" },
  { name: "get_jupiter_quote", group: "trading", summary: "Simulated Jupiter route for a token pair.", writes: "none" },

  { name: "check_risk", group: "pipeline", summary: "Run the Risk Engine over a proposed signal.", writes: "none" },
  { name: "simulate_signal", group: "pipeline", summary: "Signal to trade to donation, end to end, simulated.", writes: "none" },
  { name: "ingest_tradingview_webhook", group: "pipeline", summary: "Normalize an alert payload. Never an authorization to trade.", writes: "ledger" },

  { name: "list_signals", group: "telemetry", summary: "Recent signals in the queue.", writes: "none" },
  { name: "list_donations", group: "telemetry", summary: "Recent donations.", writes: "none" },
  { name: "get_leaderboard", group: "telemetry", summary: "Top donors and strategies.", writes: "none" },
  { name: "get_protocol_stats", group: "telemetry", summary: "Protocol-wide totals.", writes: "none" },
] as const

/** Names only, for the drift assertion in the MCP server's smoke test. */
export const TOOL_NAMES: readonly string[] = TOOLS.map((t) => t.name)

/** Tools that change state. Empty of `funds` entries is the claim worth checking. */
export function toolsThatWrite(): ToolDescriptor[] {
  return TOOLS.filter((t) => t.writes !== "none")
}
